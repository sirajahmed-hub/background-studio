/**
 * "Select & cut": the user marks parts of the photo by hand (lasso, polygon, box or similar
 * colour) and then removes them, keeps only them or brings them back.
 *
 * The selection lives in the subject's own pixel space (same size as its mask), so it stays on
 * the right parts however the photo is moved, scaled, rotated or flipped. White + alpha, like masks.
 */

import type { SubjectParams } from '../types'
import { getImage, getMask } from './assets'
import { createCanvas, get2d } from './filters'
import { apply, subjectSourceMatrix } from './geometry'

export type SelOp = 'new' | 'add' | 'subtract'
export type Pt = { x: number; y: number }

let sel: { assetId: string; canvas: HTMLCanvasElement; empty: boolean } | null = null

export function getSelection(assetId: string | null): HTMLCanvasElement | null {
  return sel && !sel.empty && sel.assetId === assetId ? sel.canvas : null
}

export function clearSelection(): void {
  sel = null
}

/** Mask-sized canvas the selection is drawn in (the subject's pixel space). */
function target(s: SubjectParams): { w: number; h: number } | null {
  const mask = getMask(s.maskId)
  const img = getImage(s.assetId)
  if (mask) return { w: mask.width, h: mask.height }
  if (img) return { w: img.width, h: img.height }
  return null
}

/** Puts `shape` (white + alpha, selection-sized) into the selection the way `op` says. */
function combine(s: SubjectParams, w: number, h: number, shape: HTMLCanvasElement, op: SelOp): void {
  if (!s.assetId) return
  if (!sel || sel.assetId !== s.assetId || sel.canvas.width !== w || sel.canvas.height !== h || op === 'new') {
    sel = { assetId: s.assetId, canvas: createCanvas(w, h), empty: true }
  }
  const ctx = get2d(sel.canvas)
  ctx.save()
  ctx.globalCompositeOperation = op === 'subtract' ? 'destination-out' : 'source-over'
  ctx.drawImage(shape, 0, 0)
  ctx.restore()
  sel.empty = isEmpty(sel.canvas)
}

function isEmpty(c: HTMLCanvasElement): boolean {
  const f = Math.min(1, 256 / Math.max(c.width, c.height))
  const w = Math.max(1, Math.round(c.width * f))
  const h = Math.max(1, Math.round(c.height * f))
  const small = createCanvas(w, h)
  const ctx = get2d(small)
  ctx.drawImage(c, 0, 0, w, h)
  const d = ctx.getImageData(0, 0, w, h).data
  for (let i = 3; i < d.length; i += 4) if (d[i] > 4) return false
  return true
}

/** Select inside a closed outline given in document pixels (lasso, polygon, box). */
export function selectOutline(s: SubjectParams, pts: Pt[], op: SelOp): void {
  const t = target(s)
  if (!t || pts.length < 3) return
  const inv = subjectSourceMatrix(s, t.w, t.h).inverse()
  const shape = createCanvas(t.w, t.h)
  const ctx = get2d(shape)
  ctx.fillStyle = '#fff'
  ctx.beginPath()
  pts.forEach((p, i) => {
    const [x, y] = apply(inv, p.x, p.y)
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  })
  ctx.closePath()
  ctx.fill()
  combine(s, t.w, t.h, shape, op)
}

/**
 * Magic wand: select the area around `at` (document pixels) whose colour is close to the colour
 * clicked. `tolerance` 0-100. With `contiguous` off, every pixel of that colour in the photo.
 * Returns false when the click is outside the photo.
 */
