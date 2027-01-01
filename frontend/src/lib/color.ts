/**
 * Colour science helpers: sRGB <-> CIE Lab, Lab statistics and 3D lookup tables.
 *
 * Every per-pixel colour operation (harmonisation + manual adjustments) is "baked"
 * into one 3D LUT, then applied to the image with trilinear interpolation. That keeps
 * the expensive maths (Lab conversions, curves) independent of the image size.
 */

export type RGB = [number, number, number]
/** Mutates `c` (r, g, b in 0..1, sRGB encoded). */
export type ColorFn = (c: RGB) => void

const SRGB_TO_LINEAR = new Float32Array(256)
for (let i = 0; i < 256; i++) {
  const c = i / 255
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

export function linearToSrgb(c: number): number {
  if (c <= 0) return 0
  if (c >= 1) return 1
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
}

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)

const XN = 0.95047
const ZN = 1.08883
const EPS = 216 / 24389
const KAPPA = 24389 / 27

function fLab(t: number): number {
  return t > EPS ? Math.cbrt(t) : (KAPPA * t + 16) / 116
}

function fLabInv(t: number): number {
  const t3 = t * t * t
  return t3 > EPS ? t3 : (116 * t - 16) / KAPPA
}

/** Linear RGB (0..1) -> Lab. */
export function linearToLab(r: number, g: number, b: number, out: RGB): RGB {
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / XN
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / ZN
  const fx = fLab(x)
  const fy = fLab(y)
  const fz = fLab(z)
  out[0] = 116 * fy - 16
  out[1] = 500 * (fx - fy)
  out[2] = 200 * (fy - fz)
  return out
}

/** Lab -> linear RGB (may be out of 0..1). */
export function labToLinear(L: number, a: number, bb: number, out: RGB): RGB {
  const fy = (L + 16) / 116
  const fx = fy + a / 500
  const fz = fy - bb / 200
  const x = fLabInv(fx) * XN
  const y = L > KAPPA * EPS ? fy * fy * fy : L / KAPPA
  const z = fLabInv(fz) * ZN
  out[0] = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z
  out[1] = -0.969266 * x + 1.8760108 * y + 0.041556 * z
  out[2] = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z
  return out
}

export interface LabStats {
  mean: RGB
  std: RGB
  count: number
}

/**
 * Mean / standard deviation in Lab over a rectangle of RGBA pixel data.
 * Pixels with alpha below `minAlpha` (0..255) are ignored.
 */
export function labStats(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  rect?: { x: number; y: number; w: number; h: number },
  minAlpha = 1,
  maxSamples = 80000,
): LabStats | null {
  const rx = rect ? Math.max(0, Math.floor(rect.x)) : 0
  const ry = rect ? Math.max(0, Math.floor(rect.y)) : 0
  const rw = rect ? Math.min(width - rx, Math.ceil(rect.w)) : width
  const rh = rect ? Math.min(height - ry, Math.ceil(rect.h)) : height
  if (rw <= 0 || rh <= 0) return null
  const stride = Math.max(1, Math.floor(Math.sqrt((rw * rh) / maxSamples)))
  const lab: RGB = [0, 0, 0]
  let n = 0
  const sum = [0, 0, 0]
  const sq = [0, 0, 0]
  for (let y = ry; y < ry + rh; y += stride) {
    let p = (y * width + rx) * 4
    const step = stride * 4
    for (let x = 0; x < rw; x += stride, p += step) {
      if (data[p + 3] < minAlpha) continue
      linearToLab(SRGB_TO_LINEAR[data[p]], SRGB_TO_LINEAR[data[p + 1]], SRGB_TO_LINEAR[data[p + 2]], lab)
      for (let c = 0; c < 3; c++) {
        sum[c] += lab[c]
        sq[c] += lab[c] * lab[c]
      }
      n++
    }
  }
  if (n < 16) return null
  const mean: RGB = [sum[0] / n, sum[1] / n, sum[2] / n]
  const std: RGB = [0, 0, 0]
  for (let c = 0; c < 3; c++) std[c] = Math.sqrt(Math.max(0, sq[c] / n - mean[c] * mean[c]))
  return { mean, std, count: n }
}

export function statsKey(s: LabStats | null): string {
  if (!s) return 'none'
  return [...s.mean, ...s.std].map((v) => v.toFixed(2)).join(',')
}

// ---------------------------------------------------------------------------------
// 3D LUT
// ---------------------------------------------------------------------------------

export interface Lut3D {
  size: number
  /** r fastest, then g, then b; values in 0..255 */
  data: Float32Array
}

export function composeFns(fns: ColorFn[]): ColorFn {
  return (c) => {
    for (const f of fns) f(c)
  }
}

export function buildLut(fn: ColorFn, size = 33): Lut3D {
  const data = new Float32Array(size * size * size * 3)
  const c: RGB = [0, 0, 0]
  let i = 0
  const n = size - 1
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        c[0] = r / n
        c[1] = g / n
        c[2] = b / n
        fn(c)
        data[i++] = clamp01(c[0]) * 255
        data[i++] = clamp01(c[1]) * 255
        data[i++] = clamp01(c[2]) * 255
      }
    }
  }
  return { size, data }
}

/** Apply a LUT in place. Fully transparent pixels are skipped. */
export function applyLut(px: Uint8ClampedArray, lut: Lut3D): void {
  const { size, data } = lut
  const n = size - 1
  // Per-channel index / weight tables for the 256 possible input values.
  const i0r = new Int32Array(256), i1r = new Int32Array(256), fr = new Float32Array(256)
  const i0g = new Int32Array(256), i1g = new Int32Array(256)
  const i0b = new Int32Array(256), i1b = new Int32Array(256)
  for (let v = 0; v < 256; v++) {
    const f = (v / 255) * n
    const lo = Math.min(n - 1, Math.floor(f))
    fr[v] = f - lo
    i0r[v] = lo * 3
    i1r[v] = (lo + 1) * 3
    i0g[v] = lo * size * 3
    i1g[v] = (lo + 1) * size * 3
    i0b[v] = lo * size * size * 3
    i1b[v] = (lo + 1) * size * size * 3
  }
  const len = px.length
  for (let p = 0; p < len; p += 4) {
    if (px[p + 3] === 0) continue
    const R = px[p], G = px[p + 1], B = px[p + 2]
    const dr = fr[R], dg = fr[G], db = fr[B]
    const r0 = i0r[R], r1 = i1r[R]
    const g0 = i0g[G], g1 = i1g[G]
    const b0 = i0b[B], b1 = i1b[B]
    const c000 = r0 + g0 + b0, c100 = r1 + g0 + b0
    const c010 = r0 + g1 + b0, c110 = r1 + g1 + b0
    const c001 = r0 + g0 + b1, c101 = r1 + g0 + b1
    const c011 = r0 + g1 + b1, c111 = r1 + g1 + b1
    for (let k = 0; k < 3; k++) {
      const x00 = data[c000 + k] + (data[c100 + k] - data[c000 + k]) * dr
      const x10 = data[c010 + k] + (data[c110 + k] - data[c010 + k]) * dr
      const x01 = data[c001 + k] + (data[c101 + k] - data[c001 + k]) * dr
      const x11 = data[c011 + k] + (data[c111 + k] - data[c011 + k]) * dr
      const y0 = x00 + (x10 - x00) * dg
      const y1 = x01 + (x11 - x01) * dg
      px[p + k] = y0 + (y1 - y0) * db + 0.5
    }
  }
}

export function hexToRgb(hex: string): RGB {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0')
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)]
}

export function rgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex)
  return `rgba(${r},${g},${b},${clamp01(alpha)})`
}
