import type { Adjust } from '../types'
import { type ColorFn, type RGB, clamp01, linearToSrgb, srgbToLinear } from './color'

export function isIdentityAdjust(a: Adjust): boolean {
  return Object.values(a).every((v) => v === 0)
}

const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b

function sigmoidContrast(v: number, gain: number): number {
  const s = (x: number) => 1 / (1 + Math.exp(-x))
  const lo = s(-gain / 2)
  const hi = s(gain / 2)
  return (s(gain * (v - 0.5)) - lo) / (hi - lo)
}

/** Manual tone & colour adjustments as a per-pixel colour function. */
export function makeAdjustFn(a: Adjust): ColorFn {
  const ev = Math.pow(2, (a.exposure / 100) * 2)
  const t = a.temperature / 100
  const tint = a.tint / 100
  const wbR = 1 + 0.28 * t
  const wbG = 1 - 0.22 * tint
  const wbB = 1 - 0.28 * t
  const blackPoint = -(a.blacks / 100) * 0.12
  const whitePoint = 1 - (a.whites / 100) * 0.12
  const gamma = Math.pow(2, -(a.brightness / 100) * 0.85)
  const contrast = a.contrast / 100
  const gain = contrast > 0 ? 0.01 + contrast * 7 : 0
  const sat = a.saturation / 100
  const vib = a.vibrance / 100
  const sh = a.shadows / 100
  const hl = a.highlights / 100

  const hue = (a.hue * Math.PI) / 180
  const cos = Math.cos(hue)
  const sin = Math.sin(hue)
  const m = [
    0.213 + cos * 0.787 - sin * 0.213, 0.715 - cos * 0.715 - sin * 0.715, 0.072 - cos * 0.072 + sin * 0.928,
    0.213 - cos * 0.213 + sin * 0.143, 0.715 + cos * 0.285 + sin * 0.14, 0.072 - cos * 0.072 - sin * 0.283,
    0.213 - cos * 0.213 - sin * 0.787, 0.715 - cos * 0.715 + sin * 0.715, 0.072 + cos * 0.928 + sin * 0.072,
  ]

  return (c: RGB) => {
    // 1. White balance and exposure in linear light.
    let r = srgbToLinear(c[0]) * ev * wbR
    let g = srgbToLinear(c[1]) * ev * wbG
    let b = srgbToLinear(c[2]) * ev * wbB
    if (t !== 0 || tint !== 0) {
      // keep luminance stable while shifting colour temperature
      const before = luma(srgbToLinear(c[0]), srgbToLinear(c[1]), srgbToLinear(c[2])) * ev
      const after = luma(r, g, b)
      if (after > 1e-6) {
        const k = before / after
        r *= k
        g *= k
        b *= k
      }
    }
    r = linearToSrgb(r)
    g = linearToSrgb(g)
    b = linearToSrgb(b)

    // 2. Levels (blacks / whites).
    if (blackPoint !== 0 || whitePoint !== 1) {
      const range = whitePoint - blackPoint
      r = (r - blackPoint) / range
      g = (g - blackPoint) / range
      b = (b - blackPoint) / range
    }

    // 3. Shadows / highlights recovery on luminance.
    if (sh !== 0 || hl !== 0) {
      const Y = clamp01(luma(r, g, b))
      const ws = Math.pow(clamp01(1 - Y / 0.6), 2)
      const wh = Math.pow(clamp01((Y - 0.4) / 0.6), 2)
      const d = sh * 0.3 * ws + hl * 0.3 * wh
      r += d
      g += d
      b += d
    }

    // 4. Brightness (mid-tone gamma) and contrast (S-curve).
    if (gamma !== 1) {
      r = Math.pow(clamp01(r), gamma)
      g = Math.pow(clamp01(g), gamma)
      b = Math.pow(clamp01(b), gamma)
    }
    if (contrast > 0) {
      // normalised sigmoid: gain→0 is the identity, larger gain = stronger S-curve
      r = sigmoidContrast(clamp01(r), gain)
      g = sigmoidContrast(clamp01(g), gain)
      b = sigmoidContrast(clamp01(b), gain)
    } else if (contrast < 0) {
      const k = 1 + contrast * 0.75
      r = 0.5 + (r - 0.5) * k
      g = 0.5 + (g - 0.5) * k
      b = 0.5 + (b - 0.5) * k
    }

    // 5. Saturation & vibrance.
    if (sat !== 0 || vib !== 0) {
      const Y = luma(r, g, b)
      const mx = Math.max(r, g, b)
      const mn = Math.min(r, g, b)
      const curSat = mx > 1e-6 ? (mx - mn) / mx : 0
      const k = (1 + sat) * (1 + vib * (1 - curSat) * (vib > 0 ? 1.2 : 0.8))
      r = Y + (r - Y) * k
      g = Y + (g - Y) * k
      b = Y + (b - Y) * k
    }

    // 6. Hue rotation.
    if (hue !== 0) {
      const nr = m[0] * r + m[1] * g + m[2] * b
      const ng = m[3] * r + m[4] * g + m[5] * b
      const nb = m[6] * r + m[7] * g + m[8] * b
      r = nr
      g = ng
      b = nb
    }

    c[0] = clamp01(r)
    c[1] = clamp01(g)
    c[2] = clamp01(b)
  }
}
