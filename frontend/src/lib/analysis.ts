/**
 * "Auto match" analysis: measures the background and the subject and proposes
 * settings so the subject looks like it was photographed in the scene.
 *
 *  - colour / brightness / contrast  -> Lab statistics transfer (always on)
 *  - sensor noise                    -> subject grain
 *  - sharpness / softness            -> subject blur
 *  - light direction (left / right)  -> shadow direction
 */

import type { Doc } from '../types'
import { getImage, getMask } from './assets'
import { createCanvas, gaussBlur, get2d } from './filters'
import { lightStats } from './lightmatch'
import { apply, maskBounds, subjectSourceMatrix } from './geometry'
import type { Renderer } from './render'

function toGray(d: Uint8ClampedArray, n: number): Float32Array {
  const g = new Float32Array(n)
  for (let i = 0, p = 0; i < n; i++, p += 4) g[i] = d[p] * 0.299 + d[p + 1] * 0.587 + d[p + 2] * 0.114
  return g
}

function median(values: number[]): number {
  if (!values.length) return 0
  values.sort((a, b) => a - b)
  return values[Math.floor(values.length / 2)]
}

/** Noise sigma (0..255 units) from the Laplacian residual in flat areas. */
function noiseLevel(gray: Float32Array, w: number, h: number, valid?: (i: number) => boolean): number {
  const res: number[] = []
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 60000)))
  for (let y = 1; y < h - 1; y += step) {
    for (let x = 1; x < w - 1; x += step) {
      const i = y * w + x
      if (valid && !(valid(i) && valid(i - 1) && valid(i + 1) && valid(i - w) && valid(i + w))) continue
      const gx = Math.abs(gray[i + 1] - gray[i - 1])
      const gy = Math.abs(gray[i + w] - gray[i - w])
      if (gx + gy > 24) continue // skip edges / texture
      res.push(Math.abs(4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w]))
    }
  }
  if (res.length < 200) return 0
  return (median(res) * 1.4826) / Math.sqrt(20)
}

/** Ratio of fine-detail energy to coarse-detail energy (higher = sharper). */
function sharpness(gray: Float32Array, w: number, h: number, valid?: (i: number) => boolean): number {
  let fine = 0
  let coarse = 0
  let n = 0
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 80000)))
  for (let y = 3; y < h - 3; y += step) {
    for (let x = 3; x < w - 3; x += step) {
      const i = y * w + x
      if (valid && !(valid(i - 3) && valid(i + 3) && valid(i - 3 * w) && valid(i + 3 * w))) continue
      fine += Math.abs(gray[i + 1] - gray[i - 1]) + Math.abs(gray[i + w] - gray[i - w])
      coarse += Math.abs(gray[i + 3] - gray[i - 3]) + Math.abs(gray[i + 3 * w] - gray[i - 3 * w])
      n++
    }
  }
  if (n < 200 || coarse < 1) return 0
  return fine / coarse
}

export interface AutoMatchResult {
  grain: number
  blur: number
  lightFrom: 'left' | 'right' | 'top'
  castAngle: number
  dropAngle: number
  backgroundBrightness: number
  /** colour of the brightest light in the scene (sun, sky, lamps) */
  lightColor: string
  /** harsh direct light (sun, spotlights) vs soft light (overcast, indoors) */
  harsh: boolean
  /** how much brighter (+) or darker (-) the old background at the cut-out edge is than the new one */
  edgeContrast: number
  /** direction towards the light for re-lighting, degrees (0 right, -90 up, 180 left) */
  lightAngle: number
  notes: string[]
}

