/**
 * The "remove objects" paint layer. It lives in the background image's own pixel
 * space, so it stays aligned however the background is moved or zoomed.
 * Painted = alpha 255 (shown in red on the canvas).
 */

import type { BackgroundParams } from '../types'
import { createCanvas, get2d } from './filters'

let state: { assetId: string; canvas: HTMLCanvasElement; painted: boolean } | null = null

export function healMask(assetId: string | null): HTMLCanvasElement | null {
  return state && state.assetId === assetId ? state.canvas : null
}

export function hasHealPaint(assetId: string | null): boolean {
  return !!state && state.assetId === assetId && state.painted
}

export function clearHeal(): void {
  state = null
}

/** Document point -> background image pixel. */
export function docToBackground(bg: BackgroundParams, img: HTMLCanvasElement, x: number, y: number): [number, number] {
  const sx = bg.flipX ? -bg.scale : bg.scale
  return [(x - bg.x) / sx + img.width / 2, (y - bg.y) / bg.scale + img.height / 2]
}

export function paintHeal(
  bg: BackgroundParams,
  img: HTMLCanvasElement,
  from: { x: number; y: number } | null,
  to: { x: number; y: number },
  radiusDoc: number,
  erase: boolean,
): void {
  if (!bg.assetId) return
  if (!state || state.assetId !== bg.assetId) {
    state = { assetId: bg.assetId, canvas: createCanvas(img.width, img.height), painted: false }
  }
  const ctx = get2d(state.canvas)
  const r = Math.max(1, radiusDoc / bg.scale)
  const [x1, y1] = docToBackground(bg, img, to.x, to.y)
  const [x0, y0] = from ? docToBackground(bg, img, from.x, from.y) : [x1, y1]
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / Math.max(1, r * 0.3)))
  ctx.save()
  ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over'
  ctx.fillStyle = 'rgba(255,64,64,1)'
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    ctx.beginPath()
    ctx.arc(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, r, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
  if (!erase) state.painted = true
}

/** Mark (or, with `erase`, unmark) everything inside an outline drawn in document pixels. */
export function fillHeal(bg: BackgroundParams, img: HTMLCanvasElement, pts: { x: number; y: number }[], erase: boolean): void {
  if (!bg.assetId || pts.length < 3) return
  if (!state || state.assetId !== bg.assetId) {
    state = { assetId: bg.assetId, canvas: createCanvas(img.width, img.height), painted: false }
  }
  const ctx = get2d(state.canvas)
  ctx.save()
  ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over'
  ctx.fillStyle = 'rgba(255,64,64,1)'
  ctx.beginPath()
  pts.forEach((p, i) => {
    const [x, y] = docToBackground(bg, img, p.x, p.y)
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  })
  ctx.closePath()
  ctx.fill()
  ctx.restore()
  if (!erase) state.painted = true
}

/** Bounding box of the painted area in image pixels. */
export function healBounds(): { x: number; y: number; w: number; h: number } | null {
  if (!state) return null
  const c = state.canvas
  const f = Math.min(1, 512 / Math.max(c.width, c.height))
  const w = Math.max(1, Math.round(c.width * f))
  const h = Math.max(1, Math.round(c.height * f))
  const small = createCanvas(w, h)
  const sctx = get2d(small)
  sctx.drawImage(c, 0, 0, w, h)
  const d = sctx.getImageData(0, 0, w, h).data
  let x0 = w, y0 = h, x1 = -1, y1 = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
    }
  }
  if (x1 < 0) return null
  return { x: Math.floor(x0 / f), y: Math.floor(y0 / f), w: Math.ceil((x1 - x0 + 2) / f), h: Math.ceil((y1 - y0 + 2) / f) }
}
