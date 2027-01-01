import type { SubjectParams } from '../types'
import { getMask, maskRev } from './assets'
import { createCanvas, get2d } from './filters'

/**
 * Matrix mapping subject *source* pixels (0..srcW, 0..srcH) to output pixels.
 * `scale` is the render scale (1 = document resolution).
 */
export function subjectSourceMatrix(s: SubjectParams, srcW: number, srcH: number, scale = 1): DOMMatrix {
  return new DOMMatrix()
    .scale(scale, scale)
    .translate(s.x, s.y)
    .rotate(s.rotation)
    .scale(s.flipX ? -s.scale : s.scale, s.scale)
    .translate(-srcW / 2, -srcH / 2)
}

/** Matrix for drawing an already-resized subject canvas (sw x sh) at render scale. */
export function subjectLayerMatrix(s: SubjectParams, sw: number, sh: number, scale: number): DOMMatrix {
  return new DOMMatrix()
    .scale(scale, scale)
    .translate(s.x, s.y)
    .rotate(s.rotation)
    .scale(s.flipX ? -1 / scale : 1 / scale, 1 / scale)
    .translate(-sw / 2, -sh / 2)
}

export function apply(m: DOMMatrix, x: number, y: number): [number, number] {
  return [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]
}

export interface MaskBounds {
  /** bounding box of the visible subject, in source pixels */
  x0: number
  y0: number
  x1: number
  y1: number
  /** horizontal centre of the lowest part of the subject (where it touches the ground) */
  footX: number
  empty: boolean
}

const boundsCache = new Map<string, MaskBounds>()

export function maskBounds(maskId: number): MaskBounds | null {
  const mask = getMask(maskId)
  if (!mask) return null
  const key = `${maskId}:${maskRev(maskId)}`
  const hit = boundsCache.get(key)
  if (hit) return hit

  const f = Math.min(1, 384 / Math.max(mask.width, mask.height))
  const w = Math.max(1, Math.round(mask.width * f))
  const h = Math.max(1, Math.round(mask.height * f))
  const c = createCanvas(w, h)
  const ctx = get2d(c)
  ctx.drawImage(mask, 0, 0, w, h)
  const d = ctx.getImageData(0, 0, w, h).data
  let x0 = w, y0 = h, x1 = -1, y1 = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] > 40) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
    }
  }
  let result: MaskBounds
  if (x1 < 0) {
    result = { x0: 0, y0: 0, x1: mask.width, y1: mask.height, footX: mask.width / 2, empty: true }
  } else {
    // centre of mass of the bottom 6% of the subject = feet / base
    const band = Math.max(1, Math.round((y1 - y0 + 1) * 0.06))
    let sx = 0
    let sw = 0
    for (let y = y1 - band + 1; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const a = d[(y * w + x) * 4 + 3]
        if (a > 40) {
          sx += x * a
          sw += a
        }
      }
    }
    const footX = sw > 0 ? sx / sw : (x0 + x1) / 2
    result = {
      x0: x0 / f,
      y0: y0 / f,
      x1: (x1 + 1) / f,
      y1: (y1 + 1) / f,
      footX: (footX + 0.5) / f,
      empty: false,
    }
  }
  if (boundsCache.size > 64) boundsCache.clear()
  boundsCache.set(key, result)
  return result
}

/** Corners of the visible subject in document pixels (clockwise from top-left). */
export function subjectCorners(s: SubjectParams, srcW: number, srcH: number): [number, number][] {
  const b = maskBounds(s.maskId) ?? { x0: 0, y0: 0, x1: srcW, y1: srcH }
  const m = subjectSourceMatrix(s, srcW, srcH)
  return [apply(m, b.x0, b.y0), apply(m, b.x1, b.y0), apply(m, b.x1, b.y1), apply(m, b.x0, b.y1)]
}

export function pointInPolygon(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]
    const [xj, yj] = poly[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}