export function analyseScene(doc: Doc, renderer: Renderer, scale: number): AutoMatchResult | null {
  const src = getImage(doc.subject.assetId)
  const base = renderer.subjectBase(doc, scale)
  if (!src || !base) return null
  const bg = renderer.background(doc, scale)
  const W = bg.canvas.width
  const H = bg.canvas.height
  const bgData = get2d(bg.canvas).getImageData(0, 0, W, H).data
  const bgGray = toGray(bgData, W * H)

  // Region of the background around the subject
  const b = maskBounds(doc.subject.maskId)
  const m = subjectSourceMatrix(doc.subject, src.width, src.height, scale)
  let rx0 = 0, ry0 = 0, rx1 = W, ry1 = H
  if (b) {
    const pts = [apply(m, b.x0, b.y0), apply(m, b.x1, b.y1), apply(m, b.x1, b.y0), apply(m, b.x0, b.y1)]
    const xs = pts.map((p) => p[0])
    const ys = pts.map((p) => p[1])
    const pw = (Math.max(...xs) - Math.min(...xs)) * 0.75
    const ph = (Math.max(...ys) - Math.min(...ys)) * 0.4
    rx0 = Math.max(0, Math.floor(Math.min(...xs) - pw))
    rx1 = Math.min(W, Math.ceil(Math.max(...xs) + pw))
    ry0 = Math.max(0, Math.floor(Math.min(...ys) - ph))
    ry1 = Math.min(H, Math.ceil(Math.max(...ys) + ph))
  }
  const inRegion = (i: number) => {
    const x = i % W
    const y = (i / W) | 0
    return x >= rx0 && x < rx1 && y >= ry0 && y < ry1 && bgData[i * 4 + 3] > 0
  }

  const { data: sd } = base.base
  const sw = sd.width
  const sh = sd.height
  const sGray = toGray(sd.data, sw * sh)
  const solid = (i: number) => i >= 0 && i < sw * sh && sd.data[i * 4 + 3] > 250

  const notes: string[] = []

  // A background that had to be scaled up (small photo, big picture) is soft and smooth only
  // because of the scaling: do not soften the person or add strong grain to match it.
  const bgUp = doc.background.kind === 'image' ? Math.max(1, doc.background.scale) : 1
  const bgUpscaled = bgUp > 1.15

  // Noise -> grain
  const nb = noiseLevel(bgGray, W, H, inRegion)
  const ns = noiseLevel(sGray, sw, sh, solid)
  const extraNoise = Math.max(0, nb - ns)
  const grain = Math.round(Math.min(60, (extraNoise / Math.max(0.35, Math.sqrt(scale))) * 9) / bgUp)
  if (grain > 0) notes.push(`background is grainier (+${grain} grain)`)

  // Sharpness -> blur
  const kb = sharpness(bgGray, W, H, inRegion)
  const ks = sharpness(sGray, sw, sh, solid)
  let blur = 0
  // Only soften when the subject is clearly sharper, and never by much: an over-soft
  // subject looks worse than a slightly crisp one.
  if (!bgUpscaled && kb > 0 && ks > 0 && ks > kb * 1.3) {
    blur = Math.min(0.8, (ks / kb - 1.3) * 1.5) / Math.max(scale, 0.5)
    blur = Math.round(Math.min(1, blur) * 10) / 10
    if (blur > 0) notes.push(`subject is sharper than the scene (softened ${blur}px)`)
  }

  // Light direction from the brightness balance of the background (upper 70%).
  let left = 0, right = 0, ln = 0, rn = 0, top = 0, bottom = 0, tn = 0, bn = 0
  const yMax = Math.floor(H * 0.7)
  const step = Math.max(1, Math.floor(Math.sqrt((W * H) / 50000)))
  for (let y = 0; y < yMax; y += step) {
    for (let x = 0; x < W; x += step) {
      const v = bgGray[y * W + x]
      if (x < W / 3) { left += v; ln++ } else if (x > (2 * W) / 3) { right += v; rn++ }
      if (y < H * 0.25) { top += v; tn++ } else { bottom += v; bn++ }
    }
  }
  left /= Math.max(1, ln)
  right /= Math.max(1, rn)
  top /= Math.max(1, tn)
  bottom /= Math.max(1, bn)
  const diff = (right - left) / Math.max(1, right + left)
  let lightFrom: AutoMatchResult['lightFrom'] = 'top'
  let castAngle = 0
  let dropAngle = 90
  if (Math.abs(diff) > 0.035) {
    lightFrom = diff > 0 ? 'right' : 'left'
    const strength = Math.min(1, Math.abs(diff) * 6)
    castAngle = Math.round((diff > 0 ? -1 : 1) * (20 + 30 * strength))
    dropAngle = diff > 0 ? 145 : 35
    notes.push(`light seems to come from the ${lightFrom}`)
  }
  let mean = 0
  for (let i = 0; i < bgGray.length; i += 7) mean += bgGray[i]
  mean /= Math.ceil(bgGray.length / 7)

  // Light colour: average of the brightest 2% of the scene, softened toward white.
  const hist = new Uint32Array(256)
  for (let i = 0; i < bgGray.length; i += 3) hist[Math.min(255, bgGray[i] | 0)]++
  let acc = 0
  let thr = 255
  const total = Math.ceil(bgGray.length / 3)
  for (let v = 255; v >= 0; v--) {
    acc += hist[v]
    if (acc >= total * 0.02) {
      thr = v
      break
    }
  }
  let lr = 0, lg = 0, lb = 0, ln2 = 0
  for (let i = 0, p = 0; i < bgGray.length; i += 3, p += 12) {
    if (bgGray[i] >= thr && bgData[p + 3] > 0) {
      lr += bgData[p]
      lg += bgData[p + 1]
      lb += bgData[p + 2]
      ln2++
    }
  }
  const soft = (v: number) => Math.round(Math.min(255, (ln2 ? v / ln2 : 255) * 0.6 + 255 * 0.4))
  const hex = (v: number) => v.toString(16).padStart(2, '0')
  const lightColor = `#${hex(soft(lr))}${hex(soft(lg))}${hex(soft(lb))}`
  const lightAngle = lightFrom === 'left' ? -150 : lightFrom === 'right' ? -30 : -90
  // Harsh vs soft light: spread between lit and shaded surfaces (sky ignored).
  const ls = lightStats(bgData, W, H)
  const harsh = !!ls && ls.p90 / ls.p10 > 12 && ls.key > 0.06
  if (harsh) notes.push('harsh direct light: crisp shadows')

  // Halo risk: compare the subject's ORIGINAL background just outside its outline with
  // the new background where it is placed.
  let edgeContrast = 0
  const mask = getMask(doc.subject.maskId)
  if (mask) {
    const k = Math.min(1, 400 / Math.max(src.width, src.height))
    const w = Math.max(4, Math.round(src.width * k)), h = Math.max(4, Math.round(src.height * k))
    const sc = createCanvas(w, h), mc = createCanvas(w, h)
    get2d(sc).drawImage(src, 0, 0, w, h)
    get2d(mc).drawImage(mask, 0, 0, w, h)
    const sp = get2d(sc).getImageData(0, 0, w, h).data
    const mp = get2d(mc).getImageData(0, 0, w, h).data
    const a = new Float32Array(w * h)
    for (let i = 0; i < w * h; i++) a[i] = mp[i * 4 + 3] / 255
    const ab = gaussBlur(Float32Array.from(a), w, h, 3)
    let ring = 0, rn = 0
    for (let i = 0; i < w * h; i++) {
      if (a[i] < 0.1 && ab[i] > 0.08) {
        ring += 0.299 * sp[i * 4] + 0.587 * sp[i * 4 + 1] + 0.114 * sp[i * 4 + 2]
        rn++
      }
    }
    let nb = 0, nn = 0
    for (let y = ry0; y < ry1; y += 3) {
      for (let x = rx0; x < rx1; x += 3) {
        const i = y * W + x
        if (bgData[i * 4 + 3] === 0) continue
        nb += bgGray[i]
        nn++
      }
    }
    if (rn > 20 && nn > 20) edgeContrast = ring / rn - nb / nn
    if (Math.abs(edgeContrast) > 35) notes.push('trimmed the cut-out edge to hide the old background')
  }

  return {
    grain, blur, lightFrom, castAngle, dropAngle, backgroundBrightness: mean / 255, lightColor, lightAngle,
    harsh, edgeContrast, notes,
  }
}

/** Plain-language description of the background's light, used to prompt the AI. */
export function describeLighting(doc: Doc, renderer: Renderer, scale: number): string {
  if (doc.background.kind !== 'image') return ''
  const bg = renderer.background(doc, Math.min(scale, 0.5))
  const W = bg.canvas.width
  const H = bg.canvas.height
  const d = get2d(bg.canvas).getImageData(0, 0, W, H).data
  let r = 0, g = 0, b = 0, n = 0
  for (let p = 0; p < d.length; p += 4 * 7) {
    if (d[p + 3] === 0) continue
    r += d[p]
    g += d[p + 1]
    b += d[p + 2]
    n++
  }
  if (!n) return ''
  r /= n
  g /= n
  b /= n
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  const warmth = (r - b) / 255
  const tone = warmth > 0.12 ? 'warm golden' : warmth < -0.04 ? 'cool bluish' : 'neutral'
  const level = lum > 0.6 ? 'bright' : lum < 0.3 ? 'dim, low-light' : 'soft'
  const a = analyseScene(doc, renderer, scale)
  const side = a && a.lightFrom !== 'top' ? ` coming from the ${a.lightFrom}` : ''
  return `Lit like the destination scene: ${level}, ${tone} light${side}`
}
