/** High-level editor operations used by the UI. */

import { analyseScene, describeLighting } from './lib/analysis'
import { fetchRemoteImage, generatePerson, generateScene, inpaintImage, removeBackground, trackDownload } from './lib/api'
import { addImage, addMask, cloneMask, getImage, getMask } from './lib/assets'
import { maskBounds } from './lib/geometry'
import {
  MAX_BACKGROUND_SIDE,
  MAX_DOC_SIDE,
  MAX_SUBJECT_SIDE,
  blobToCanvas,
  canvasToBlob,
  downloadBlob,
  fullMask,
  hasTransparency,
  invertMask,
  maskFromAlpha,
  maskFromGrayscale,
  opaqueCopy,
  scaledCopy,
} from './lib/image'
import { createCanvas, get2d } from './lib/filters'
import { clearHeal, healBounds, healMask } from './lib/healmask'
import { autoPlace, estimateHorizon, horizonY, isCutAtBottom, looksFaceOnly, placeOnGround } from './lib/perspective'
import { Renderer } from './lib/render'
import { imageFromTransfer } from './lib/transfer'
import { restoreProject, saveProject } from './lib/persist'
import {
  applySelectionToMask,
  clearSelection,
  getSelection,
  invertSelection,
  selectOutline,
  selectSimilar,
  type Pt,
  type SelOp,
} from './lib/selection'
import { FACE_TO_BODY } from './features'
import { defaultDoc, useEditor } from './store'
import type { Credit, CropRect, CutShape, Doc } from './types'
import { DEFAULT_ADJUST } from './types'

export const previewRenderer = new Renderer()
export const previewState = { scale: 0.5 }

const S = () => useEditor.getState()

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)))

// ---------------------------------------------------------------------------------
// Placement helpers
// ---------------------------------------------------------------------------------

/** Scale and position the subject so it stands naturally in the frame. */
export function smartPlaceInto(d: Doc, heightRatio = 0.72): void {
  const src = getImage(d.subject.assetId)
  const b = maskBounds(d.subject.maskId)
  if (!src || !b) return
  const bw = Math.max(1, b.x1 - b.x0)
  const bh = Math.max(1, b.y1 - b.y0)
  const cutAtBottom = b.y1 >= src.height * 0.985 // e.g. a head-and-shoulders portrait
  let scale = (d.height * (cutAtBottom ? 0.8 : heightRatio)) / bh
  if (bw * scale > d.width * 0.92) scale = (d.width * 0.92) / bw
  const s = d.subject
  s.scale = scale
  s.rotation = 0
  const flip = s.flipX ? -1 : 1
  const cx = (b.x0 + b.x1) / 2 - src.width / 2
  const bottom = b.y1 - src.height / 2
  s.x = d.width / 2 - cx * scale * flip
  s.y = (cutAtBottom ? d.height + 1 : d.height * 0.94) - bottom * scale
}

function centerInto(d: Doc, fitHeight: boolean): void {
  const src = getImage(d.subject.assetId)
  const b = maskBounds(d.subject.maskId)
  if (!src || !b) return
  const s = d.subject
  if (fitHeight) s.scale = (d.height * 0.9) / Math.max(1, b.y1 - b.y0)
  const flip = s.flipX ? -1 : 1
  s.rotation = 0
  s.x = d.width / 2 - ((b.x0 + b.x1) / 2 - src.width / 2) * s.scale * flip
  s.y = d.height / 2 - ((b.y0 + b.y1) / 2 - src.height / 2) * s.scale
}

export function placeSubject(mode: 'smart' | 'center' | 'fit'): void {
  S().update((d) => {
    if (mode === 'smart') smartPlaceInto(d)
    else centerInto(d, mode === 'fit')
  })
}

function coverScale(d: Doc, img: HTMLCanvasElement, mode: 'cover' | 'contain' = 'cover'): number {
  const kx = d.width / img.width
  const ky = d.height / img.height
  return mode === 'cover' ? Math.max(kx, ky) : Math.min(kx, ky)
}

export function fitBackground(mode: 'cover' | 'contain'): void {
  const img = getImage(S().doc.background.assetId)
  if (!img) return
  S().update((d) => {
    d.background.scale = coverScale(d, img, mode)
    d.background.x = d.width / 2
    d.background.y = d.height / 2
  })
}

// ---------------------------------------------------------------------------------
// Subject
// ---------------------------------------------------------------------------------

let placedTransform: string | null = null
const transformKey = (d: Doc) => JSON.stringify([d.subject.x, d.subject.y, d.subject.scale, d.width, d.height])

