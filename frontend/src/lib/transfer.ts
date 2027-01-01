/**
 * Get an image out of a drag-and-drop or clipboard payload, so pictures can be
 * dragged (or copied) straight from Google Images or any web page, without saving
 * them to disk first.
 */

import { fetchRemoteImage } from './api'

/** Google Images links wrap the real picture: /imgres?imgurl=<real image>&... */
function unwrapSearchLink(url: string): string {
  try {
    const u = new URL(url)
    const inner = u.searchParams.get('imgurl') ?? u.searchParams.get('mediaurl') ?? u.searchParams.get('img_url')
    if (inner && /^https?:\/\//i.test(inner)) return inner
  } catch {
    // not a URL
  }
  return url
}

export function imageUrlFromTransfer(dt: DataTransfer): string | null {
  const list = dt.getData('text/uri-list') || dt.getData('text/plain')
  const line = list
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'))
  const link = line && /^(https?:|data:image\/)/i.test(line) ? line : null

  // 1. A search-result link that names the full-size picture (Google/Bing "imgurl=").
  if (link && unwrapSearchLink(link) !== link) return unwrapSearchLink(link)

  // 2. An <img> in the dragged HTML is the picture itself (a link around it is not).
  const html = dt.getData('text/html')
  if (html) {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const anchor = doc.querySelector('a[href]')?.getAttribute('href')
    if (anchor && unwrapSearchLink(anchor) !== anchor) return unwrapSearchLink(anchor)
    const src = doc.querySelector('img')?.getAttribute('src')
    if (src && /^(https?:|data:image\/)/i.test(src)) return unwrapSearchLink(src)
  }

  // 3. A plain link to a picture.
  return link ? unwrapSearchLink(link) : null
}

export function hasImagePayload(dt: DataTransfer): boolean {
  return dt.files.length > 0 || !!imageUrlFromTransfer(dt)
}

/** File, data: URL or web link -> Blob. Throws a friendly error when it is not an image. */
export async function imageFromTransfer(dt: DataTransfer): Promise<Blob | null> {
  const file = [...dt.files].find((f) => f.type.startsWith('image/')) ?? dt.files[0]
  if (file) return file
  const url = imageUrlFromTransfer(dt)
  if (!url) return null
  try {
    return await fetchRemoteImage(url)
  } catch (e) {
    throw new Error(
      `Could not download that picture (${(e as Error).message}). ` +
        'Tip: right-click the picture, choose "Copy image", then press Ctrl+V here.',
    )
  }
}

/** A pasted line of text that looks like a picture link. */
export function looksLikeImageUrl(text: string): boolean {
  const t = text.trim()
  return /^https?:\/\/\S+$/i.test(t) || /^data:image\//i.test(t)
}
