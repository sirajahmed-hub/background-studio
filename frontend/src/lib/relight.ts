/**
 * 2D re-lighting of a cut-out subject.
 *
 * A photo of a person lit from the front does not match a scene lit from the side or
 * from behind. Without a 3D model we approximate the body's shape from its silhouette:
 * a heavily blurred alpha mask behaves like a smooth "dome", whose slope gives a surface
 * direction at every pixel. From that:
 *   - directional shading: the side facing the light gets brighter, the far side darker
 *   - rim light: a thin bright edge on the side facing the light (sunset / back light)
 */

import type { RelightParams } from '../types'
import { clamp01, hexToRgb } from './color'
import { gaussBlur } from './filters'

/** `angle` is the direction towards the light in the subject's own (unrotated) space. */
export function applyRelight(img: ImageData, rl: RelightParams, angle: number): void {
  const { width: w, height: h, data } = img
  const n = w * h
  if (w < 4 || h < 4) return
  const alpha = new Float32Array(n)
  for (let i = 0; i < n; i++) alpha[i] = data[i * 4 + 3] / 255

  // The dome must curve across the whole body (not just near the outline), so it is
  // blurred by about a third of the subject's narrow side.
  const minSide = Math.min(w, h)
  const sigmaShape = Math.max(2, minSide * 0.33)
  const sigmaRim = Math.max(0.8, minSide * 0.02)
  const shape = gaussBlur(Float32Array.from(alpha), w, h, sigmaShape)
  const edge = gaussBlur(Float32Array.from(alpha), w, h, sigmaRim)

  const lx = Math.cos(angle)
  const ly = Math.sin(angle)
  const amount = rl.amount / 100
  const rim = rl.rim / 100
  const [cr, cg, cb] = hexToRgb(rl.color).map((v) => v / 255)
  const shapeScale = sigmaShape * 2.5 // slope of the blurred edge ~ 1 after scaling

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const a = alpha[i]
      if (a <= 0.01) continue
      const p = i * 4

      // outward surface direction (minus the gradient of the dome)
      const nx = -(shape[i + 1] - shape[i - 1]) * 0.5 * shapeScale
      const ny = -(shape[i + w] - shape[i - w]) * 0.5 * shapeScale
      const facing = Math.max(-1, Math.min(1, nx * lx + ny * ly))
      // the side away from the light is darkened much less than the lit side is brightened,
      // so faces never go muddy
      const shade = facing >= 0 ? 1 + amount * 0.5 * facing : 1 + amount * 0.2 * facing

      let r = (data[p] / 255) * shade
      let g = (data[p + 1] / 255) * shade
      let b = (data[p + 2] / 255) * shade

      if (rim > 0) {
        // thin band just inside the silhouette, on the side facing the light
        const ex = -(edge[i + 1] - edge[i - 1])
        const ey = -(edge[i + w] - edge[i - w])
        const len = Math.hypot(ex, ey)
        if (len > 1e-4) {
          const face = (ex * lx + ey * ly) / len
          const band = clamp01((a - edge[i]) * 4)
          const k = rim * band * Math.max(0, face) * 0.9
          if (k > 0.002) {
            // blend toward a "screen" of the light colour (brightens, keeps texture)
            r += (1 - (1 - r) * (1 - cr) - r) * k
            g += (1 - (1 - g) * (1 - cg) - g) * k
            b += (1 - (1 - b) * (1 - cb) - b) * k
          }
        }
      }
      data[p] = clamp01(r) * 255
      data[p + 1] = clamp01(g) * 255
      data[p + 2] = clamp01(b) * 255
    }
  }
}

/** Light direction converted from document space into the subject's own space. */
export function localLightAngle(angleDeg: number, rotationDeg: number, flipX: boolean): number {
  let a = ((angleDeg - rotationDeg) * Math.PI) / 180
  if (flipX) a = Math.PI - a
  return a
}