/** Height to go back to after a posed (e.g. seated) AI body is replaced by another photo. */
let heightBeforePose: number | null = null
/** Photo made by "Create full body": never suggest creating a body from it again. */
let aiBodyAsset: string | null = null

/** Open the "Take photos from a video" window with this video. */
export function openVideo(file: File): void {
  S().setUI({ videoFile: file, videoDialog: true })
}

const isVideo = (b: Blob) => b.type.startsWith('video/') || (b instanceof File && /\.(mp4|m4v|mov|webm|mkv|ogv|avi|3gp)$/i.test(b.name))

/** The picture last opened as the photo, at full size (the photo itself is kept at most 2560 px). */
let lastPhoto: { blob: Blob; assetId: string } | null = null

function clearSubject(d: Doc): void {
  d.subject.assetId = null
  d.subject.maskId = 0
  d.subject.aiMaskId = 0
  d.subject.visible = true
}

export async function loadSubject(
  blob: Blob,
  opts: {
    /** real height of the person as posed, in metres (seated ~1.3): used to size them in the scene */
    realHeight?: number
    /** the photo was generated by "Create full body" */
    fromAI?: boolean
  } = {},
): Promise<void> {
  if (isVideo(blob)) {
    openVideo(blob as File)
    return
  }
  const st = S()
  st.setUI({ busy: 'Opening photo...', bodyHint: false, photoChoice: false })
  try {
    const canvas = await blobToCanvas(blob, MAX_SUBJECT_SIDE)
    const transparent = hasTransparency(canvas)
    const imgId = addImage(transparent ? opaqueCopy(canvas) : canvas)
    lastPhoto = { blob, assetId: imgId }
    const maskId = addMask(transparent ? maskFromAlpha(canvas) : fullMask(canvas.width, canvas.height))
    const hasBgImage = st.doc.background.kind === 'image' && !!getImage(st.doc.background.assetId)
    aiBodyAsset = opts.fromAI ? imgId : null
    S().update((d) => {
      if (opts.realHeight) {
        if (heightBeforePose === null) heightBeforePose = d.scene.subjectHeight
        d.scene.subjectHeight = opts.realHeight
      } else if (heightBeforePose !== null) {
        d.scene.subjectHeight = heightBeforePose
        heightBeforePose = null
      }
      d.subject.assetId = imgId
      d.subject.maskId = maskId
      d.subject.aiMaskId = maskId
      d.subject.visible = true
      d.subject.rotation = 0
      d.subject.flipX = false
      if (hasBgImage) {
        // a sharper / bigger photo than the current picture allows: enlarge the picture first
        const f = detailScale(d, d.width, d.height)
        if (f > 1) enlargeDoc(d, f)
        smartPlaceInto(d)
      } else {
        // No background yet: the canvas takes the photo's size.
        d.width = canvas.width
        d.height = canvas.height
        d.subject.scale = 1
        d.subject.x = canvas.width / 2
        d.subject.y = canvas.height / 2
        d.background.x = d.width / 2
        d.background.y = d.height / 2
      }
    })
    placedTransform = transformKey(S().doc)
    S().setUI({ busy: null, tool: 'move' })
    if (transparent) {
      S().toast('Transparent PNG detected - using its existing cut-out.', 'success')
      S().setUI({ bodyHint: FACE_TO_BODY && !opts.fromAI && looksFaceOnly(S().doc) })
    } else if (opts.fromAI) {
      // a body made by AI is always cut out
      if (S().health) await runBackgroundRemoval()
      else S().toast('Backend is offline: start it to remove the background automatically, or erase it with the brush.', 'error')
    } else {
      // Ask first: cut out the person / thing, or keep the whole picture and add things into it.
      S().setUI({ photoChoice: true })
    }
  } catch (e) {
    S().setUI({ busy: null })
    S().toast(errMsg(e), 'error')
  }
}

/** "Keep the whole picture": the photo becomes the scene, ready for people or things to be added into it. */
export async function keepPhotoAsScene(): Promise<void> {
  const st = S()
  const s = st.doc.subject
  const src = getImage(s.assetId)
  if (!src || !s.assetId) return
  st.setUI({ photoChoice: false, bodyHint: false, busy: 'Setting your picture as the scene...' })
  try {
    // the photo is kept smaller than a background: reopen it at full detail when possible
    const full = lastPhoto?.assetId === s.assetId ? await blobToCanvas(lastPhoto.blob, MAX_BACKGROUND_SIDE) : null
    const canvas = full && full.width > src.width ? full : src
    const id = canvas === src ? s.assetId : addImage(canvas)
    const horizon = estimateHorizon(canvas)
    clearHeal()
    S().update((d) => {
      d.width = canvas.width
      d.height = canvas.height
      Object.assign(d.background, {
        kind: 'image', assetId: id, x: d.width / 2, y: d.height / 2, scale: 1, flipX: d.subject.flipX,
        blur: 0, adjust: { ...DEFAULT_ADJUST }, credit: null, horizon, occlusionId: null,
      })
      d.scene.detail = 1
      d.scene.cameraHeight = 1.5
      clearSubject(d)
    })
    S().setUI({ tool: 'move', crop: null })
    S().toast('Your picture is the scene now. Add a person or thing into it.', 'success')
  } catch (e) {
    S().toast(errMsg(e), 'error')
  } finally {
    S().setUI({ busy: null })
  }
}

