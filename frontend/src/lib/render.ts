/**
 * The compositing pipeline.
 *
 *  background ─► adjustments ─► blur ───────────────────────────────┐
 *                                                                   ▼
 *  subject ─► mask edge refine ─► defringe ─► colour match + adjust ─► blur/grain
 *        └──────────────► shadows (contact / cast / drop) ──► light wrap ─► global grade
 *
 * Each stage is cached by a key built from exactly the parameters it depends on,
 * so moving the subject only re-runs the cheap compositing steps.
 */

import type { Doc, SubjectParams } from '../types'
import { isIdentityAdjust, makeAdjustFn } from './adjust'
import { getImage, getMask, maskRev } from './assets'
import { applyLut, buildLut, clamp01, composeFns, rgba } from './color'
import { type LightStats, lightKey, lightStats, makeLightMatchFn } from './lightmatch'
import type { ColorFn } from './color'
import { addGrain, addVignette, blurCanvas, createCanvas, gaussBlur, get2d } from './filters'
import { apply, maskBounds, subjectLayerMatrix, subjectSourceMatrix } from './geometry'
import { feetPoint, horizonY } from './perspective'
import { applyRelight, localLightAngle } from './relight'

export interface RenderOptions {
  /** 1 = document resolution; the preview renders smaller. */
  scale: number
  /** "Before" view: plain cut-out, no matching, shadows or grading. */
  before?: boolean
  /** Brush mode: show the erased parts of the photo faintly. */
  ghost?: boolean
  /** Export only the processed subject on transparency. */
  subjectOnly?: boolean
  /** Object-removal mode: hide the subject so the whole background can be painted. */
  hideSubject?: boolean
  /** Red "remove this" paint, in background-image pixels. */
  healMask?: HTMLCanvasElement | null
  /** "In front" painting mode: show the in-front areas tinted. */
  occlusionOverlay?: boolean
}

class Memo<T> {
  private key: string | null = null
  private value: T | undefined
  get(key: string, make: () => T): T {
    if (this.key !== key || this.value === undefined) {
      this.value = make()
      this.key = key
    }
    return this.value
  }
}

interface SubjectBase {
  data: ImageData
  canvas: HTMLCanvasElement
}

/** Light statistics of a subject's ORIGINAL photo (whole frame), cached per image. */
const sourceLight = new Map<string, LightStats | null>()
function sourceLightStats(assetId: string, src: HTMLCanvasElement): LightStats | null {
  if (!sourceLight.has(assetId)) {
    const k = Math.min(1, 512 / Math.max(src.width, src.height))
    const c = createCanvas(src.width * k, src.height * k)
    const ctx = get2d(c)
    ctx.drawImage(src, 0, 0, c.width, c.height)
    sourceLight.set(assetId, lightStats(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height))
  }
  return sourceLight.get(assetId) ?? null
}

const lutCache = new Map<string, ReturnType<typeof buildLut>>()
function cachedLut(key: string, make: () => ColorFn): ReturnType<typeof buildLut> {
  let lut = lutCache.get(key)
  if (!lut) {
    lut = buildLut(make())
    if (lutCache.size > 24) lutCache.clear()
    lutCache.set(key, lut)
  }
  return lut
}

export class Renderer {
  private bgMemo = new Memo<HTMLCanvasElement>()
  private bgStatsMemo = new Memo<LightStats | null>()
  private baseMemo = new Memo<SubjectBase>()
  private finalMemo = new Memo<HTMLCanvasElement>()

