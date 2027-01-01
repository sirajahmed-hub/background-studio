/**
 * Perspective-correct placement.
 *
 * In a photo, the horizon line is at the camera's eye level. For anyone standing on
 * the same flat ground, the distance (in pixels) from their feet up to the horizon
 * corresponds to the camera height. So a subject's size in pixels follows from where
 * its feet are:
 *
 *     subjectHeightPx = (feetY - horizonY) * subjectHeight / cameraHeight
 *
 * The horizon is estimated automatically and can be dragged on the canvas.
 */

import type { Doc } from '../types'
import { getImage } from './assets'
import { createCanvas, get2d } from './filters'
import { apply, maskBounds, subjectSourceMatrix } from './geometry'

/** Estimate the horizon of a photo; returns a y position in the image's pixels. */
export function estimateHorizon(img: HTMLCanvasElement): number {
  const W = 192
  const k = W / img.width
  const H = Math.max(8, Math.round(img.height * k))
  const c = createCanvas(W, H)
  const ctx = get2d(c)
  ctx.drawImage(img, 0, 0, W, H)
  const d = ctx.getImageData(0, 0, W, H).data
  const Y = new Float32Array(W * H)
  for (let i = 0, p = 0; i < W * H; i++, p += 4) Y[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]
  const at = (x: number, y: number) => Y[Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))]

  // Sky: bright & grey, blue, or any smooth bright area (colourful sunset skies).
  const sky = new Uint8Array(W * H)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x
      const p = i * 4
      const r = d[p], g = d[p + 1], b = d[p + 2]
      const l = Y[i]
      const max = Math.max(r, g, b), min = Math.min(r, g, b)
      const sat = max > 0 ? (max - min) / max : 0
      const smooth = Math.abs(at(x + 1, y) - at(x - 1, y)) + Math.abs(at(x, y + 1) - at(x, y - 1)) < 12
      sky[i] = (l > 150 && sat < 0.25) || (b > r + 12 && b > 110 && l > 90) || (l > 110 && smooth) ? 1 : 0
    }
  }

  // 1. Skyline: per column, how far down the (smooth, sky-like) top region goes.
  const skyline: number[] = []
  for (let x = 1; x < W - 1; x++) {
    if (!sky[W + x]) continue
    let y = 1
    while (y < H - 1 && sky[y * W + x] && Math.abs(at(x + 1, y) - at(x - 1, y)) + Math.abs(at(x, y + 1) - at(x, y - 1)) < 28) y++
    skyline.push(y)
  }
  skyline.sort((a, b) => a - b)
  const skyRow = skyline.length > W * 0.35 ? skyline[Math.floor(skyline.length * 0.6)] : null

  // 2. Horizontal-edge strength per row.
  const rowEdge = new Float32Array(H)
  for (let y = 2; y < H - 2; y++) {
    let s = 0
    for (let x = 1; x < W - 1; x++) s += Math.max(0, Math.abs(at(x, y + 1) - at(x, y - 1)) - 0.5 * Math.abs(at(x + 1, y) - at(x - 1, y)))
    rowEdge[y] = s / W
  }
  // 3. Alignment: in how many columns an edge PEAKS at (about) this row. A sea line or
  //    the far edge of a field lines up across the picture; texture (rocks, trees) does not.
  const D = new Float32Array(W * H)
  for (let y = 1; y < H - 1; y++) for (let x = 0; x < W; x++) D[y * W + x] = Math.abs(at(x, y + 1) - at(x, y - 1))
  const peak = new Uint8Array(W * H)
  for (let y = 2; y < H - 2; y++) {
    for (let x = 0; x < W; x++) {
      const v = D[y * W + x]
      if (v > 10 && v >= D[(y - 1) * W + x] && v >= D[(y + 1) * W + x] && v >= D[(y - 2) * W + x] && v >= D[(y + 2) * W + x]) peak[y * W + x] = 1
    }
  }
  const coverage = new Float32Array(H)
  for (let y = 1; y < H - 1; y++) {
    let n = 0
    for (let x = 0; x < W; x++) if (peak[y * W + x] || peak[(y - 1) * W + x] || peak[(y + 1) * W + x]) n++
    coverage[y] = n / W
  }
  const score = new Float32Array(H)
  for (let y = 1; y < H - 1; y++) {
    const s = (v: number) => rowEdge[v] * coverage[v] * coverage[v]
    score[y] = 0.25 * s(y - 1) + 0.5 * s(y) + 0.25 * s(y + 1)
  }
  const sortedScore = [...score.slice(2, H - 2)].sort((a, b) => a - b)
  const medianScore = sortedScore[Math.floor(sortedScore.length / 2)] || 1e-6

  let horizon: number
  if (skyRow === null) {
    // Indoors: ceiling lines are above eye level, floor lines below. Only a strong,
    // aligned edge near the middle counts; otherwise eye level is about the middle.
    const lo = Math.floor(H * 0.38)
    const hi = Math.floor(H * 0.62)
    let by = lo
    for (let y = lo; y <= hi; y++) if (score[y] > score[by]) by = y
    horizon = score[by] > medianScore * 3 && coverage[by] > 0.6 ? by : H * 0.5
  } else {
    // Outdoors: among the strong, aligned edges below the sky, the horizon is the
    // HIGHEST one (kerbs and roads in the foreground are lower in the picture).
    const lo = Math.max(2, Math.floor(Math.max(H * 0.3, skyRow - H * 0.05)))
    const hi = Math.min(H - 3, Math.floor(H * 0.9))
    let top = 0
    for (let y = lo; y <= hi; y++) top = Math.max(top, score[y])
    let by = -1
    for (let y = lo; y <= hi; y++) {
      if (score[y] >= score[y - 1] && score[y] >= score[y + 1] && score[y] >= 0.55 * top && coverage[y] > 0.45) {
        by = y
        break
      }
    }
    horizon = by > 0 && score[by] > medianScore * 2.5 ? by : skyRow + H * 0.04
  }
  // Eye-level photos almost never have the horizon in the top 30% of the frame.
  horizon = Math.min(H * 0.9, Math.max(H * 0.3, horizon))
  return horizon / k
}

