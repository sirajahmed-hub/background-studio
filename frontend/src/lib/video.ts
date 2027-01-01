/**
 * Frames from a video, read entirely in the browser (the video is never uploaded).
 *
 * - openVideo: load a file into a <video> element, including recordings whose duration is
 *   unknown until the end (MediaRecorder / some phone WebM files).
 * - findScenes: sample the video, detect scene changes (colour histogram + pixel change) and
 *   pick the sharpest frame of each scene, splitting long scenes into a few moments.
 * - sharpestNear: the least blurred frame around a time (hands and faces often move).
 */

import { createCanvas, get2d } from './filters'

export interface VideoInfo {
  width: number
  height: number
  duration: number
}

export interface Scene {
  /** scene number (1-based) and moment within a long scene */
  index: number
  start: number
  end: number
  /** time of the chosen (sharpest) frame */
  time: number
  thumb: string
}

const once = (el: HTMLMediaElement, ok: string, timeoutMs: number) =>
  new Promise<boolean>((resolve) => {
    const done = (v: boolean) => {
      el.removeEventListener(ok, onOk)
      el.removeEventListener('error', onErr)
      clearTimeout(t)
      resolve(v)
    }
    const onOk = () => done(true)
    const onErr = () => done(false)
    const t = window.setTimeout(() => done(false), timeoutMs)
    el.addEventListener(ok, onOk)
    el.addEventListener('error', onErr)
  })

export const UNSUPPORTED =
  'This video cannot be played by the browser. Use MP4 (H.264) or WebM. On an iPhone, set Camera > Formats > Most Compatible, or convert the video to MP4 first.'

export async function openVideo(video: HTMLVideoElement, url: string): Promise<VideoInfo> {
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.src = url
  if (!(await once(video, 'loadedmetadata', 20000)) || !video.videoWidth) throw new Error(UNSUPPORTED)
  if (!Number.isFinite(video.duration) || video.duration <= 0) {
    // Recordings without a duration in the header: jump far ahead and let the browser find the end.
    const found = once(video, 'durationchange', 15000)
    video.currentTime = 1e101
    await found
    video.currentTime = 0
    await once(video, 'seeked', 5000)
  }
  if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error('Could not read the length of this video.')
  if (video.readyState < 2) await once(video, 'loadeddata', 10000)
  return { width: video.videoWidth, height: video.videoHeight, duration: video.duration }
}

/** Move to a time and wait until that frame can be drawn. */
export async function seek(video: HTMLVideoElement, t: number): Promise<void> {
  const target = Math.min(Math.max(0, t), Math.max(0, video.duration - 0.001))
  if (Math.abs(video.currentTime - target) < 1e-4 && video.readyState >= 2) return
  const seeked = once(video, 'seeked', 8000)
  video.currentTime = target
  await seeked
}

/** The current frame as a canvas (full size unless maxSide is given). */
export function grab(video: HTMLVideoElement, maxSide = Infinity): HTMLCanvasElement {
  const k = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight))
  const c = createCanvas(Math.max(1, Math.round(video.videoWidth * k)), Math.max(1, Math.round(video.videoHeight * k)))
  const ctx = get2d(c)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(video, 0, 0, c.width, c.height)
  return c
}

function grayOf(c: HTMLCanvasElement): Float32Array {
  const d = get2d(c).getImageData(0, 0, c.width, c.height).data
  const g = new Float32Array(c.width * c.height)
  for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]
  return g
}

/** Variance of the Laplacian: higher = sharper (less motion blur, better focus). */
export function sharpness(c: HTMLCanvasElement): number {
  const w = c.width
  const h = c.height
  const g = grayOf(c)
  let sum = 0
  let sum2 = 0
  let n = 0
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]
      sum += l
      sum2 += l * l
      n++
    }
  }
  if (!n) return 0
  const m = sum / n
  return sum2 / n - m * m
}

interface Sample {
  t: number
  hist: Float32Array // 4x4x4 colour histogram, sums to 1
  tiny: Float32Array // 32x18 gray
  sharp: number
  thumb: string
}

function signature(video: HTMLVideoElement): { hist: Float32Array; tiny: Float32Array } {
  const small = grab(video, 64)
  const d = get2d(small).getImageData(0, 0, small.width, small.height).data
  const hist = new Float32Array(64)
  const n = small.width * small.height
  for (let p = 0; p < d.length; p += 4) hist[((d[p] >> 6) << 4) | ((d[p + 1] >> 6) << 2) | (d[p + 2] >> 6)] += 1 / n
  const tc = createCanvas(32, 18)
  get2d(tc).drawImage(small, 0, 0, 32, 18)
  return { hist, tiny: grayOf(tc) }
}

