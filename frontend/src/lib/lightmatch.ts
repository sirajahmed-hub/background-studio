/**
 * Light matching: make the subject look lit by the same light as the background.
 *
 * Comparing the average colour of the cut-out with the average of the scene does not
 * work: the cut-out's average is mostly its CLOTHES (a dark jacket made the face blow
 * out, a white shirt made it go dark). Instead we compare the two PHOTOS the way a
 * photographer would - how they were exposed and what colour the light was - using the
 * subject's whole original photo, and apply the difference as a camera adjustment in
 * linear light (exposure gain, white balance, gentle contrast). Skin keeps its colour.
 */

import type { MatchParams } from '../types'
import { type ColorFn, type RGB, clamp, linearToSrgb, srgbToLinear } from './color'

export interface LightStats {
  /** log-average luminance ("key") of the lit scene, linear 0..1 */
  key: number
  /** 10th / 90th luminance percentiles (linear) */
  p10: number
  p90: number
  /** colour of the light (shades-of-grey estimate), normalised to luminance 1 */
  illum: RGB
  count: number
}

const LIN = new Float32Array(256)
for (let i = 0; i < 256; i++) LIN[i] = srgbToLinear(i / 255)

const lumaLin = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b

/**
 * Statistics of the light in an image region. Sky (bright, low-saturation or blue
 * pixels in the upper part) and clipped pixels are ignored: they say nothing about the
 * light falling on people and objects.
 */
export function lightStats(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  opts: { rect?: { x: number; y: number; w: number; h: number }; skyBelowRow?: number; minAlpha?: number } = {},
): LightStats | null {
  const rx = Math.max(0, Math.floor(opts.rect?.x ?? 0))
  const ry = Math.max(0, Math.floor(opts.rect?.y ?? 0))
  const rw = Math.min(width - rx, Math.ceil(opts.rect?.w ?? width))
  const rh = Math.min(height - ry, Math.ceil(opts.rect?.h ?? height))
  if (rw <= 0 || rh <= 0) return null
  const skyRow = opts.skyBelowRow ?? height * 0.6
  const minAlpha = opts.minAlpha ?? 1
  const stride = Math.max(1, Math.floor(Math.sqrt((rw * rh) / 60000)))
  const P = 4 // shades-of-grey norm: robust to large single-colour areas
  let logSum = 0, n = 0, sr = 0, sg = 0, sb = 0
  // near-neutral surfaces (stone, roads, walls, white clothes) show the light's colour
  // best; large coloured areas (grass, trees, painted walls) would tint the estimate
  let nr = 0, ng = 0, nb = 0, nn = 0
  const hist = new Uint32Array(512)
  for (let y = ry; y < ry + rh; y += stride) {
    for (let x = rx; x < rx + rw; x += stride) {
      const p = (y * width + x) * 4
      if (data[p + 3] < minAlpha) continue
      const R = data[p], G = data[p + 1], B = data[p + 2]
      const mx = Math.max(R, G, B)
      if (mx >= 250) continue // clipped highlight
      if (y < skyRow) {
        const mn = Math.min(R, G, B)
        const l = 0.299 * R + 0.587 * G + 0.114 * B
        const sat = mx > 0 ? (mx - mn) / mx : 0
        if ((l > 150 && sat < 0.25) || (B > R + 12 && B > 110 && l > 90)) continue // sky
      }
      const r = LIN[R], g = LIN[G], b = LIN[B]
      const Y = lumaLin(r, g, b)
      logSum += Math.log(Y + 1e-4)
      hist[Math.min(511, Math.floor(Math.sqrt(Y) * 511))]++
      sr += r ** P
      sg += g ** P
      sb += b ** P
      n++
      const mn2 = Math.min(R, G, B)
      if ((mx - mn2) / Math.max(1, mx) < 0.22 && mx > 70) {
        nr += r
        ng += g
        nb += b
        nn++
      }
    }
  }
  if (n < 64) return null
  const pct = (q: number) => {
    let acc = 0
    for (let i = 0; i < 512; i++) {
      acc += hist[i]
      if (acc >= n * q) return (i / 511) ** 2
    }
    return 1
  }
  let ir = (sr / n) ** (1 / P), ig = (sg / n) ** (1 / P), ib = (sb / n) ** (1 / P)
  {
    // shades-of-grey estimate, trusted only half (it is biased by dominant colours)
    const y = Math.max(1e-6, lumaLin(ir, ig, ib))
    ir = 0.5 * (ir / y) + 0.5
    ig = 0.5 * (ig / y) + 0.5
    ib = 0.5 * (ib / y) + 0.5
  }
  if (nn > n * 0.03) {
    // enough neutral surfaces: use them (more of them = more trust)
    const y = Math.max(1e-6, lumaLin(nr, ng, nb))
    const t = Math.min(1, nn / (n * 0.15))
    ir = ir * (1 - t) + (nr / y) * t
    ig = ig * (1 - t) + (ng / y) * t
    ib = ib * (1 - t) + (nb / y) * t
  }
  const iy = Math.max(1e-6, lumaLin(ir, ig, ib))
  return {
    key: Math.exp(logSum / n),
    p10: Math.max(1e-4, pct(0.1)),
    p90: Math.max(1e-4, pct(0.9)),
    illum: [ir / iy, ig / iy, ib / iy],
    count: n,
  }
}