  // -------------------------------------------------------------------------------
  // Background
  // -------------------------------------------------------------------------------
  background(doc: Doc, scale: number): { canvas: HTMLCanvasElement; key: string } {
    const bg = doc.background
    const W = Math.max(1, Math.round(doc.width * scale))
    const H = Math.max(1, Math.round(doc.height * scale))
    const key = JSON.stringify([
      W, H, scale, bg.kind, bg.assetId, bg.color, bg.color2, bg.gradientAngle,
      bg.x, bg.y, bg.scale, bg.flipX, bg.adjust, bg.blur,
    ])
    const canvas = this.bgMemo.get(key, () => {
      let c = createCanvas(W, H)
      const ctx = get2d(c)
      if (bg.kind === 'color') {
        ctx.fillStyle = bg.color
        ctx.fillRect(0, 0, W, H)
      } else if (bg.kind === 'gradient') {
        const rad = ((bg.gradientAngle - 90) * Math.PI) / 180
        const half = Math.abs((W / 2) * Math.cos(rad)) + Math.abs((H / 2) * Math.sin(rad))
        const g = ctx.createLinearGradient(
          W / 2 - Math.cos(rad) * half, H / 2 - Math.sin(rad) * half,
          W / 2 + Math.cos(rad) * half, H / 2 + Math.sin(rad) * half,
        )
        g.addColorStop(0, bg.color)
        g.addColorStop(1, bg.color2)
        ctx.fillStyle = g
        ctx.fillRect(0, 0, W, H)
      } else {
        const img = getImage(bg.assetId)
        if (img) {
          ctx.save()
          ctx.imageSmoothingQuality = 'high'
          ctx.scale(scale, scale)
          ctx.translate(bg.x, bg.y)
          ctx.scale(bg.flipX ? -bg.scale : bg.scale, bg.scale)
          ctx.drawImage(img, -img.width / 2, -img.height / 2)
          ctx.restore()
        }
      }
      if (!isIdentityAdjust(bg.adjust)) {
        const id = ctx.getImageData(0, 0, W, H)
        applyLut(id.data, cachedLut('a' + JSON.stringify(bg.adjust), () => makeAdjustFn(bg.adjust)))
        ctx.putImageData(id, 0, 0)
      }
      if (bg.blur > 0) c = blurCanvas(c, bg.blur * scale * (doc.scene.detail ?? 1))
      return c
    })
    return { canvas, key }
  }

  // -------------------------------------------------------------------------------
  // Subject, stage 1: resize + mask edge refinement + defringe
  // -------------------------------------------------------------------------------
  subjectSize(s: SubjectParams, scale: number): { sw: number; sh: number } | null {
    const src = getImage(s.assetId)
    if (!src) return null
    return {
      sw: Math.max(1, Math.min(8192, Math.round(src.width * s.scale * scale))),
      sh: Math.max(1, Math.min(8192, Math.round(src.height * s.scale * scale))),
    }
  }