/** "Keep it as it is": the whole picture goes into the scene (like a photo on a wall), at a moderate size. */
export function keepPhotoAsIs(): void {
  const st = S()
  st.setUI({ photoChoice: false })
  const src = getImage(st.doc.subject.assetId)
  if (!src || st.doc.background.kind !== 'image') return
  st.update((d) => {
    d.subject.scale = Math.min((d.width * 0.45) / src.width, (d.height * 0.45) / src.height)
    d.subject.x = d.width / 2
    d.subject.y = d.height / 2
    d.subject.rotation = 0
  })
  placedTransform = transformKey(S().doc)
}

/** "Add another thing": fix the current person / thing into the picture, so the next one can be added. */
export async function mergeIntoPicture(): Promise<void> {
  const st = S()
  if (!st.doc.subject.assetId) return
  st.setUI({ busy: 'Adding it into the picture...', photoChoice: false, bodyHint: false })
  await nextFrame()
  try {
    const doc = S().doc
    const flat = new Renderer().render(doc, { scale: 1 })
    const hy = horizonY(doc) // the merged picture is drawn 1:1, so picture pixels = canvas pixels
    const id = addImage(flat)
    clearHeal()
    S().update((d) => {
      Object.assign(d.background, {
        kind: 'image', assetId: id, x: d.width / 2, y: d.height / 2, scale: 1, flipX: false,
        blur: 0, adjust: { ...DEFAULT_ADJUST }, horizon: hy, occlusionId: null,
      })
      // already part of the merged picture
      d.global.adjust = { ...DEFAULT_ADJUST }
      d.global.grain = 0
      d.global.vignette = 0
      clearSubject(d)
    })
    S().setUI({ tool: 'move', crop: null })
    S().toast('Done: it is part of the picture now. Add the next person or thing (Ctrl+Z undoes this).', 'success')
  } catch (e) {
    S().toast(errMsg(e), 'error')
  } finally {
    S().setUI({ busy: null })
  }
}

/** Ticked video frames: the first opens now, the others wait and are added into the picture one
 *  after another (each placed by hand, then "Place it & add the next frame"). */
export async function addFrames(blobs: Blob[]): Promise<void> {
  if (!blobs.length) return
  const [first, ...rest] = blobs
  // keep what is already placed in the scene: it becomes part of the picture
  if (S().doc.subject.assetId && S().doc.background.kind === 'image') await mergeIntoPicture()
  S().setUI({ frameQueue: rest })
  await loadSubject(first)
  if (rest.length)
    S().toast(`${rest.length} more frame${rest.length > 1 ? 's' : ''} waiting. Place this one, then press "Place it & add the next frame".`, 'info')
}

/** Fix the current person / thing into the picture and open the next waiting video frame. */
export async function addNextFrame(): Promise<void> {
  const [next, ...rest] = S().frameQueue
  if (!next) return
  if (S().doc.subject.assetId) await mergeIntoPicture()
  S().setUI({ frameQueue: rest })
  await loadSubject(next)
}

/** Delete the photo (the person / thing) from the picture. Ctrl+Z brings it back. */
export function removeSubject(): void {
  const st = S()
  if (!st.doc.subject.assetId) return
  removalController?.abort()
  st.update((d) => clearSubject(d))
  st.setUI({ photoChoice: false, bodyHint: false, compare: false, tool: 'move', crop: null })
  st.toast('Picture deleted. Press Ctrl+Z to bring it back.', 'info')
}

let removalController: AbortController | null = null