/** Horizon in document pixels (null when the background is not a photo). */
export function horizonY(d: Doc): number | null {
  const bg = d.background
  const img = getImage(bg.assetId)
  if (bg.kind !== 'image' || !img || bg.horizon == null) return null
  return bg.y + (bg.horizon - img.height / 2) * bg.scale
}

export function setHorizonY(d: Doc, y: number): void {
  const bg = d.background
  const img = getImage(bg.assetId)
  if (!img) return
  const v = (y - bg.y) / bg.scale + img.height / 2
  bg.horizon = Math.min(img.height, Math.max(0, v))
}

/** True when the cut-out stops at the photo's bottom edge (head & shoulders). */
export function isCutAtBottom(d: Doc): boolean {
  const src = getImage(d.subject.assetId)
  const b = maskBounds(d.subject.maskId)
  return !src || !b || b.y1 >= src.height * 0.985
}

/** The cut-out is only a face / head-and-shoulders / upper body (cut off well above the feet):
 *  worth offering to create the full body. A standing full-body person is 2.5-4x taller than wide. */
export function looksFaceOnly(d: Doc): boolean {
  const src = getImage(d.subject.assetId)
  const b = maskBounds(d.subject.maskId)
  if (!src || !b || b.empty) return false
  const w = b.x1 - b.x0
  const h = b.y1 - b.y0
  return b.y1 >= src.height * 0.985 && h < w * 1.9
}

/** Feet (bottom centre of the visible subject) in document pixels. */
export function feetPoint(d: Doc): [number, number] | null {
  const src = getImage(d.subject.assetId)
  const b = maskBounds(d.subject.maskId)
  if (!src || !b) return null
  return apply(subjectSourceMatrix(d.subject, src.width, src.height), b.footX, b.y1)
}

/** Scale and move the subject so its feet are at (fx, fy) with perspective-correct size. */
export function placeOnGround(d: Doc, fx: number, fy: number): boolean {
  const src = getImage(d.subject.assetId)
  const b = maskBounds(d.subject.maskId)
  const hy = horizonY(d)
  if (!src || !b || hy === null) return false
  const sc = d.scene
  const dist = Math.max(d.height * 0.004, fy - hy)
  const heightPx = (dist * sc.subjectHeight) / sc.cameraHeight
  const scale = Math.min(50, Math.max(0.005, heightPx / Math.max(1, b.y1 - b.y0)))
  const s = d.subject
  const flip = s.flipX ? -1 : 1
  s.rotation = 0
  s.scale = scale
  s.x = fx - (b.footX - src.width / 2) * scale * flip
  s.y = fy - (b.y1 - src.height / 2) * scale
  return true
}

/** Re-apply perspective after the subject moved: keep the feet, fix the size. */
export function applyPerspective(d: Doc): void {
  if (!d.scene.perspective || d.subject.rotation !== 0 || isCutAtBottom(d)) return
  const feet = feetPoint(d)
  if (feet) placeOnGround(d, feet[0], feet[1])
}

/**
 * Default spot for auto-align: centred, sized to fill about 60% of the frame when the
 * horizon allows it. When the horizon is very low (camera tilted up / held low), the
 * camera height is lowered so the subject stays a usable size.
 */
export function autoPlace(d: Doc): string | null {
  const hy = horizonY(d)
  if (hy === null || isCutAtBottom(d)) return null
  const H = d.height
  const sc = d.scene
  const target = H * 0.6
  let fy = hy + (target * sc.cameraHeight) / sc.subjectHeight
  fy = Math.min(H * 0.97, Math.max(hy + H * 0.05, fy))
  let note: string | null = null
  const resulting = ((fy - hy) * sc.subjectHeight) / sc.cameraHeight
  if (resulting < H * 0.3) {
    const cam = Math.min(1.5, Math.max(0.3, ((fy - hy) * sc.subjectHeight) / (H * 0.38)))
    if (cam < sc.cameraHeight - 0.05) {
      sc.cameraHeight = Math.round(cam * 20) / 20
      note = `The horizon is low in this photo, so a low camera (${sc.cameraHeight} m) was assumed.`
    }
  }
  placeOnGround(d, d.width / 2, fy)
  // Safety: the head must stay inside the picture (a wrong horizon must never make the
  // subject float off the top); shrink around the feet if needed.
  const src = getImage(d.subject.assetId)
  const b = maskBounds(d.subject.maskId)
  if (src && b) {
    const m = subjectSourceMatrix(d.subject, src.width, src.height)
    const headY = apply(m, (b.x0 + b.x1) / 2, b.y0)[1]
    if (headY < H * 0.04) {
      const feet = feetPoint(d)
      if (feet) {
        const k = (feet[1] - H * 0.06) / Math.max(1, feet[1] - headY)
        const s = d.subject
        const flip = s.flipX ? -1 : 1
        s.scale *= k
        s.x = feet[0] - (b.footX - src.width / 2) * s.scale * flip
        s.y = feet[1] - (b.y1 - src.height / 2) * s.scale
      }
    }
  }
  return note
}