  subjectBase(doc: Doc, scale: number): { base: SubjectBase; key: string } | null {
    const s = doc.subject
    const src = getImage(s.assetId)
    const mask = getMask(s.maskId)
    const size = this.subjectSize(s, scale)
    if (!src || !mask || !size) return null
    const { sw, sh } = size
    const e = s.edge
    const key = JSON.stringify([s.assetId, s.maskId, maskRev(s.maskId), sw, sh, scale, e])
    const base = this.baseMemo.get(key, () => {
      const c = createCanvas(sw, sh)
      const ctx = get2d(c)
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(src, 0, 0, sw, sh)
      const img = ctx.getImageData(0, 0, sw, sh)
      const px = img.data

      const mc = createCanvas(sw, sh)
      const mctx = get2d(mc)
      mctx.imageSmoothingQuality = 'high'
      mctx.drawImage(mask, 0, 0, sw, sh)
      const md = mctx.getImageData(0, 0, sw, sh).data

      const n = sw * sh
      const a0 = new Float32Array(n)
      for (let i = 0; i < n; i++) a0[i] = md[i * 4 + 3] / 255
      let a: Float32Array = a0

      // Grow / shrink the mask.
      if (e.shift !== 0) {
        const r = Math.abs(e.shift) * scale
        if (r >= 0.2) {
          const b = gaussBlur(Float32Array.from(a0), sw, sh, Math.max(0.3, r / 1.28))
          const t = e.shift > 0 ? 0.1 : 0.9
          a = new Float32Array(n)
          for (let i = 0; i < n; i++) a[i] = clamp01((b[i] - t) / 0.16 + 0.5)
        }
      }
      // Feather (soften) the edge.
      if (e.feather > 0) {
        const sigma = e.feather * scale * 0.5
        if (sigma >= 0.25) a = gaussBlur(a === a0 ? Float32Array.from(a) : a, sw, sh, sigma)
      }

      // Defringe: replace the colour of semi-transparent edge pixels (which still
      // contain the OLD background colour) by the colour of nearby solid subject.
      const strength = e.defringe / 100
      if (strength > 0) {
        const reach = Math.max(1.5, (3 + Math.max(0, e.shift) + e.feather) * scale)
        const wR = new Float32Array(n), wG = new Float32Array(n), wB = new Float32Array(n), w = new Float32Array(n)
        for (let i = 0, p = 0; i < n; i++, p += 4) {
          const av = a0[i]
          const wt = av >= 0.96 ? 1 : av > 0.75 ? ((av - 0.75) / 0.21) ** 2 : 0
          w[i] = wt
          wR[i] = px[p] * wt
          wG[i] = px[p + 1] * wt
          wB[i] = px[p + 2] * wt
        }
        const tmp = new Float32Array(n)
        gaussBlur(w, sw, sh, reach, tmp)
        gaussBlur(wR, sw, sh, reach, tmp)
        gaussBlur(wG, sw, sh, reach, tmp)
        gaussBlur(wB, sw, sh, reach, tmp)
        for (let i = 0, p = 0; i < n; i++, p += 4) {
          if (a[i] <= 0.002 || a0[i] >= 0.96) continue
          const ww = w[i]
          if (ww < 1e-5) continue
          const t = strength * clamp01((0.96 - a0[i]) / 0.5)
          px[p] += (wR[i] / ww - px[p]) * t
          px[p + 1] += (wG[i] / ww - px[p + 1]) * t
          px[p + 2] += (wB[i] / ww - px[p + 2]) * t
        }
      }

      for (let i = 0; i < n; i++) px[i * 4 + 3] = a[i] * 255 + 0.5
      ctx.putImageData(img, 0, 0)
      return { data: img, canvas: c }
    })
    return { base, key }
  }

  // -------------------------------------------------------------------------------
  // Background statistics (whole frame or the area around the subject)
  // -------------------------------------------------------------------------------
  backgroundStats(doc: Doc, scale: number, bg: { canvas: HTMLCanvasElement; key: string }): { stats: LightStats | null; key: string } {
    const s = doc.subject
    const W = bg.canvas.width
    const H = bg.canvas.height
    let rect = { x: 0, y: 0, w: W, h: H }
    const src = getImage(s.assetId)
    if (s.match.region === 'local' && src) {
      const b = maskBounds(s.maskId)
      if (b) {
        const m = subjectSourceMatrix(s, src.width, src.height, scale)
        const pts = [apply(m, b.x0, b.y0), apply(m, b.x1, b.y0), apply(m, b.x1, b.y1), apply(m, b.x0, b.y1)]
        let x0 = Math.min(...pts.map((p) => p[0]))
        let x1 = Math.max(...pts.map((p) => p[0]))
        let y0 = Math.min(...pts.map((p) => p[1]))
        let y1 = Math.max(...pts.map((p) => p[1]))
        const padX = (x1 - x0) * 0.6
        const padY = (y1 - y0) * 0.35
        const q = 16 * scale // quantise so tiny drags do not recompute
        x0 = Math.max(0, Math.floor((x0 - padX) / q) * q)
        y0 = Math.max(0, Math.floor((y0 - padY) / q) * q)
        x1 = Math.min(W, Math.ceil((x1 + padX) / q) * q)
        y1 = Math.min(H, Math.ceil((y1 + padY) / q) * q)
        if (x1 - x0 > 8 && y1 - y0 > 8) rect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
      }
    }
    // sky can only be above the horizon (or in the upper part when it is unknown)
    const hy = horizonY(doc)
    const skyBelowRow = hy !== null ? hy * scale : H * 0.6
    const key = bg.key + '|' + JSON.stringify(rect) + '|' + Math.round(skyBelowRow)
    const stats = this.bgStatsMemo.get(key, () => {
      const d = get2d(bg.canvas).getImageData(0, 0, W, H).data
      return lightStats(d, W, H, { rect, skyBelowRow })
    })
    return { stats, key: lightKey(stats) }
  }

