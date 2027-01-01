/** Calls to the Python backend (proxied by Vite in development: /api -> :8000). */

const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? ''

export interface ModelInfo {
  id: string
  label: string
  size_mb: number
}

export interface ProviderInfo {
  id: string
  label: string
  enabled: boolean
}

export interface Health {
  ok: boolean
  models: ModelInfo[]
  default_model: string
  providers: ProviderInfo[]
  default_provider: string
  inpaint?: { ready: boolean }
  ai?: { enabled: boolean; provider: string; person_model: string; scene_model: string }
  free_ai?: { available: boolean; hf_token: boolean; person_models: string[]; scene_models: string[] }
}

export interface SearchResult {
  id: string
  provider: string
  /** where the photo really comes from, e.g. Wikimedia, Flickr, Pexels */
  source: string
  thumb: string
  full: string
  width: number
  height: number
  author: string
  author_url: string
  source_url: string
  license: string
  title: string
  track_url: string | null
}

export interface SearchResponse {
  provider: string
  page: number
  has_more: boolean
  results: SearchResult[]
  /** errors from individual libraries when searching "all" */
  warnings?: string[]
  /** the words actually searched (long descriptions are reduced to keywords) */
  query_used?: string
}

async function errorText(res: Response): Promise<string> {
  try {
    const j = await res.json()
    if (typeof j.detail === 'string') return j.detail
    return JSON.stringify(j.detail ?? j)
  } catch {
    return `${res.status} ${res.statusText}`
  }
}

/** The desktop app answers 503 while its AI part is still loading (or could not load). */
export class AIStatusError extends Error {
  readonly starting: boolean
  constructor(message: string, starting: boolean) {
    super(message)
    this.starting = starting
  }
}

export async function getHealth(): Promise<Health> {
  const res = await fetch(`${BASE}/api/health`)
  if (res.status === 503) {
    const body = await res.clone().json().catch(() => null)
    if (body?.app === 'background-studio') throw new AIStatusError(body.detail || 'Starting the AI...', !!body.starting)
  }
  if (!res.ok) throw new Error(await errorText(res))
  return res.json()
}

export async function removeBackground(
  image: Blob,
  opts: { model: string; alphaMatting: boolean; postProcess: boolean },
  signal?: AbortSignal,
): Promise<{ mask: Blob; seconds: number }> {
  const form = new FormData()
  form.append('file', image, 'subject.jpg')
  form.append('model', opts.model)
  form.append('alpha_matting', String(opts.alphaMatting))
  form.append('post_process', String(opts.postProcess))
  let res: Response
  try {
    res = await fetch(`${BASE}/api/remove-background`, { method: 'POST', body: form, signal })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new Error('Cannot reach the backend. Is it running on port 8000?')
  }
  if (!res.ok) throw new Error(await errorText(res))
  return { mask: await res.blob(), seconds: Number(res.headers.get('X-Processing-Time') ?? 0) }
}

export async function searchBackgrounds(
  q: string,
  provider: string,
  page: number,
  orientation: string,
  license = 'any',
): Promise<SearchResponse> {
  const params = new URLSearchParams({ q, provider, page: String(page), orientation, license })
  const res = await fetch(`${BASE}/api/backgrounds/search?${params}`)
  if (!res.ok) throw new Error(await errorText(res))
  return res.json()
}

/** Download a remote image through the backend (for hosts that do not allow CORS). */
export async function fetchViaProxy(url: string): Promise<Blob> {
  let res: Response
  try {
    res = await fetch(`${BASE}/api/proxy-image?${new URLSearchParams({ url })}`)
  } catch {
    throw new Error('Cannot reach the backend to download this image. Is it running?')
  }
  if (!res.ok) throw new Error(await errorText(res))
  return res.blob()
}

/**
 * Download a remote image so the canvas may read its pixels.
 * Most photo hosts (Wikimedia, Flickr, Pexels, Unsplash) allow the browser to load
 * them directly; anything else goes through the backend proxy.
 */
export async function fetchRemoteImage(url: string): Promise<Blob> {
  if (url.startsWith('data:') || url.startsWith('blob:')) {
    const res = await fetch(url)
    return res.blob()
  }
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 45000)
    const res = await fetch(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctrl.signal })
    clearTimeout(timer)
    const type = res.headers.get('content-type') ?? ''
    if (res.ok && (type.startsWith('image/') || type === 'application/octet-stream' || type === '')) {
      const blob = await res.blob()
      if (blob.size > 0) return blob
    }
  } catch {
    // CORS refused or network error: fall back to the proxy below
  }
  return fetchViaProxy(url)
}

export function trackDownload(trackUrl: string): void {
  const form = new FormData()
  form.append('url', trackUrl)
  fetch(`${BASE}/api/backgrounds/track`, { method: 'POST', body: form }).catch(() => undefined)
}

async function postImage(path: string, form: FormData, what: string): Promise<{ blob: Blob; seconds: number; by: string }> {
  let res: Response
  try {
    res = await fetch(`${BASE}${path}`, { method: 'POST', body: form })
  } catch {
    throw new Error(`Cannot reach the backend for ${what}. Is it running?`)
  }
  if (!res.ok) throw new Error(await errorText(res))
  return {
    blob: await res.blob(),
    seconds: Number(res.headers.get('X-Processing-Time') ?? 0),
    by: res.headers.get('X-Generated-By') ?? '',
  }
}

/** Remove the painted parts (mask alpha) of an image crop. */
export function inpaintImage(image: Blob, mask: Blob) {
  const form = new FormData()
  form.append('image', image, 'image.png')
  form.append('mask', mask, 'mask.png')
  return postImage('/api/inpaint', form, 'object removal')
}

/** Face photo + description -> full-body photo of the same person (cloud AI). */
export function generatePerson(face: Blob, description: string, lighting: string, consent: boolean) {
  const form = new FormData()
  form.append('face', face, 'face.jpg')
  form.append('description', description)
  form.append('lighting', lighting)
  form.append('consent', String(consent))
  return postImage('/api/generate/person', form, 'AI generation')
}

/** Description of a place -> background photo (cloud AI). */
export function generateScene(description: string, aspect: string) {
  const form = new FormData()
  form.append('description', description)
  form.append('aspect', aspect)
  return postImage('/api/generate/scene', form, 'AI generation')
}
