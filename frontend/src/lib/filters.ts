/** Blur, grain and vignette filters plus small canvas helpers. */

export function createCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w))
  c.height = Math.max(1, Math.round(h))
  return c
}

/** 2D context tuned for frequent pixel reads (keeps the canvas on the CPU). */
export function get2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = c.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas 2D is not available in this browser')
  return ctx
}

export function copyCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = createCanvas(src.width, src.height)
  get2d(c).drawImage(src, 0, 0)
  return c
}

// ---------------------------------------------------------------------------------
// Gaussian blur (3 box passes), edge pixels are replicated.
// ---------------------------------------------------------------------------------

function boxRadii(sigma: number, n = 3): number[] {
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1)
  let wl = Math.floor(wIdeal)
  if (wl % 2 === 0) wl--
  const wu = wl + 2
  const mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4)
  const m = Math.round(mIdeal)
  const out: number[] = []
  for (let i = 0; i < n; i++) out.push(((i < m ? wl : wu) - 1) / 2)
  return out
}

function boxH(src: Float32Array, dst: Float32Array, w: number, h: number, r: number) {
  const norm = 1 / (2 * r + 1)
  const last = w - 1
  for (let y = 0; y < h; y++) {
    const row = y * w
    let acc = 0
    for (let k = -r; k <= r; k++) acc += src[row + (k < 0 ? 0 : k > last ? last : k)]
    for (let x = 0; x < w; x++) {
      dst[row + x] = acc * norm
      const add = x + r + 1
      const sub = x - r
      acc += src[row + (add > last ? last : add)] - src[row + (sub < 0 ? 0 : sub)]
    }
  }
}

/** Vertical pass, processed row by row (cache friendly) with one running sum per column. */
function boxV(src: Float32Array, dst: Float32Array, w: number, h: number, r: number) {
  const norm = 1 / (2 * r + 1)
  const last = h - 1
  const acc = new Float64Array(w)
  for (let k = -r; k <= r; k++) {
    const row = (k < 0 ? 0 : k > last ? last : k) * w
    for (let x = 0; x < w; x++) acc[x] += src[row + x]
  }
  for (let y = 0; y < h; y++) {
    const out = y * w
    const add = y + r + 1
    const sub = y - r
    const addRow = (add > last ? last : add) * w
    const subRow = (sub < 0 ? 0 : sub) * w
    for (let x = 0; x < w; x++) {
      dst[out + x] = acc[x] * norm
      acc[x] += src[addRow + x] - src[subRow + x]
    }
  }
}

/** Gaussian blur of a single float channel, in place. */
export function gaussBlur(ch: Float32Array, w: number, h: number, sigma: number, tmp?: Float32Array): Float32Array {
  if (sigma < 0.25 || w < 2 || h < 2) return ch
  const t = tmp && tmp.length >= ch.length ? tmp : new Float32Array(ch.length)
  for (const r of boxRadii(sigma)) {
    const ri = Math.max(0, Math.round(r))
    if (ri === 0) continue
    boxH(ch, t, w, h, ri)
    boxV(t, ch, w, h, ri)
  }
  return ch
}

/** Gaussian blur of RGBA ImageData using premultiplied alpha (no dark halos). */
export function blurImageData(img: ImageData, sigma: number): void {
  if (sigma < 0.25) return
  const { width: w, height: h, data } = img
  const n = w * h
  const r = new Float32Array(n), g = new Float32Array(n), b = new Float32Array(n), a = new Float32Array(n)
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const al = data[p + 3]
    const f = al / 255
    r[i] = data[p] * f
    g[i] = data[p + 1] * f
    b[i] = data[p + 2] * f
    a[i] = al
  }
  const tmp = new Float32Array(n)
  gaussBlur(r, w, h, sigma, tmp)
  gaussBlur(g, w, h, sigma, tmp)
  gaussBlur(b, w, h, sigma, tmp)
  gaussBlur(a, w, h, sigma, tmp)
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const al = a[i]
    if (al < 0.5) {
      data[p + 3] = 0
      continue
    }
    const k = 255 / al
    data[p] = r[i] * k
    data[p + 1] = g[i] * k
    data[p + 2] = b[i] * k
    data[p + 3] = al
  }
}

/**
 * Blur a whole canvas. Large radii are computed on a down-scaled copy, which is
 * visually identical for a blur and many times faster.
 */
export function blurCanvas(src: HTMLCanvasElement, sigma: number): HTMLCanvasElement {
  if (sigma < 0.25) return src
  let f = 1
  while (sigma / f > 4 && f < 16 && Math.min(src.width, src.height) / (f * 2) > 8) f *= 2
  const sw = Math.max(1, Math.round(src.width / f))
  const sh = Math.max(1, Math.round(src.height / f))
  const small = createCanvas(sw, sh)
  const sctx = get2d(small)
  sctx.imageSmoothingQuality = 'high'
  sctx.drawImage(src, 0, 0, sw, sh)
  const img = sctx.getImageData(0, 0, sw, sh)
  blurImageData(img, sigma / f)
  sctx.putImageData(img, 0, 0)
  if (f === 1) return small
  const out = createCanvas(src.width, src.height)
  const octx = get2d(out)
  octx.imageSmoothingQuality = 'high'
  octx.drawImage(small, 0, 0, src.width, src.height)
  return out
}

// ---------------------------------------------------------------------------------
// Grain and vignette
// ---------------------------------------------------------------------------------

function hash(n: number): number {
  n = (n ^ 61) ^ (n >>> 16)
  n = (n + (n << 3)) | 0
  n = n ^ (n >>> 4)
  n = Math.imul(n, 0x27d4eb2d)
  n = n ^ (n >>> 15)
  return (n >>> 0) / 4294967296
}

/**
 * Add deterministic monochrome film/sensor grain (stable between renders).
 * `amount` 0..100. Strongest in mid-tones, like real sensor noise.
 */
export function addGrain(data: Uint8ClampedArray, w: number, h: number, amount: number, seed = 1): void {
  if (amount <= 0) return
  const amp = (amount / 100) * 34
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4
      const al = data[p + 3]
      if (al === 0) continue
      const i = (y * 7919 + x) * 2 + seed * 104729
      const noise = (hash(i) + hash(i + 1) - 1) * amp * 1.7
      const Y = (data[p] * 0.2126 + data[p + 1] * 0.7152 + data[p + 2] * 0.0722) / 255
      const k = noise * (0.35 + 2.6 * Y * (1 - Y))
      data[p] += k
      data[p + 1] += k
      data[p + 2] += k
    }
  }
}

export function addVignette(data: Uint8ClampedArray, w: number, h: number, amount: number): void {
  if (amount <= 0) return
  const strength = (amount / 100) * 0.75
  const cx = w / 2
  const cy = h / 2
  const maxD = Math.sqrt(cx * cx + cy * cy)
  for (let y = 0; y < h; y++) {
    const dy = (y - cy) / maxD
    for (let x = 0; x < w; x++) {
      const dx = (x - cx) / maxD
      const d = Math.sqrt(dx * dx + dy * dy)
      const t = d <= 0.4 ? 0 : Math.min(1, (d - 0.4) / 0.6)
      const f = 1 - strength * t * t * (3 - 2 * t)
      const p = (y * w + x) * 4
      data[p] *= f
      data[p + 1] *= f
      data[p + 2] *= f
    }
  }
}