  // -------------------------------------------------------------------------------
  // Subject, stage 2: colour match + manual adjustments + blur + grain
  // -------------------------------------------------------------------------------
  subjectFinal(doc: Doc, scale: number, base: { base: SubjectBase; key: string }, bgStats: { stats: LightStats | null; key: string } | null): HTMLCanvasElement {
    const s = doc.subject
    const src = getImage(s.assetId)
    const srcStats = src && s.assetId ? sourceLightStats(s.assetId, src) : null
    const useMatch = s.match.enabled && !!bgStats?.stats && !!srcStats
    const rl = s.relight
    const relight = rl.enabled && (rl.amount > 0 || rl.rim > 0)
    const key = JSON.stringify([
      base.key, useMatch ? [s.match, bgStats!.key] : 0, s.adjust, s.blur, s.grain,
      relight ? [rl, s.rotation, s.flipX] : 0,
    ])
    return this.finalMemo.get(key, () => {
      const { data } = base.base
      const img = new ImageData(new Uint8ClampedArray(data.data), data.width, data.height)
      const fns: ColorFn[] = []
      const parts: string[] = []
      if (useMatch) {
        fns.push(makeLightMatchFn(srcStats!, bgStats!.stats!, s.match))
        parts.push(lightKey(srcStats), bgStats!.key, JSON.stringify(s.match))
      }
      if (!isIdentityAdjust(s.adjust)) {
        fns.push(makeAdjustFn(s.adjust))
        parts.push(JSON.stringify(s.adjust))
      }
      if (fns.length) applyLut(img.data, cachedLut('s' + parts.join('|'), () => composeFns(fns)))
      if (relight) applyRelight(img, rl, localLightAngle(rl.angle, s.rotation, s.flipX))
      let c = createCanvas(img.width, img.height)
      get2d(c).putImageData(img, 0, 0)
      if (s.blur > 0) c = blurCanvas(c, s.blur * scale)
      if (s.grain > 0) {
        const ctx = get2d(c)
        const id = ctx.getImageData(0, 0, c.width, c.height)
        addGrain(id.data, c.width, c.height, s.grain * Math.sqrt(scale), 3)
        ctx.putImageData(id, 0, 0)
      }
      return c
    })
  }

