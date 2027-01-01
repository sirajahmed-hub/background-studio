/**
 * Pixel data lives outside the (serialisable) document so undo/redo stays cheap.
 * The document only references images by id and masks by snapshot number.
 *
 * Mask canvases are white with the mask stored in the alpha channel; once a brush
 * stroke ends its snapshot is never modified again, so undo can point back to it.
 */

const images = new Map<string, HTMLCanvasElement>()
const masks = new Map<number, HTMLCanvasElement>()
const maskRevs = new Map<number, number>()
let imageCounter = 0
let maskCounter = 0

export function addImage(canvas: HTMLCanvasElement): string {
  const id = `img${++imageCounter}`
  images.set(id, canvas)
  return id
}

export function getImage(id: string | null | undefined): HTMLCanvasElement | undefined {
  return id ? images.get(id) : undefined
}

export function addMask(canvas: HTMLCanvasElement): number {
  const id = ++maskCounter
  masks.set(id, canvas)
  maskRevs.set(id, 0)
  return id
}

export function getMask(id: number): HTMLCanvasElement | undefined {
  return masks.get(id)
}

/** Revision counter, bumped while a stroke paints into a mask. Used in cache keys. */
export function maskRev(id: number): number {
  return maskRevs.get(id) ?? 0
}

export function touchMask(id: number): void {
  maskRevs.set(id, (maskRevs.get(id) ?? 0) + 1)
}

export function cloneMask(id: number): number {
  const src = masks.get(id)
  if (!src) throw new Error('mask not found')
  const copy = document.createElement('canvas')
  copy.width = src.width
  copy.height = src.height
  copy.getContext('2d')!.drawImage(src, 0, 0)
  return addMask(copy)
}

/** Drop mask snapshots nobody references any more. */
export function pruneMasks(keep: Set<number>): void {
  for (const id of [...masks.keys()]) {
    if (!keep.has(id)) {
      masks.delete(id)
      maskRevs.delete(id)
    }
  }
}

export function maskCount(): number {
  return masks.size
}

export function maskIds(): number[] {
  return [...masks.keys()].sort((a, b) => a - b)
}

/** Drop images nobody references any more. */
export function pruneImages(keep: Set<string>): void {
  for (const id of [...images.keys()]) if (!keep.has(id)) images.delete(id)
}
