import { createCanvas, get2d } from './filters'

export const MAX_SUBJECT_SIDE = 2560
export const MAX_BACKGROUND_SIDE = 4096
/** Longest side of the finished picture when it is enlarged to keep the person's own detail. */
export const MAX_DOC_SIDE = 4096

/** Decode any browser-supported image (EXIF orientation applied) into a canvas. */
export async function blobToCanvas(blob: Blob, maxSide: number): Promise<HTMLCanvasElement> {
  let bmp: ImageBitmap
  try {
    bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' })
  } catch {
    throw new Error('This file is not an image the browser can open (try JPG, PNG or WebP).')
  }
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height))
  const w = Math.max(1, Math.round(bmp.width * k))
  const h = Math.max(1, Math.round(bmp.height * k))
  const c = createCanvas(w, h)
  const ctx = get2d(c)
  ctx.imageSmoothingQuality = 'high'
  if (k < 0.5) {
    // two-step down-scale keeps fine detail crisp
    const mid = createCanvas(Math.round(bmp.width * k * 2), Math.round(bmp.height * k * 2))
    const mctx = get2d(mid)
    mctx.imageSmoothingQuality = 'high'
    mctx.drawImage(bmp, 0, 0, mid.width, mid.height)
    ctx.drawImage(mid, 0, 0, w, h)
  } else {
    ctx.drawImage(bmp, 0, 0, w, h)
  }
  bmp.close()
  return c
}

export function hasTransparency(c: HTMLCanvasElement): boolean {
  const f = Math.min(1, 256 / Math.max(c.width, c.height))
  const t = createCanvas(c.width * f, c.height * f)
  const ctx = get2d(t)
  ctx.drawImage(c, 0, 0, t.width, t.height)
  const d = ctx.getImageData(0, 0, t.width, t.height).data
  let transparent = 0
  for (let p = 3; p < d.length; p += 4) if (d[p] < 250) transparent++
  return transparent > (d.length / 4) * 0.01
}

/** Mask canvas (white, alpha = mask) built from the alpha channel of an image. */
export function maskFromAlpha(src: HTMLCanvasElement): HTMLCanvasElement {
  const m = createCanvas(src.width, src.height)
  const ctx = get2d(m)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, m.width, m.height)
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(src, 0, 0)
  return m
}

/** Opaque image without its alpha (transparent pixels become their stored colour). */
export function opaqueCopy(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = createCanvas(src.width, src.height)
  const ctx = get2d(c)
  const id = get2d(src).getImageData(0, 0, src.width, src.height)
  for (let p = 3; p < id.data.length; p += 4) id.data[p] = 255
  ctx.putImageData(id, 0, 0)
  return c
}

export function fullMask(w: number, h: number): HTMLCanvasElement {
  const m = createCanvas(w, h)
  const ctx = get2d(m)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, w, h)
  return m
}

/** Convert a grayscale mask PNG (from the AI service) to a mask canvas of size w x h. */
export async function maskFromGrayscale(blob: Blob, w: number, h: number): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(blob)
  const c = createCanvas(w, h)
  const ctx = get2d(c)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bmp, 0, 0, w, h)
  bmp.close()
  const id = ctx.getImageData(0, 0, w, h)
  const d = id.data
  for (let p = 0; p < d.length; p += 4) {
    d[p + 3] = d[p]
    d[p] = d[p + 1] = d[p + 2] = 255
  }
  ctx.putImageData(id, 0, 0)
  return c
}

export function invertMask(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = createCanvas(src.width, src.height)
  const ctx = get2d(c)
  const id = get2d(src).getImageData(0, 0, src.width, src.height)
  const d = id.data
  for (let p = 0; p < d.length; p += 4) {
    d[p] = d[p + 1] = d[p + 2] = 255
    d[p + 3] = 255 - d[p + 3]
  }
  ctx.putImageData(id, 0, 0)
  return c
}

export function canvasToBlob(c: HTMLCanvasElement, type = 'image/png', quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode image'))), type, quality),
  )
}

/** Down-scaled copy (used for uploads and thumbnails). */
export function scaledCopy(src: HTMLCanvasElement, maxSide: number): HTMLCanvasElement {
  const k = Math.min(1, maxSide / Math.max(src.width, src.height))
  if (k === 1) return src
  const c = createCanvas(src.width * k, src.height * k)
  const ctx = get2d(c)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, 0, 0, c.width, c.height)
  return c
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