export async function runBackgroundRemoval(): Promise<void> {
  const st = S()
  const s = st.doc.subject
  const src = getImage(s.assetId)
  if (!src) return
  removalController?.abort()
  const controller = new AbortController()
  removalController = controller
  const model = st.health?.models.find((m) => m.id === st.model)
  st.setUI({
    photoChoice: false,
    busy: `Removing background with ${model?.label ?? st.model}...\nThe first run downloads the AI model (~${model?.size_mb ?? 170} MB), please wait.`,
  })
  try {
    const upload = await canvasToBlob(scaledCopy(src, 2048), 'image/jpeg', 0.95)
    const { mask, seconds } = await removeBackground(
      upload,
      { model: st.model, alphaMatting: st.alphaMatting, postProcess: st.postProcess },
      controller.signal,
    )
    const maskCanvas = await maskFromGrayscale(mask, src.width, src.height)
    if (S().doc.subject.assetId !== s.assetId) return // photo was replaced meanwhile
    const id = addMask(maskCanvas)
    const replace = placedTransform === transformKey(S().doc)
    const hasBgImage = S().doc.background.kind === 'image'
    S().update((d) => {
      d.subject.maskId = id
      d.subject.aiMaskId = id
      if (replace && hasBgImage && !S().autoAlign) smartPlaceInto(d)
    })
    S().toast(`Background removed in ${seconds.toFixed(1)} s. Refine with the brush if needed.`, 'success')
    S().setUI({ bodyHint: FACE_TO_BODY && s.assetId !== aiBodyAsset && looksFaceOnly(S().doc) })
    if (replace && hasBgImage && S().autoAlign) autoAlign(true)
    if (replace && hasBgImage) placedTransform = transformKey(S().doc)
  } catch (e) {
    if ((e as Error).name !== 'AbortError') S().toast(errMsg(e), 'error')
  } finally {
    if (removalController === controller) {
      removalController = null
      S().setUI({ busy: null })
    }
  }
}

export function cancelRemoval(): void {
  removalController?.abort()
}

export function resetMask(): void {
  S().update((d) => {
    d.subject.maskId = d.subject.aiMaskId
  })
}

export function invertCurrentMask(): void {
  const m = getMask(S().doc.subject.maskId)
  if (!m) return
  const id = addMask(invertMask(m))
  S().update((d) => {
    d.subject.maskId = id
  })
}

export function clearMask(): void {
  const src = getImage(S().doc.subject.assetId)
  if (!src) return
  const id = addMask(fullMask(src.width, src.height))
  S().update((d) => {
    d.subject.maskId = id
  })
}

// ---------------------------------------------------------------------------------
// Select & cut by hand: the user marks the parts, the app does not have to guess
// ---------------------------------------------------------------------------------

const selectionChanged = () => S().setUI({ selRev: S().selRev + 1 })

/** Turn on "Select & cut" (optionally with a given way of selecting). */
export function startCutting(shape?: CutShape): void {
  const st = S()
  if (!st.doc.subject.assetId) return
  st.setUI({ tool: 'cut', crop: null, cutPoly: null, photoChoice: false, compare: false, ...(shape ? { cut: { ...st.cut, shape } } : {}) })
}

export function selectByOutline(pts: Pt[], op: SelOp): void {
  selectOutline(S().doc.subject, pts, op)
  selectionChanged()
}

export function selectByColour(at: Pt, op: SelOp): void {
  const { cut, doc } = S()
  if (!selectSimilar(doc.subject, at, cut.tolerance, cut.contiguous, op) && op === 'new') clearSelection()
  selectionChanged()
}

/** Close the polygon being clicked and select inside it. */
export function finishPolygon(op?: SelOp): void {
  const st = S()
  const pts = st.cutPoly
  st.setUI({ cutPoly: null })
  if (pts && pts.length >= 3) selectByOutline(pts, op ?? st.cut.op)
}

export function deselect(): void {
  clearSelection()
  selectionChanged()
}

export function invertSel(): void {
  invertSelection(S().doc.subject)
  selectionChanged()
}

export function hasSelected(): boolean {
  return !!getSelection(S().doc.subject.assetId)
}

/** remove = cut the selected parts away, keep = keep only them, restore = bring them back. */
export function cutSelection(how: 'remove' | 'keep' | 'restore'): void {
  const st = S()
  const s = st.doc.subject
  const selected = getSelection(s.assetId)
  if (!selected || !getMask(s.maskId)) {
    st.toast('First select a part: draw around it (or click it with the magic wand).', 'info')
    return
  }
  const id = cloneMask(s.maskId)
  applySelectionToMask(getMask(id)!, selected, how)
  st.update((d) => {
    d.subject.maskId = id
  })
  const done = { remove: 'Cut away.', keep: 'Kept only the selected part.', restore: 'Brought back.' }[how]
  st.toast(`${done} Ctrl+Z undoes it.`, 'success')
}

// ---------------------------------------------------------------------------------
// Background
// ---------------------------------------------------------------------------------