export function lightKey(s: LightStats | null): string {
  return s ? [s.key, s.p10, s.p90, ...s.illum].map((v) => v.toFixed(4)).join(',') : 'none'
}

/** Soft shoulder so brightened highlights roll off instead of clipping. */
function shoulder(v: number): number {
  if (v <= 0.85) return v
  return 0.85 + 0.15 * (1 - Math.exp(-(v - 0.85) / 0.15))
}

/**
 * src = statistics of the subject's ORIGINAL photo, dst = the background (around the
 * subject or the whole scene). Strengths come from the Match sliders.
 */
export function makeLightMatchFn(src: LightStats, dst: LightStats, m: MatchParams): ColorFn {
  const k = m.amount / 100
  const kExposure = (m.luminance / 100) * k
  const kColour = (m.color / 100) * k
  const kContrast = (m.contrast / 100) * k

  // 1. Exposure: difference between how bright the two photos are overall.
  //    Darkening is limited unless the scene is really dark (dusk / night).
  const darkScene = dst.key < 0.035
  const gain = clamp((dst.key / src.key) ** (0.75 * kExposure), darkScene ? 0.35 : 0.7, 1.6)

  // 2. Light colour (white balance, von Kries): ratio of the two light colours,
  //    keeping brightness unchanged.
  const wb: RGB = [0, 1, 2].map((c) => clamp((dst.illum[c] / src.illum[c]) ** kColour, 0.75, 1.33)) as RGB
  const wbY = lumaLin(wb[0], wb[1], wb[2])
  wb[0] /= wbY
  wb[1] /= wbY
  wb[2] /= wbY

  // 3. Contrast: how spread out the lighting is (harsh sun vs. overcast), gently.
  const spreadSrc = Math.log(src.p90 / src.p10)
  const spreadDst = Math.log(dst.p90 / dst.p10)
  const cPow = clamp((spreadDst / Math.max(0.1, spreadSrc)) ** (0.5 * kContrast), 0.85, 1.18)
  const pivot = clamp(src.key * gain, 0.02, 0.5)

  return (c: RGB) => {
    let r = srgbToLinear(c[0]) * wb[0] * gain
    let g = srgbToLinear(c[1]) * wb[1] * gain
    let b = srgbToLinear(c[2]) * wb[2] * gain
    if (cPow !== 1) {
      const Y = lumaLin(r, g, b)
      if (Y > 1e-5) {
        const f = (pivot * (Y / pivot) ** cPow) / Y
        r *= f
        g *= f
        b *= f
      }
    }
    c[0] = linearToSrgb(shoulder(r))
    c[1] = linearToSrgb(shoulder(g))
    c[2] = linearToSrgb(shoulder(b))
  }
}