  // -------------------------------------------------------------------------------
  // Full composite
  // -------------------------------------------------------------------------------
  render(doc: Doc, opts: RenderOptions): HTMLCanvasElement {
    const scale = opts.scale
    const W = Math.max(1, Math.round(doc.width * scale))
    const H = Math.max(1, Math.round(doc.height * scale))
    const out = createCanvas(W, H)
    const octx = get2d(out)
    const bg = this.background(doc, scale)
    if (!opts.subjectOnly) octx.drawImage(bg.canvas, 0, 0)
    const bgImg = getImage(doc.background.assetId)
    if (opts.healMask && bgImg && doc.background.kind === 'image') {
      const b = doc.background
      octx.save()
      octx.globalAlpha = 0.55
      octx.scale(scale, scale)
      octx.translate(b.x, b.y)
      octx.scale(b.flipX ? -b.scale : b.scale, b.scale)
      octx.drawImage(opts.healMask, -bgImg.width / 2, -bgImg.height / 2)
      octx.restore()
    }

    const s = doc.subject
    const src = getImage(s.assetId)
    const base = s.visible && !opts.hideSubject ? this.subjectBase(doc, scale) : null
    if (src && base) {
      const { width: sw, height: sh } = base.base.data
      let subj: HTMLCanvasElement
      if (opts.before) {
        subj = base.base.canvas
      } else {
        // Matching to a flat colour / gradient would just flatten the subject, so only photos count.
        const stats = s.match.enabled && doc.background.kind === 'image' ? this.backgroundStats(doc, scale, bg) : null
        subj = this.subjectFinal(doc, scale, base, stats)
      }

      // The subject on its own full-size transparent layer (needed for shadows/wrap).
      const layer = createCanvas(W, H)
      const lctx = get2d(layer)
      lctx.imageSmoothingQuality = 'high'
      lctx.setTransform(subjectLayerMatrix(s, sw, sh, scale))
      lctx.drawImage(subj, 0, 0)
      lctx.setTransform(1, 0, 0, 1, 0, 0)

      if (opts.ghost) {
        octx.save()
        octx.globalAlpha = 0.28
        octx.setTransform(subjectSourceMatrix(s, src.width, src.height, scale))
        octx.drawImage(src, 0, 0)
        octx.restore()
      }

      const bounds = maskBounds(s.maskId)
      if (!opts.before && !opts.ghost && bounds && !bounds.empty) {
        this.drawShadows(octx, layer, doc, scale, src, bounds)
      }
      if (!opts.before && s.lightWrap > 0 && !opts.subjectOnly) {
        this.lightWrap(layer, bg, doc, scale)
      }
      if (!opts.before) {
        const haze = this.hazeFor(doc, bg)
        if (haze.amount > 0.003) {
          lctx.save()
          lctx.globalCompositeOperation = 'source-atop'
          lctx.globalAlpha = haze.amount
          lctx.fillStyle = haze.color
          lctx.fillRect(0, 0, W, H)
          lctx.restore()
        }
      }
      octx.globalAlpha = s.opacity / 100
      octx.drawImage(layer, 0, 0)
      octx.globalAlpha = 1
    }

    // Parts of the background painted "in front" cover the subject again
    // (a railing, a table, grass over the shoes...).
    const occ = doc.background.occlusionId ? getMask(doc.background.occlusionId) : undefined
    if (occ && bgImg && doc.background.kind === 'image' && !opts.subjectOnly) {
      const b = doc.background
      const front = createCanvas(W, H)
      const fctx = get2d(front)
      fctx.save()
      fctx.scale(scale, scale)
      fctx.translate(b.x, b.y)
      fctx.scale(b.flipX ? -b.scale : b.scale, b.scale)
      fctx.drawImage(occ, -bgImg.width / 2, -bgImg.height / 2)
      fctx.restore()
      if (opts.occlusionOverlay) {
        const tint = createCanvas(W, H)
        const tctx = get2d(tint)
        tctx.drawImage(front, 0, 0)
        tctx.globalCompositeOperation = 'source-in'
        tctx.fillStyle = 'rgba(80,150,255,0.55)'
        tctx.fillRect(0, 0, W, H)
        fctx.globalCompositeOperation = 'source-in'
        fctx.drawImage(bg.canvas, 0, 0)
        octx.drawImage(front, 0, 0)
        octx.drawImage(tint, 0, 0)
      } else {
        fctx.globalCompositeOperation = 'source-in'
        fctx.drawImage(bg.canvas, 0, 0)
        octx.drawImage(front, 0, 0)
      }
    }

    const g = doc.global
    if (!opts.before && (!isIdentityAdjust(g.adjust) || g.grain > 0 || g.vignette > 0)) {
      const id = octx.getImageData(0, 0, W, H)
      if (!isIdentityAdjust(g.adjust)) {
        applyLut(id.data, cachedLut('g' + JSON.stringify(g.adjust), () => makeAdjustFn(g.adjust)))
      }
      if (g.vignette > 0 && !opts.subjectOnly) addVignette(id.data, W, H, g.vignette)
      if (g.grain > 0) addGrain(id.data, W, H, g.grain * Math.sqrt(scale), 7)
      octx.putImageData(id, 0, 0)
    }
    return out
  }

  private hazeColorMemo = new Memo<string>()
  private hazinessMemo = new Memo<number>()