/**
 * How much bigger than `docH` the picture should be so the person keeps their own detail.
 * The finished picture used to be exactly the background photo's size, so a sharp 2560 px
 * photo dropped onto a ~1000 px background was shrunk to a few hundred pixels and lost its
 * detail. Now the picture grows (the background is scaled up, which only makes it look like
 * a slightly out-of-focus backdrop) until the person can be drawn at about 1:1.
 */
function detailScale(d: Doc, docW: number, docH: number): number {
  const src = getImage(d.subject.assetId)
  if (!src) return 1
  const b = maskBounds(d.subject.maskId)
  const cutOut = !!b && !b.empty && (b.x0 > 1 || b.y0 > 1 || b.x1 < src.width - 1 || b.y1 < src.height - 1)
  const personH = cutOut ? b!.y1 - b!.y0 : src.height
  // a head-and-shoulders photo is placed at ~80 % of the picture height, a full body at ~60-72 %
  const share = cutOut && b!.y1 >= src.height * 0.985 ? 0.8 : 0.62
  const wanted = personH / share / docH
  const cap = MAX_DOC_SIDE / Math.max(docW, docH)
  const f = Math.min(wanted, cap)
  return f > 1.15 ? f : 1
}

/** Enlarge the whole picture by `f` (background and subject keep their places). */
function enlargeDoc(d: Doc, f: number): void {
  d.width = Math.round(d.width * f)
  d.height = Math.round(d.height * f)
  d.background.x *= f
  d.background.y *= f
  d.background.scale *= f
  d.subject.x *= f
  d.subject.y *= f
  d.subject.scale *= f
  d.scene.detail = (d.scene.detail ?? 1) * f
}

export async function loadBackground(blob: Blob, credit: Credit | null = null): Promise<void> {
  const st = S()
  st.setUI({ busy: 'Loading background...' })
  try {
    const canvas = await blobToCanvas(blob, MAX_BACKGROUND_SIDE)
    const horizon = estimateHorizon(canvas)
    const id = addImage(canvas)
    const hadImage = st.doc.background.kind === 'image' && !!getImage(st.doc.background.assetId)
    const align = S().autoAlign && !!st.doc.subject.assetId
    clearHeal()
    S().update((d) => {
      const oldW = d.width
      const oldH = d.height
      // keep the person's detail: the picture may be larger than the background photo
      const f = detailScale(d, canvas.width, canvas.height)
      d.width = Math.round(canvas.width * f)
      d.height = Math.round(canvas.height * f)
      Object.assign(d.background, {
        kind: 'image', assetId: id, x: d.width / 2, y: d.height / 2, scale: f, flipX: false, credit, horizon,
        occlusionId: null,
      })
      d.scene.detail = f
      // the camera height belongs to the photo: start from eye level for each new one
      d.scene.cameraHeight = 1.5
      if (d.subject.assetId && !align) {
        if (!hadImage) {
          smartPlaceInto(d)
        } else {
          const k = Math.min(d.width / oldW, d.height / oldH)
          d.subject.x = (d.subject.x / oldW) * d.width
          d.subject.y = (d.subject.y / oldH) * d.height
          d.subject.scale *= k
        }
      }
    })
    S().setUI({ busy: null })
    if (align) autoAlign(true)
    placedTransform = transformKey(S().doc)
  } catch (e) {
    S().setUI({ busy: null })
    S().toast(errMsg(e), 'error')
  }
}

export async function loadBackgroundFromUrl(url: string, credit: Credit | null = null, trackUrl?: string | null): Promise<void> {
  S().setUI({ busy: 'Downloading background...' })
  try {
    const blob = await fetchRemoteImage(url)
    if (trackUrl) trackDownload(trackUrl)
    await loadBackground(blob, credit)
  } catch (e) {
    S().setUI({ busy: null })
    S().toast(errMsg(e), 'error')
  }
}

/**
 * Import a dropped or pasted picture: a file, or an image dragged / copied straight
 * from a web page (Google Images etc.). `auto` = subject if none yet, else background.
 * Must be called synchronously from the drop / paste event handler.
 */
export async function importImage(dt: DataTransfer, target: 'auto' | 'subject' | 'background' = 'auto'): Promise<void> {
  const video = [...dt.files].find(isVideo)
  if (video) {
    openVideo(video)
    return
  }
  const toSubject = target === 'subject' || (target === 'auto' && !S().doc.subject.assetId)
  const fromWeb = dt.files.length === 0
  const pending = imageFromTransfer(dt) // reads the payload now, before the event ends
  if (fromWeb) S().setUI({ busy: 'Downloading picture...' })
  try {
    const blob = await pending
    if (fromWeb) S().setUI({ busy: null })
    if (!blob) {
      S().toast('That was not a picture. Drop an image file, or a picture dragged from a web page.', 'error')
      return
    }
    if (toSubject) await loadSubject(blob)
    else {
      await loadBackground(blob)
      if (target === 'auto') S().toast('Picture set as the new background.', 'info')
    }
  } catch (e) {
    S().setUI({ busy: null })
    S().toast(errMsg(e), 'error')
  }
}