/** 0..1 differences between two samples. */
function difference(a: Sample, b: Sample): { hist: number; pixels: number } {
  let h = 0
  for (let i = 0; i < 64; i++) h += Math.abs(a.hist[i] - b.hist[i])
  let p = 0
  for (let i = 0; i < a.tiny.length; i++) p += Math.abs(a.tiny[i] - b.tiny[i])
  return { hist: h / 2, pixels: p / a.tiny.length / 255 }
}

/** A cut: the colours change a lot, or they change clearly and most pixels change too. */
const isCut = (d: { hist: number; pixels: number }) => d.hist > 0.45 || (d.hist > 0.25 && d.pixels > 0.12)

/** Longest stretch of one scene shown as a single frame; longer scenes give several moments. */
const MOMENT_SECONDS = 6

function scenesFrom(samples: Sample[]): Scene[] {
  if (!samples.length) return []
  const groups: Sample[][] = [[samples[0]]]
  for (let i = 1; i < samples.length; i++) {
    if (isCut(difference(samples[i - 1], samples[i]))) groups.push([])
    groups[groups.length - 1].push(samples[i])
  }
  const scenes: Scene[] = []
  groups.forEach((g, gi) => {
    const start = g[0].t
    const end = g[g.length - 1].t
    const parts = Math.max(1, Math.round((end - start) / MOMENT_SECONDS))
    for (let k = 0; k < parts; k++) {
      const a = start + ((end - start) * k) / parts
      const b = start + ((end - start) * (k + 1)) / parts
      const inPart = g.filter((s) => s.t >= a - 1e-6 && (k === parts - 1 ? s.t <= b + 1e-6 : s.t < b))
      // avoid the very first and last sample of a scene (they can still hold the transition)
      const pool = inPart.length > 2 ? inPart.filter((s) => s !== g[0] && s !== g[g.length - 1]) : inPart
      const best = pool.reduce((x, y) => (y.sharp > x.sharp ? y : x), pool[0])
      if (best) scenes.push({ index: gi + 1, start: a, end: b, time: best.t, thumb: best.thumb })
    }
  })
  return scenes
}

/**
 * Scan the video (on its own <video> element, so playback is not disturbed) and report scenes
 * as they are found. About 180 samples, at least every 0.2 s and at most every 2 s.
 */
export async function findScenes(
  video: HTMLVideoElement,
  info: VideoInfo,
  onProgress: (scenes: Scene[], done: number) => void,
  signal: { cancelled: boolean },
): Promise<Scene[]> {
  const step = Math.min(2, Math.max(0.2, info.duration / 180))
  const times: number[] = []
  for (let t = Math.min(0.05, info.duration / 2); t < info.duration - 0.05; t += step) times.push(t)
  if (!times.length) times.push(0)
  const samples: Sample[] = []
  for (let i = 0; i < times.length; i++) {
    if (signal.cancelled) break
    await seek(video, times[i])
    const { hist, tiny } = signature(video)
    const mid = grab(video, 320)
    samples.push({ t: times[i], hist, tiny, sharp: sharpness(mid), thumb: mid.toDataURL('image/jpeg', 0.72) })
    if (i % 8 === 7 || i === times.length - 1) onProgress(scenesFrom(samples), (i + 1) / times.length)
  }
  return scenesFrom(samples)
}

/** The sharpest frame within ±range seconds of t (checked about 15 times a second). */
export async function sharpestNear(video: HTMLVideoElement, t: number, range = 0.5): Promise<number> {
  let best = t
  let bestScore = -1
  for (let x = Math.max(0, t - range); x <= Math.min(video.duration, t + range) + 1e-6; x += 1 / 15) {
    await seek(video, x)
    const s = sharpness(grab(video, 480))
    if (s > bestScore) {
      bestScore = s
      best = x
    }
  }
  await seek(video, best)
  return best
}

/** m:ss.s (or m:ss.ss with digits = 2, enough to see a one-frame step). */
export function formatTime(t: number, digits = 1): string {
  if (!Number.isFinite(t)) return `0:00.${'0'.repeat(digits)}`
  const m = Math.floor(t / 60)
  const s = Math.floor((t - m * 60) * 10 ** digits) / 10 ** digits // never rounds up to 60
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(digits)}`
}