  /**
   * How hazy the scene is near the horizon (0 = crystal clear, 1 = thick haze), using
   * the "dark channel": in clear air, distant things still have some very dark pixels;
   * haze lifts them all toward grey. Sky is skipped.
   */
  private haziness(doc: Doc, bg: { canvas: HTMLCanvasElement; key: string }, hy: number): number {
    const scale = bg.canvas.width / doc.width
    return this.hazinessMemo.get(bg.key + '|' + Math.round(hy), () => {
      const W = bg.canvas.width
      const H = bg.canvas.height
      const y0 = Math.max(0, Math.floor((hy - doc.height * 0.08) * scale))
      const y1 = Math.min(H, Math.ceil((hy + doc.height * 0.04) * scale))
      if (y1 - y0 < 2) return 0
      const d = get2d(bg.canvas).getImageData(0, y0, W, y1 - y0).data
      const darks: number[] = []
      for (let p = 0; p < d.length; p += 12) {
        const r = d[p], g = d[p + 1], b = d[p + 2]
        const max = Math.max(r, g, b), min = Math.min(r, g, b)
        const l = 0.299 * r + 0.587 * g + 0.114 * b
        if ((l > 150 && (max - min) / Math.max(1, max) < 0.25) || (b > r + 12 && b > 110 && l > 90)) continue
        darks.push(min / 255)
      }
      if (darks.length < 50) return 0
      darks.sort((a, b) => a - b)
      const dc = darks[Math.floor(darks.length * 0.25)]
      return clamp01((dc - 0.2) / 0.35)
    })
  }

  /** Haze colour (scene near the horizon) and strength (manual + distance-based). */
  private hazeFor(doc: Doc, bg: { canvas: HTMLCanvasElement; key: string }): { amount: number; color: string } {
    const hz = doc.subject.haze
    let amount = hz.amount / 100
    const hy = horizonY(doc)
    if (hz.auto && hy !== null && doc.scene.perspective) {
      const feet = feetPoint(doc)
      if (feet) {
        const far = clamp01(1 - (feet[1] - hy) / (doc.height * 0.45))
        amount += 0.3 * far * far * this.haziness(doc, bg, hy)
      }
    }
    amount = Math.min(0.85, amount)
    if (amount <= 0.003) return { amount: 0, color: '#000' }
    if (hz.color) return { amount, color: hz.color }
    const W = bg.canvas.width
    const H = bg.canvas.height
    const yFrac = hy !== null ? hy / doc.height : 0.3
    const color = this.hazeColorMemo.get(bg.key + '|' + yFrac.toFixed(3), () => {
      const y0 = Math.max(0, Math.floor(H * (yFrac - 0.06)))
      const y1 = Math.min(H, Math.ceil(H * (yFrac + 0.02)))
      const d = get2d(bg.canvas).getImageData(0, y0, W, Math.max(1, y1 - y0)).data
      let r = 0, g = 0, b = 0, n = 0
      for (let p = 0; p < d.length; p += 16) {
        if (d[p + 3] === 0) continue
        r += d[p]
        g += d[p + 1]
        b += d[p + 2]
        n++
      }
      if (!n) return '#c8d0d8'
      // haze is the bright, low-contrast tone of the distance: lift it a little
      const lift = (v: number) => Math.round(Math.min(255, (v / n) * 0.75 + 255 * 0.25))
      return `rgb(${lift(r)},${lift(g)},${lift(b)})`
    })
    return { amount, color }
  }