export function setBackgroundFill(kind: 'color' | 'gradient'): void {
  S().update((d) => {
    d.background.kind = kind
    d.background.credit = null
  })
}

/** "Portrait mode": the original photo, blurred, behind the cut-out subject. */
export function blurOriginalAsBackground(): void {
  const st = S()
  const src = getImage(st.doc.subject.assetId)
  if (!src) return
  st.update((d) => {
    d.width = src.width
    d.height = src.height
    d.scene.detail = 1
    Object.assign(d.background, {
      kind: 'image', assetId: d.subject.assetId, x: src.width / 2, y: src.height / 2,
      scale: 1, flipX: d.subject.flipX, blur: 14, credit: null,
    })
    Object.assign(d.subject, { x: src.width / 2, y: src.height / 2, scale: 1, rotation: 0 })
    d.subject.shadow.contact.enabled = false
    d.subject.shadow.cast.enabled = false
    d.subject.shadow.drop.enabled = false
  })
}

// ---------------------------------------------------------------------------------
// Canvas size / crop
// ---------------------------------------------------------------------------------

export function setCanvasSize(w: number, h: number): void {
  w = Math.max(16, Math.min(8192, Math.round(w)))
  h = Math.max(16, Math.min(8192, Math.round(h)))
  S().update((d) => {
    const kx = w / d.width
    const ky = h / d.height
    const k = Math.min(kx, ky)
    d.subject.x *= kx
    d.subject.y *= ky
    d.subject.scale *= k
    d.width = w
    d.height = h
    const img = getImage(d.background.assetId)
    d.background.x = w / 2
    d.background.y = h / 2
    if (d.background.kind === 'image' && img) d.background.scale = coverScale(d, img)
  })
}

export function applyCrop(r: CropRect): void {
  S().update((d) => {
    d.width = Math.max(16, Math.round(r.w))
    d.height = Math.max(16, Math.round(r.h))
    d.subject.x -= r.x
    d.subject.y -= r.y
    d.background.x -= r.x
    d.background.y -= r.y
  })
  S().setUI({ tool: 'move', crop: null })
}

// ---------------------------------------------------------------------------------
// Auto match
// ---------------------------------------------------------------------------------

export function autoMatch(quiet = false): void {
  const st = S()
  if (!st.doc.subject.assetId) {
    st.toast('Upload a photo first.', 'error')
    return
  }
  const r = analyseScene(st.doc, previewRenderer, previewState.scale)
  if (!r) return
  st.update((d) => {
    const s = d.subject
    s.match = { ...s.match, enabled: true, amount: 100, luminance: 70, contrast: 30, color: 60 }
    // Edges: remove leftover colour; trim the outline when the old background was much
    // brighter/darker than the new one (that rim is what makes a cut-out look pasted).
    s.edge.defringe = Math.max(s.edge.defringe, 85)
    s.edge.feather = Math.max(s.edge.feather, 0.8)
    if (Math.abs(r.edgeContrast) > 35) s.edge.shift = Math.min(s.edge.shift, -Math.min(2.5, Math.max(0.5, 1.5 * s.scale)))
    s.grain = Math.min(25, r.grain)
    s.blur = r.blur
    s.lightWrap = r.backgroundBrightness > 0.55 ? 30 : r.backgroundBrightness > 0.3 ? 22 : 12
    // Shadows: crisp and dark in direct sun, wide and soft in soft light.
    s.shadow.contact = r.harsh
      ? { enabled: true, opacity: 65, size: 80, softness: 35 }
      : { enabled: true, opacity: 55, size: 100, softness: 75 }
    s.shadow.cast = {
      ...s.shadow.cast,
      enabled: r.harsh || r.lightFrom !== 'top',
      angle: r.castAngle,
      length: r.lightFrom === 'top' ? 25 : 55,
      opacity: r.harsh ? 50 : 30,
      blur: r.harsh ? 5 : 16,
    }
    s.shadow.drop.angle = r.dropAngle
    s.relight = {
      enabled: true,
      amount: r.harsh ? 40 : r.lightFrom === 'top' ? 12 : 22,
      rim: r.harsh ? 40 : r.backgroundBrightness > 0.55 ? 30 : 15,
      angle: r.lightAngle,
      color: r.lightColor,
    }
    s.haze.auto = true
  }, 'auto-match')
  if (quiet) return
  const notes = r.notes.length ? r.notes.join('; ') : 'colour, brightness and edges matched'
  st.toast(`Auto match: ${notes}. Fine-tune with the sliders.`, 'success')
}

