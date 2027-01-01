import { create } from 'zustand'
import type { Health } from './lib/api'
import { maskCount, pruneImages, pruneMasks } from './lib/assets'
import type { SelOp } from './lib/selection'
import { DEFAULT_ADJUST, type CropRect, type CutShape, type Doc, type Tool } from './types'

export function defaultDoc(): Doc {
  return {
    width: 1600,
    height: 1067,
    subject: {
      assetId: null,
      maskId: 0,
      aiMaskId: 0,
      visible: true,
      x: 800,
      y: 533,
      scale: 1,
      rotation: 0,
      flipX: false,
      opacity: 100,
      edge: { feather: 1, shift: 0, defringe: 60 },
      match: { enabled: true, amount: 100, luminance: 70, contrast: 30, color: 60, region: 'local' },
      adjust: { ...DEFAULT_ADJUST },
      blur: 0,
      grain: 0,
      lightWrap: 25,
      lightWrapSize: 12,
      relight: { enabled: false, amount: 35, rim: 30, angle: -120, color: '#fff2dc' },
      haze: { amount: 0, auto: true, color: null },
      shadow: {
        color: '#000000',
        contact: { enabled: true, opacity: 55, size: 90, softness: 65 },
        cast: { enabled: false, opacity: 40, angle: -35, length: 55, blur: 10 },
        drop: { enabled: false, opacity: 35, angle: 60, distance: 18, blur: 16 },
        reflection: { enabled: false, opacity: 30, fade: 45 },
      },
    },
    background: {
      kind: 'gradient',
      assetId: null,
      color: '#3a4556',
      color2: '#11151c',
      gradientAngle: 180,
      x: 800,
      y: 533,
      scale: 1,
      flipX: false,
      adjust: { ...DEFAULT_ADJUST },
      blur: 0,
      credit: null,
      horizon: null,
      occlusionId: null,
    },
    global: { adjust: { ...DEFAULT_ADJUST }, grain: 0, vignette: 0 },
    scene: { perspective: true, resizeOnDrag: false, cameraHeight: 1.5, subjectHeight: 1.75, detail: 1 },
  }
}

export interface Toast {
  id: number
  kind: 'info' | 'error' | 'success'
  text: string
}

export type RightTab = 'match' | 'adjust' | 'layout' | 'export'
export type AdjustTarget = 'subject' | 'background' | 'global'

interface EditorState {
  doc: Doc
  past: Doc[]
  future: Doc[]
  coalesceKey: string | null
  coalesceAt: number

  tool: Tool
  brush: { mode: 'erase' | 'restore'; size: number; hardness: number }
  compare: boolean
  zoom: number
  busy: string | null
  renderTick: number
  toasts: Toast[]
  health: Health | null
  healthError: string | null
  crop: CropRect | null
  cropAspect: number | null
  rightTab: RightTab
  adjustTarget: AdjustTarget
  model: string
  alphaMatting: boolean
  postProcess: boolean
  /** place + match the subject automatically when a background is chosen */
  autoAlign: boolean
  showHorizon: boolean
  faceDialog: boolean
  /** the photo looks like a face / upper body only: suggest creating the full body */
  bodyHint: boolean
  /** a picture was just opened: ask whether to cut out its subject or keep the whole picture */
  photoChoice: boolean
  /** ticked video frames still to be added into the picture, one after another */
  frameQueue: Blob[]
  /** desktop app: its AI part is still loading, or could not load */
  aiState: 'starting' | 'failed' | null
  /** "Take photos from a video" window and the video it shows */
  videoDialog: boolean
  videoFile: File | null
  /** "Select & cut" tool: how it selects, and the polygon being clicked (document pixels) */
  cut: { shape: CutShape; op: SelOp; tolerance: number; contiguous: boolean }
  cutPoly: { x: number; y: number }[] | null
  /** bumped whenever the selection changes (it lives in lib/selection, outside the store) */
  selRev: number
  /** "Remove objects": paint over things with the brush, or draw around them */
  healShape: 'brush' | 'lasso'