  private drawShadows(
    octx: CanvasRenderingContext2D,
    layer: HTMLCanvasElement,
    doc: Doc,
    scale: number,
    src: HTMLCanvasElement,
    b: NonNullable<ReturnType<typeof maskBounds>>,
  ) {
    const s = doc.subject
    const sh = s.shadow
    if (!sh.contact.enabled && !sh.cast.enabled && !sh.drop.enabled && !sh.reflection.enabled) return
    const W = layer.width
    const H = layer.height
    const m = subjectSourceMatrix(s, src.width, src.height, scale)
    const corners = [apply(m, b.x0, b.y0), apply(m, b.x1, b.y0), apply(m, b.x1, b.y1), apply(m, b.x0, b.y1)]
    const minX = Math.min(...corners.map((p) => p[0]))
    const maxX = Math.max(...corners.map((p) => p[0]))
    const minY = Math.min(...corners.map((p) => p[1]))
    const [fx, fy] = apply(m, b.footX, b.y1)
    const height = Math.max(1, fy - minY)

    // Cast and drop shadows are computed only inside the region they can reach.
    const L = sh.cast.length / 100
    const tanT = Math.tan((sh.cast.angle * Math.PI) / 180)
    const rad = (sh.drop.angle * Math.PI) / 180
    const px = scale * (doc.scene.detail ?? 1) // pixel-sized effects follow the picture enlargement
    const dx = Math.cos(rad) * sh.drop.distance * px
    const dy = Math.sin(rad) * sh.drop.distance * px
    const useCast = sh.cast.enabled && sh.cast.opacity > 0
    const useDrop = sh.drop.enabled && sh.drop.opacity > 0
    const pts: [number, number][] = [...corners]
    if (useCast) for (const [x, y] of corners) pts.push([x + tanT * L * (fy - y), fy - L * (fy - y)])
    if (useDrop) for (const [x, y] of corners) pts.push([x + dx, y + dy])
    const pad = Math.ceil(Math.max(useCast ? sh.cast.blur : 0, useDrop ? sh.drop.blur : 0) * px * 3 + 4)
    const rx0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[0])) - pad))
    const ry0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[1])) - pad))
    const rx1 = Math.min(W, Math.ceil(Math.max(...pts.map((p) => p[0])) + pad))
    const ry1 = Math.min(H, Math.ceil(Math.max(...pts.map((p) => p[1])) + pad))
    const RW = rx1 - rx0
    const RH = ry1 - ry0

    if ((useCast || useDrop) && RW > 1 && RH > 1) {
      // subject silhouette in shadow colour, in region coordinates
      const silhouette = createCanvas(RW, RH)
      const sctx = get2d(silhouette)
      sctx.drawImage(layer, -rx0, -ry0)
      sctx.globalCompositeOperation = 'source-in'
      sctx.fillStyle = sh.color
      sctx.fillRect(0, 0, RW, RH)

      // Cast shadow: silhouette projected onto the ground plane from the feet line.
      if (useCast) {
        const fyR = fy - ry0
        const proj = createCanvas(RW, RH)
        const pctx = get2d(proj)
        pctx.setTransform(1, 0, -tanT * L, L, tanT * L * fyR, fyR * (1 - L))
        pctx.drawImage(silhouette, 0, 0)
        pctx.setTransform(1, 0, 0, 1, 0, 0)
        // fade with distance from the feet
        pctx.globalCompositeOperation = 'destination-in'
        const farY = fyR - L * height
        const grad = pctx.createLinearGradient(0, fyR, 0, Math.abs(farY - fyR) < 1 ? fyR - 1 : farY)
        grad.addColorStop(0, 'rgba(0,0,0,1)')
        grad.addColorStop(1, 'rgba(0,0,0,0.15)')
        pctx.fillStyle = grad
        pctx.fillRect(0, 0, RW, RH)
        const blurred = blurCanvas(proj, sh.cast.blur * px)
        octx.globalAlpha = sh.cast.opacity / 100
        octx.drawImage(blurred, rx0, ry0)
        octx.globalAlpha = 1
      }

      // Drop shadow: offset, blurred silhouette (good for objects against walls).
      if (useDrop) {
        const blurred = blurCanvas(silhouette, sh.drop.blur * px)
        octx.globalAlpha = sh.drop.opacity / 100
        octx.drawImage(blurred, rx0 + dx, ry0 + dy)
        octx.globalAlpha = 1
      }
    }

    // Reflection on a wet / polished floor: the subject mirrored at the feet line,
    // fading out with distance and slightly blurred.
    if (sh.reflection.enabled && sh.reflection.opacity > 0) {
      const refl = createCanvas(W, H)
      const rctx = get2d(refl)
      rctx.setTransform(1, 0, 0, -1, 0, 2 * fy)
      rctx.drawImage(layer, 0, 0)
      rctx.setTransform(1, 0, 0, 1, 0, 0)
      rctx.globalCompositeOperation = 'destination-in'
      const fadeEnd = fy + height * Math.max(0.05, sh.reflection.fade / 100)
      const g = rctx.createLinearGradient(0, fy, 0, fadeEnd)
      g.addColorStop(0, 'rgba(0,0,0,1)')
      g.addColorStop(1, 'rgba(0,0,0,0)')
      rctx.fillStyle = g
      rctx.fillRect(0, fy, W, H - fy)
      rctx.clearRect(0, 0, W, Math.max(0, Math.floor(fy)))
      octx.globalAlpha = sh.reflection.opacity / 100
      octx.drawImage(blurCanvas(refl, 1.2 * px), 0, 0)
      octx.globalAlpha = 1
    }

    // Contact shadow: soft dark ellipse where the subject touches the ground.
    if (sh.contact.enabled && sh.contact.opacity > 0) {
      const rx = Math.max(2, ((maxX - minX) * sh.contact.size) / 200)
      const ry = Math.max(1.5, rx * 0.14)
      const soft = sh.contact.softness / 100
      const op = sh.contact.opacity / 100
      octx.save()
      octx.translate(fx, fy - ry * 0.35)
      octx.scale(1, ry / rx)
      const g = octx.createRadialGradient(0, 0, 0, 0, 0, rx)
      g.addColorStop(0, rgba(sh.color, op))
      g.addColorStop(Math.max(0.05, 0.6 - soft * 0.55), rgba(sh.color, op * 0.7))
      g.addColorStop(1, rgba(sh.color, 0))
      octx.fillStyle = g
      octx.beginPath()
      octx.arc(0, 0, rx, 0, Math.PI * 2)
      octx.fill()
      octx.restore()
    }
  }

  /** Light wrap: let blurred background light bleed over the subject's edges. */
  private lightWrap(layer: HTMLCanvasElement, bg: { canvas: HTMLCanvasElement; key: string }, doc: Doc, scale: number) {
    const s = doc.subject
    const amount = s.lightWrap / 100
    const W = layer.width
    const H = layer.height
    // Work only inside the subject's bounding box.
    const src = getImage(s.assetId)
    const b = maskBounds(s.maskId)
    if (!src || !b) return
    const m = subjectSourceMatrix(s, src.width, src.height, scale)
    const pts = [apply(m, b.x0, b.y0), apply(m, b.x1, b.y0), apply(m, b.x1, b.y1), apply(m, b.x0, b.y1)]
    // The wrap is a thin rim of light: its width is limited to a few % of the subject's
    // own size, otherwise a small figure gets covered in background light (looks foggy).
    const subjH = Math.max(1, Math.max(...pts.map((p) => p[1])) - Math.min(...pts.map((p) => p[1])))
    const size = Math.max(0.5, Math.min(s.lightWrapSize * scale * (doc.scene.detail ?? 1), subjH * 0.025))
    const pad = Math.ceil(size * 3 + 2)
    const x0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[0])) - pad))
    const y0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[1])) - pad))
    const x1 = Math.min(W, Math.ceil(Math.max(...pts.map((p) => p[0])) + pad))
    const y1 = Math.min(H, Math.ceil(Math.max(...pts.map((p) => p[1])) + pad))
    const rw = x1 - x0
    const rh = y1 - y0
    if (rw <= 2 || rh <= 2) return

    // blurred background, only for the region around the subject
    const crop = createCanvas(rw, rh)
    get2d(crop).drawImage(bg.canvas, -x0, -y0)
    const blurredBg = blurCanvas(crop, size)
    const lctx = get2d(layer)
    const L = lctx.getImageData(x0, y0, rw, rh)
    const B = get2d(blurredBg).getImageData(0, 0, rw, rh).data
    const d = L.data
    const n = rw * rh
    const ab = new Float32Array(n)
    for (let i = 0; i < n; i++) ab[i] = d[i * 4 + 3] / 255
    gaussBlur(ab, rw, rh, size * 0.6)
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const a = d[p + 3] / 255
      if (a <= 0) continue
      const k = a * clamp01((1 - ab[i]) * 2.2) * amount
      if (k < 0.003) continue
      for (let c = 0; c < 3; c++) {
        const v = d[p + c] / 255
        const bb = B[p + c] / 255
        const screen = 1 - (1 - v) * (1 - bb)
        const target = 0.5 * bb + 0.5 * screen
        d[p + c] = (v + (target - v) * k) * 255
      }
    }
    lctx.putImageData(L, x0, y0)
  }
}