export function resetAdjust(target: 'subject' | 'background' | 'global'): void {
  S().update((d) => {
    if (target === 'subject') d.subject.adjust = { ...DEFAULT_ADJUST }
    else if (target === 'background') {
      d.background.adjust = { ...DEFAULT_ADJUST }
      d.background.blur = 0
    } else d.global = { adjust: { ...DEFAULT_ADJUST }, grain: 0, vignette: 0 }
  })
}

// ---------------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------------

export async function exportImage(opts: {
  format: 'png' | 'jpeg' | 'webp'
  quality: number
  scale: number
  subjectOnly?: boolean
}): Promise<void> {
  const st = S()
  const format = opts.subjectOnly ? 'png' : opts.format
  st.setUI({ busy: 'Rendering full-resolution image...' })
  await nextFrame()
  try {
    const canvas = new Renderer().render(st.doc, { scale: opts.scale, subjectOnly: opts.subjectOnly })
    let out = canvas
    if (format === 'jpeg') {
      // JPEG has no transparency: flatten on white
      out = document.createElement('canvas')
      out.width = canvas.width
      out.height = canvas.height
      const ctx = out.getContext('2d')!
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, out.width, out.height)
      ctx.drawImage(canvas, 0, 0)
    }
    const blob = await canvasToBlob(out, `image/${format}`, opts.quality / 100)
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
    const ext = format === 'jpeg' ? 'jpg' : format
    downloadBlob(blob, `${opts.subjectOnly ? 'cutout' : 'composite'}-${stamp}.${ext}`)
    S().toast(`Saved ${out.width} x ${out.height} ${ext.toUpperCase()} (${(blob.size / 1048576).toFixed(1)} MB)`, 'success')
  } catch (e) {
    S().toast(`Export failed: ${errMsg(e)}`, 'error')
  } finally {
    S().setUI({ busy: null })
  }
}

// ---------------------------------------------------------------------------------
// Auto-align: stand the subject in the scene with correct perspective, then match it
// ---------------------------------------------------------------------------------

export function autoAlign(afterPick = false): void {
  const st = S()
  if (!st.doc.subject.assetId) {
    st.toast('Upload your photo first.', 'error')
    return
  }
  let note: string | null = null
  st.update((d) => {
    const img = getImage(d.background.assetId)
    if (d.background.kind === 'image' && img && d.background.horizon == null) d.background.horizon = estimateHorizon(img)
    if (d.background.kind !== 'image' || !d.scene.perspective || isCutAtBottom(d)) smartPlaceInto(d)
    else note = autoPlace(d)
  }, 'auto-align')
  autoMatch(true)
  const how = isCutAtBottom(S().doc)
    ? 'Placed at the bottom of the frame (the photo is cut above the feet).'
    : 'Placed on the ground at the right size. Drag to move it, use the corner handles to resize, or double-click the ground to stand it there at the right size.'
  S().toast(`${afterPick ? 'Auto-aligned. ' : ''}${how}${note ? ' ' + note : ''}`, 'success')
}

/** Move the subject's feet to a point on the ground (double-click on the canvas). */
export function standAt(x: number, y: number): void {
  const st = S()
  if (!st.doc.subject.assetId) return
  if (isCutAtBottom(st.doc)) {
    st.toast('This photo is cut above the feet, so it cannot stand on the ground. Drag it instead.', 'info')
    return
  }
  st.update((d) => {
    if (d.scene.perspective && placeOnGround(d, x, y)) return
    const b = maskBounds(d.subject.maskId)
    const src = getImage(d.subject.assetId)
    if (!b || !src) return
    d.subject.x = x - (b.footX - src.width / 2) * d.subject.scale * (d.subject.flipX ? -1 : 1)
    d.subject.y = y - (b.y1 - src.height / 2) * d.subject.scale
  })
}

export function redetectHorizon(): void {
  const img = getImage(S().doc.background.assetId)
  if (!img) return
  S().update((d) => {
    d.background.horizon = estimateHorizon(img)
  })
}

// ---------------------------------------------------------------------------------
// Remove objects from the background (local LaMa inpainting)
// ---------------------------------------------------------------------------------