  /** Change the document. Updates sharing the same `key` within 1s merge into one undo step. */
  update: (recipe: (d: Doc) => void, key?: string) => void
  undo: () => void
  redo: () => void
  setUI: (partial: Partial<EditorState>) => void
  toast: (text: string, kind?: Toast['kind']) => void
  dismissToast: (id: number) => void
  bump: () => void
  /** Replace the whole document (restore / new project) and clear the history. */
  loadDoc: (doc: Doc) => void
}

const MAX_HISTORY = 80
const MAX_MASK_SNAPSHOTS = 14
let toastId = 0

function referenced(docs: Doc[]) {
  const masks = new Set<number>()
  const images = new Set<string>()
  for (const d of docs) {
    masks.add(d.subject.maskId)
    masks.add(d.subject.aiMaskId)
    if (d.background.occlusionId) masks.add(d.background.occlusionId)
    if (d.subject.assetId) images.add(d.subject.assetId)
    if (d.background.assetId) images.add(d.background.assetId)
  }
  return { masks, images }
}

/** Keep memory bounded: drop the oldest undo steps when too many mask snapshots exist. */
function trim(past: Doc[], doc: Doc, future: Doc[]): Doc[] {
  let p = past.length > MAX_HISTORY ? past.slice(past.length - MAX_HISTORY) : past
  let refs = referenced([...p, doc, ...future])
  while (refs.masks.size > MAX_MASK_SNAPSHOTS && p.length > 0) {
    p = p.slice(Math.max(1, Math.floor(p.length / 4)))
    refs = referenced([...p, doc, ...future])
  }
  if (maskCount() > refs.masks.size) pruneMasks(refs.masks)
  pruneImages(refs.images)
  return p
}

export const useEditor = create<EditorState>((set, get) => ({
  doc: defaultDoc(),
  past: [],
  future: [],
  coalesceKey: null,
  coalesceAt: 0,

  tool: 'move',
  brush: { mode: 'erase', size: 40, hardness: 70 },
  compare: false,
  zoom: 1,
  busy: null,
  renderTick: 0,
  toasts: [],
  health: null,
  healthError: null,
  crop: null,
  cropAspect: null,
  rightTab: 'match',
  adjustTarget: 'subject',
  model: 'isnet-general-use',
  alphaMatting: false,
  postProcess: false,
  autoAlign: true,
  showHorizon: true,
  faceDialog: false,
  bodyHint: false,
  photoChoice: false,
  frameQueue: [],
  aiState: null,
  cut: { shape: 'lasso', op: 'new', tolerance: 25, contiguous: true },
  cutPoly: null,
  selRev: 0,
  healShape: 'brush',
  videoDialog: false,
  videoFile: null,

  update: (recipe, key) => {
    const s = get()
    const next = structuredClone(s.doc)
    recipe(next)
    const now = performance.now()
    const merge = !!key && key === s.coalesceKey && now - s.coalesceAt < 1000
    const past = merge ? s.past : trim([...s.past, s.doc], next, [])
    set({ doc: next, past, future: [], coalesceKey: key ?? null, coalesceAt: now })
  },

  undo: () => {
    const s = get()
    if (!s.past.length) return
    const prev = s.past[s.past.length - 1]
    set({ doc: prev, past: s.past.slice(0, -1), future: [s.doc, ...s.future], coalesceKey: null })
  },

  redo: () => {
    const s = get()
    if (!s.future.length) return
    const [next, ...rest] = s.future
    set({ doc: next, past: [...s.past, s.doc], future: rest, coalesceKey: null })
  },

  setUI: (partial) => set(partial),

  toast: (text, kind = 'info') => {
    const id = ++toastId
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, text }] }))
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 8000 : 4000)
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  bump: () => set((s) => ({ renderTick: s.renderTick + 1 })),

  loadDoc: (doc) => set({ doc, past: [], future: [], coalesceKey: null, tool: 'move', crop: null }),
}))