export function selectSimilar(s: SubjectParams, at: Pt, tolerance: number, contiguous: boolean, op: SelOp): boolean {
  const t = target(s)
  const img = getImage(s.assetId)
  if (!t || !img) return false
  const { w, h } = t
  const [fx, fy] = apply(subjectSourceMatrix(s, w, h).inverse(), at.x, at.y)
  const sx = Math.floor(fx)
  const sy = Math.floor(fy)
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return false

  const src = createCanvas(w, h)
  const sctx = get2d(src)
  sctx.drawImage(img, 0, 0, w, h)
  const px = sctx.getImageData(0, 0, w, h).data
  const i0 = (sy * w + sx) * 4
  const r0 = px[i0], g0 = px[i0 + 1], b0 = px[i0 + 2]
  // distance in RGB, scaled so 100 % tolerance covers every colour
  const limit = ((tolerance / 100) * 255) ** 2 * 3
  const near = (i: number) => {
    const dr = px[i] - r0, dg = px[i + 1] - g0, db = px[i + 2] - b0
    return dr * dr + dg * dg + db * db <= limit
  }

  const out = new Uint8Array(w * h)
  if (contiguous) {
    const stack = new Int32Array(w * h)
    let top = 0
    stack[top++] = sy * w + sx
    out[sy * w + sx] = 1
    const visit = (n: number) => {
      if (!out[n] && near(n * 4)) {
        out[n] = 1
        stack[top++] = n
      }
    }
    while (top > 0) {
      const k = stack[--top]
      const x = k % w
      if (x > 0) visit(k - 1)
      if (x < w - 1) visit(k + 1)
      if (k >= w) visit(k - w)
      if (k < w * (h - 1)) visit(k + w)
    }
  } else {
    for (let k = 0; k < w * h; k++) if (near(k * 4)) out[k] = 1
  }

  const data = new ImageData(w, h)
  for (let k = 0; k < w * h; k++) {
    if (out[k]) {
      const i = k * 4
      data.data[i] = data.data[i + 1] = data.data[i + 2] = data.data[i + 3] = 255
    }
  }
  const hard = createCanvas(w, h)
  get2d(hard).putImageData(data, 0, 0)
  // soften the stair-steps a little
  const shape = createCanvas(w, h)
  const ctx = get2d(shape)
  ctx.filter = `blur(${Math.max(0.6, Math.max(w, h) / 2500)}px)`
  ctx.drawImage(hard, 0, 0)
  combine(s, w, h, shape, op)
  return true
}

/** Swap selected and not selected. */
export function invertSelection(s: SubjectParams): void {
  const t = target(s)
  if (!t || !s.assetId) return
  const inv = createCanvas(t.w, t.h)
  const ctx = get2d(inv)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, t.w, t.h)
  const cur = getSelection(s.assetId)
  if (cur) {
    ctx.globalCompositeOperation = 'destination-out'
    ctx.drawImage(cur, 0, 0)
  }
  combine(s, t.w, t.h, inv, 'new')
}

/**
 * Applies the selection to a mask canvas (a fresh snapshot):
 * remove = cut the selected parts away, keep = keep only them, restore = bring them back.
 */
export function applySelectionToMask(mask: HTMLCanvasElement, selection: HTMLCanvasElement, how: 'remove' | 'keep' | 'restore'): void {
  const ctx = get2d(mask)
  ctx.save()
  ctx.globalCompositeOperation = how === 'remove' ? 'destination-out' : how === 'keep' ? 'destination-in' : 'source-over'
  ctx.drawImage(selection, 0, 0, mask.width, mask.height)
  ctx.restore()
}

/**
 * Draws the selection over the editor (blue tint + outline) into `out`, whose pixels cover the
 * document at `k` canvas pixels per document pixel.
 */
export function drawSelectionOverlay(out: HTMLCanvasElement, s: SubjectParams, k: number): void {
  const ctx = get2d(out)
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, out.width, out.height)
  const cur = getSelection(s.assetId)
  if (!cur) return
  // the selection at screen size
  const area = createCanvas(out.width, out.height)
  const actx = get2d(area)
  actx.setTransform(subjectSourceMatrix(s, cur.width, cur.height, k))
  actx.drawImage(cur, 0, 0)
  // outline = the area minus itself moved by a pixel in each direction
  const edge = createCanvas(out.width, out.height)
  const ectx = get2d(edge)
  const tmp = createCanvas(out.width, out.height)
  const tctx = get2d(tmp)
  for (const [dx, dy] of [[1.5, 0], [-1.5, 0], [0, 1.5], [0, -1.5]]) {
    tctx.globalCompositeOperation = 'copy'
    tctx.drawImage(area, 0, 0)
    tctx.globalCompositeOperation = 'destination-out'
    tctx.drawImage(area, dx, dy)
    ectx.drawImage(tmp, 0, 0)
  }
  ctx.save()
  ctx.drawImage(area, 0, 0)
  ctx.globalCompositeOperation = 'source-in'
  ctx.fillStyle = 'rgba(70, 140, 255, 0.38)'
  ctx.fillRect(0, 0, out.width, out.height)
  ctx.restore()
  ectx.globalCompositeOperation = 'source-in'
  ectx.fillStyle = '#7fb2ff'
  ectx.fillRect(0, 0, edge.width, edge.height)
  ctx.drawImage(edge, 0, 0)
}