export async function removePaintedObjects(): Promise<void> {
  const st = S()
  const bg = st.doc.background
  const img = getImage(bg.assetId)
  const mask = healMask(bg.assetId)
  const box = healBounds()
  if (!img || !mask || !box) {
    st.toast('Paint over the things you want to remove first.', 'info')
    return
  }
  // crop around the painted area, with surrounding context for the AI
  const pad = Math.round(Math.max(48, Math.max(box.w, box.h) * 0.6))
  const x0 = Math.max(0, box.x - pad)
  const y0 = Math.max(0, box.y - pad)
  const x1 = Math.min(img.width, box.x + box.w + pad)
  const y1 = Math.min(img.height, box.y + box.h + pad)
  const cw = x1 - x0
  const ch = y1 - y0
  const crop = createCanvas(cw, ch)
  get2d(crop).drawImage(img, -x0, -y0)
  const mcrop = createCanvas(cw, ch)
  get2d(mcrop).drawImage(mask, -x0, -y0)

  const firstTime = !!st.health?.inpaint && !st.health.inpaint.ready
  st.setUI({
    busy: `Removing the painted objects...${firstTime ? '\nFirst time: downloading the AI model (~200 MB), please wait.' : ''}`,
  })
  try {
    const [imgBlob, maskBlob] = await Promise.all([canvasToBlob(crop, 'image/png'), canvasToBlob(mcrop, 'image/png')])
    const { blob, seconds } = await inpaintImage(imgBlob, maskBlob)
    const patch = await blobToCanvas(blob, 100000)
    const next = createCanvas(img.width, img.height)
    const nctx = get2d(next)
    nctx.drawImage(img, 0, 0)
    nctx.drawImage(patch, x0, y0, cw, ch)
    const id = addImage(next)
    clearHeal()
    S().update((d) => {
      if (d.background.assetId === bg.assetId) d.background.assetId = id
    })
    S().bump()
    const h = S().health
    if (h?.inpaint) S().setUI({ health: { ...h, inpaint: { ready: true } } })
    S().toast(`Removed in ${seconds.toFixed(1)} s. Paint again to remove more, or Ctrl+Z to undo.`, 'success')
  } catch (e) {
    S().toast(errMsg(e), 'error')
  } finally {
    S().setUI({ busy: null })
  }
}

// ---------------------------------------------------------------------------------
// Cloud AI: face -> full body, text -> scene
// ---------------------------------------------------------------------------------

export function sceneLighting(): string {
  try {
    return describeLighting(S().doc, previewRenderer, previewState.scale)
  } catch {
    return ''
  }
}

export async function createFullBody(
  face: Blob,
  description: string,
  matchLight: boolean,
  consent: boolean,
): Promise<{ blob: Blob; by: string }> {
  const lighting = matchLight ? sceneLighting() : ''
  const { blob, by } = await generatePerson(face, description, lighting, consent)
  return { blob, by }
}

export async function generateBackground(description: string, aspect: string): Promise<void> {
  const st = S()
  st.setUI({ busy: `Creating "${description}" with AI...\nThis usually takes 15-60 seconds.` })
  try {
    const { blob, by } = await generateScene(description, aspect)
    S().setUI({ busy: null })
    await loadBackground(blob, { provider: 'AI generated', author: by || 'AI', authorUrl: '', sourceUrl: '', license: 'AI-generated image' })
    if (by === 'Pollinations')
      S().toast(
        'Made with the free Pollinations service, which adds a small logo in the bottom-right corner. Crop it out, or try again later for a Hugging Face image.',
        'info',
      )
  } catch (e) {
    S().setUI({ busy: null })
    S().toast(errMsg(e), 'error')
  }
}

// ---------------------------------------------------------------------------------
// Projects: restore the autosaved work, or start over
// ---------------------------------------------------------------------------------

export async function restoreLastProject(): Promise<void> {
  S().setUI({ busy: 'Restoring your last project...' })
  try {
    const doc = await restoreProject()
    if (!doc) throw new Error('No saved project found.')
    clearHeal()
    S().loadDoc(doc)
    S().setUI({ photoChoice: false, bodyHint: false, frameQueue: [] })
    S().toast('Your last project is back. Changes are saved automatically.', 'success')
  } catch (e) {
    S().toast(`Could not restore: ${errMsg(e)}`, 'error')
  } finally {
    S().setUI({ busy: null })
  }
}

/** Start over. The current work stays saved: "Continue your last project" brings it back
 *  (until the new project has a picture, which then becomes the last project). */
export async function newProject(): Promise<void> {
  try {
    await saveProject(S().doc) // keep the very latest changes (autosave waits 2 s)
  } catch (e) {
    console.warn('could not save before starting over', e)
  }
  clearHeal()
  S().loadDoc(defaultDoc())
  S().setUI({ zoom: 1, compare: false, photoChoice: false, bodyHint: false, frameQueue: [] })
}
