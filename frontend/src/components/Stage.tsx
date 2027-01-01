import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Check, Crop, Eraser, Image as ImageIcon, ImagePlus, Lasso, Layers, Loader2, Paintbrush, Pentagon, Plus, Scissors,
  SquareDashed, Trash2, Undo2, Upload, UserRound, Wand2, WandSparkles, X,
} from 'lucide-react'
import {
  applyCrop,
  cancelRemoval,
  cutSelection,
  deselect,
  finishPolygon,
  invertSel,
  selectByColour,
  selectByOutline,
  startCutting,
  restoreLastProject,
  importImage,
  addNextFrame,
  keepPhotoAsIs,
  keepPhotoAsScene,
  loadSubject,
  mergeIntoPicture,
  previewRenderer,
  previewState,
  removePaintedObjects,
  removeSubject,
  runBackgroundRemoval,
  standAt,
} from '../actions'
import { cloneMask, getImage } from '../lib/assets'
import { paintMask } from '../lib/brush'
import { pointInPolygon, subjectCorners } from '../lib/geometry'
import { clearHeal, fillHeal, hasHealPaint, healMask, paintHeal } from '../lib/healmask'
import { beginOcclusionStroke, paintOcclusion } from '../lib/occlusion'
import { savedInfo } from '../lib/persist'
import { drawSelectionOverlay, getSelection, type Pt, type SelOp } from '../lib/selection'
import { applyPerspective, feetPoint, horizonY, isCutAtBottom, placeOnGround, setHorizonY } from '../lib/perspective'
import { FACE_TO_BODY } from '../features'
import { useEditor } from '../store'
import type { CropRect, CutShape } from '../types'
import { CameraButton } from './CameraCapture'
import { VideoButton } from './VideoFrames'
import { DropZone, FileButton } from './ui'

type Drag =
  | { mode: 'subject'; px: number; py: number; x0: number; y0: number; feet: [number, number] | null; key: string }
  | { mode: 'background'; px: number; py: number; x0: number; y0: number; key: string }
  | { mode: 'scale'; cx: number; cy: number; dist0: number; scale0: number; key: string }
  | { mode: 'rotate'; cx: number; cy: number; ang0: number; rot0: number; key: string }
  | { mode: 'brush'; maskId: number; last: { x: number; y: number } }
  | { mode: 'crop'; handle: string; px: number; py: number; start: CropRect }
  | { mode: 'horizon'; key: string }
  | { mode: 'heal'; last: { x: number; y: number } }
  | { mode: 'front'; maskId: number; last: { x: number; y: number } }
  | { mode: 'lasso'; pts: Pt[]; op: SelOp; heal: boolean; erase: boolean }
  | { mode: 'box'; start: Pt; end: Pt; op: SelOp }

let dragCounter = 0

const boxPoints = (a: Pt, b: Pt): Pt[] => [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]

const CUT_SHAPES: { shape: CutShape; label: string; title: string; Icon: typeof Lasso }[] = [
  { shape: 'lasso', label: 'Lasso', title: 'Draw around a part, freehand', Icon: Lasso },
  { shape: 'polygon', label: 'Polygon', title: 'Click corner after corner; click the first one (or double-click, Enter) to close', Icon: Pentagon },
  { shape: 'box', label: 'Box', title: 'Drag a rectangle', Icon: SquareDashed },
  { shape: 'wand', label: 'Magic wand', title: 'Click a colour: selects the area of that colour (sky, wall, floor...)', Icon: WandSparkles },
]

const ASPECTS: { label: string; value: number | null | 'orig' }[] = [
  { label: 'Free', value: null },
  { label: 'Original', value: 'orig' },
  { label: '1:1', value: 1 },
  { label: '4:5', value: 4 / 5 },
  { label: '3:2', value: 3 / 2 },
  { label: '2:3', value: 2 / 3 },
  { label: '16:9', value: 16 / 9 },
  { label: '9:16', value: 9 / 16 },
]

function fitAspect(W: number, H: number, aspect: number): CropRect {
  let w = W
  let h = W / aspect
  if (h > H) {
    h = H
    w = H * aspect
  }
  return { x: (W - w) / 2, y: (H - h) / 2, w, h }
}

function resizeCrop(start: CropRect, handle: string, dx: number, dy: number, aspect: number | null, W: number, H: number): CropRect {
  if (handle === 'move') {
    return {
      ...start,
      x: Math.min(Math.max(0, start.x + dx), W - start.w),
      y: Math.min(Math.max(0, start.y + dy), H - start.h),
    }
  }
  let { x, y, w, h } = start
  if (handle.includes('w')) {
    x = start.x + dx
    w = start.w - dx
  }
  if (handle.includes('e')) w = start.w + dx
  if (handle.includes('n')) {
    y = start.y + dy
    h = start.h - dy
  }
  if (handle.includes('s')) h = start.h + dy
  const min = 16
  if (w < min) {
    if (handle.includes('w')) x -= min - w
    w = min
  }
  if (h < min) {
    if (handle.includes('n')) y -= min - h
    h = min
  }
  if (aspect) {
    if (handle === 'n' || handle === 's') {
      const nw = h * aspect
      x += (w - nw) / 2
      w = nw
    } else if (handle === 'e' || handle === 'w') {
      const nh = w / aspect
      y += (h - nh) / 2
      h = nh
    } else {
      const nh = w / aspect
      if (handle.includes('n')) y += h - nh
      h = nh
    }
  }
  // keep inside the canvas
  if (x < 0) {
    w += x
    x = 0
  }
  if (y < 0) {
    h += y
    y = 0
  }
  w = Math.min(w, W - x)
  h = Math.min(h, H - y)
  if (aspect) {
    if (w / h > aspect) w = h * aspect
    else h = w / aspect
  }
  return { x, y, w: Math.max(min, w), h: Math.max(min, h) }
}

export function Stage() {
  const doc = useEditor((s) => s.doc)
  const tick = useEditor((s) => s.renderTick)
  const tool = useEditor((s) => s.tool)
  const compare = useEditor((s) => s.compare)
  const zoom = useEditor((s) => s.zoom)
  const brush = useEditor((s) => s.brush)
  const crop = useEditor((s) => s.crop)
  const cropAspect = useEditor((s) => s.cropAspect)
  const busy = useEditor((s) => s.busy)
  const health = useEditor((s) => s.health)
  const aiState = useEditor((s) => s.aiState)
  const photoChoice = useEditor((s) => s.photoChoice)
  const waiting = useEditor((s) => s.frameQueue.length)
  const update = useEditor((s) => s.update)
  const setUI = useEditor((s) => s.setUI)
  const bump = useEditor((s) => s.bump)
  const showHorizon = useEditor((s) => s.showHorizon)
  const cut = useEditor((s) => s.cut)
  const cutPoly = useEditor((s) => s.cutPoly)
  const selRev = useEditor((s) => s.selRev)
  const healShape = useEditor((s) => s.healShape)

  const viewportRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const selCanvasRef = useRef<HTMLCanvasElement>(null)
  const [outline, setOutline] = useState<Pt[] | null>(null)
  const drag = useRef<Drag | null>(null)
  const [vp, setVp] = useState({ w: 900, h: 640 })
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null)
  const [renderMs, setRenderMs] = useState(0)
  const [aspectIdx, setAspectIdx] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [healErase, setHealErase] = useState(false)
  const [saved, setSaved] = useState<{ savedAt: number } | null>(null)

  useLayoutEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setVp({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Ctrl + wheel = zoom (needs a non-passive listener)
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const z = useEditor.getState().zoom
      setUI({ zoom: Math.min(8, Math.max(0.1, z * (e.deltaY < 0 ? 1.12 : 1 / 1.12))) })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [setUI])

  const fit = Math.max(0.01, Math.min((vp.w - 56) / doc.width, (vp.h - 56) / doc.height))
  const disp = fit * zoom // css px per document px
  const cssW = Math.max(1, Math.round(doc.width * disp))
  const cssH = Math.max(1, Math.round(doc.height * disp))
  const dpr = window.devicePixelRatio || 1
  const renderScale = Math.min(1, Math.ceil(disp * dpr * 8) / 8)
  const src = getImage(doc.subject.assetId)
  const hasSubject = !!src
  const hasPicture = doc.background.kind === 'image' && !!getImage(doc.background.assetId)
  // what "Continue your last project" restores: read again whenever the start screen shows
  const startScreen = !hasSubject && !hasPicture
  useEffect(() => {
    if (startScreen) savedInfo().then(setSaved)
  }, [startScreen])
  // "Add a person or thing" card: hidden with its X until the picture changes
  const addKey = `${doc.subject.assetId}|${doc.background.assetId}`
  const [addHiddenFor, setAddHiddenFor] = useState<string | null>(null)
  const addHidden = addHiddenFor === addKey

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const c = canvasRef.current
      if (!c) return
      try {
        const t0 = performance.now()
        const healing = tool === 'heal'
        const out = previewRenderer.render(doc, {
          scale: renderScale,
          before: compare,
          ghost: tool === 'brush' || tool === 'cut',
          hideSubject: healing,
          healMask: healing ? healMask(doc.background.assetId) : null,
          occlusionOverlay: tool === 'front',
        })
        previewState.scale = renderScale
        if (c.width !== out.width || c.height !== out.height) {
          c.width = out.width
          c.height = out.height
        }
        const ctx = c.getContext('2d')!
        ctx.clearRect(0, 0, c.width, c.height)
        ctx.drawImage(out, 0, 0)
        setRenderMs(Math.round(performance.now() - t0))
      } catch (e) {
        console.error(e)
        useEditor.getState().toast(`Render error: ${(e as Error).message}`, 'error')
      }
    })
    return () => cancelAnimationFrame(id)
  }, [doc, tick, renderScale, compare, tool])

  // "Select & cut": the selection, tinted blue, over the picture
  useEffect(() => {
    const c = selCanvasRef.current
    if (!c) return
    const w = Math.round(cssW * dpr)
    const h = Math.round(cssH * dpr)
    if (c.width !== w || c.height !== h) {
      c.width = w
      c.height = h
    }
    drawSelectionOverlay(c, doc.subject, w / doc.width)
  }, [doc.subject, doc.width, selRev, cssW, cssH, dpr, tool])
  const selected = tool === 'cut' && !!getSelection(doc.subject.assetId)

  const toDoc = (e: { clientX: number; clientY: number }) => {
    const r = svgRef.current!.getBoundingClientRect()
    return { x: (e.clientX - r.left) / disp, y: (e.clientY - r.top) / disp }
  }

  const corners = src ? subjectCorners(doc.subject, src.width, src.height) : null
  const center = corners
    ? { x: corners.reduce((a, p) => a + p[0], 0) / 4, y: corners.reduce((a, p) => a + p[1], 0) / 4 }
    : null
  let rotHandle: { x: number; y: number; mx: number; my: number } | null = null
  if (corners && center) {
    const mx = (corners[0][0] + corners[1][0]) / 2
    const my = (corners[0][1] + corners[1][1]) / 2
    const len = Math.hypot(mx - center.x, my - center.y) || 1
    const off = 30 / disp
    rotHandle = { x: mx + ((mx - center.x) / len) * off, y: my + ((my - center.y) / len) * off, mx, my }
  }

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return
    const p = toDoc(e)
    const target = e.target as SVGElement
    const handle = target.dataset?.handle
    const key = `drag-${++dragCounter}`
    const s = doc.subject

    if (tool === 'crop' && crop) {
      drag.current = { mode: 'crop', handle: handle ?? 'move', px: p.x, py: p.y, start: { ...crop } }
    } else if (tool === 'heal' && healShape === 'lasso') {
      const img = getImage(doc.background.assetId)
      if (!img || doc.background.kind !== 'image') return
      drag.current = { mode: 'lasso', pts: [p], op: 'new', heal: true, erase: healErase || e.altKey }
      setOutline([p])
    } else if (tool === 'cut') {
      if (!src) return
      const op: SelOp = e.shiftKey ? 'add' : e.altKey ? 'subtract' : cut.op
      if (cut.shape === 'wand') {
        selectByColour(p, op)
        return
      }
      if (cut.shape === 'polygon') {
        const pts = cutPoly ?? []
        const first = pts[0]
        const last = pts[pts.length - 1]
        if (first && pts.length >= 3 && Math.hypot(p.x - first.x, p.y - first.y) * disp < 10) finishPolygon(op)
        else if (!last || Math.hypot(p.x - last.x, p.y - last.y) * disp >= 3) setUI({ cutPoly: [...pts, p] })
        return
      }
      drag.current = cut.shape === 'box' ? { mode: 'box', start: p, end: p, op } : { mode: 'lasso', pts: [p], op, heal: false, erase: false }
      setOutline([p])
    } else if (tool === 'heal') {
      const img = getImage(doc.background.assetId)
      if (!img || doc.background.kind !== 'image') return
      paintHeal(doc.background, img, null, p, brush.size / 2 / disp, healErase || e.altKey)
      bump()
      drag.current = { mode: 'heal', last: p }
    } else if (tool === 'front') {
      const img = getImage(doc.background.assetId)
      if (!img || doc.background.kind !== 'image') return
      const maskId = beginOcclusionStroke(doc.background.occlusionId, img)
      update((d) => {
        d.background.occlusionId = maskId
      }, key)
      paintOcclusion(maskId, doc.background, img, null, p, brush.size / 2 / disp, brush.hardness, healErase || e.altKey)
      bump()
      drag.current = { mode: 'front', maskId, last: p }
    } else if (handle === 'horizon' && !(corners && s.visible && pointInPolygon(p.x, p.y, corners))) {
      drag.current = { mode: 'horizon', key }
    } else if (tool === 'brush') {
      if (!src) return
      const maskId = cloneMask(s.maskId)
      update((d) => {
        d.subject.maskId = maskId
      }, key)
      paintMask(maskId, s, null, p, brush.size / 2 / disp, brush.hardness, brush.mode)
      bump()
      drag.current = { mode: 'brush', maskId, last: p }
    } else if (handle === 'scale' && center) {
      drag.current = {
        mode: 'scale', cx: s.x, cy: s.y, dist0: Math.max(1, Math.hypot(p.x - s.x, p.y - s.y)), scale0: s.scale, key,
      }
    } else if (handle === 'rotate') {
      drag.current = {
        mode: 'rotate', cx: s.x, cy: s.y, ang0: (Math.atan2(p.y - s.y, p.x - s.x) * 180) / Math.PI, rot0: s.rotation, key,
      }
    } else if (corners && s.visible && pointInPolygon(p.x, p.y, corners)) {
      drag.current = { mode: 'subject', px: p.x, py: p.y, x0: s.x, y0: s.y, feet: feetPoint(doc), key }
    } else if (doc.background.kind === 'image') {
      drag.current = { mode: 'background', px: p.x, py: p.y, x0: doc.background.x, y0: doc.background.y, key }
    } else return
    setDragging(true)
    svgRef.current?.setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const p = toDoc(e)
    if (tool === 'brush' || tool === 'heal' || tool === 'front' || tool === 'cut') setCursor(p)
    const d0 = drag.current
    if (!d0) return
    switch (d0.mode) {
      case 'subject': {
        const dx = p.x - d0.px
        const dy = p.y - d0.py
        update((d) => {
          // Plain move by default. With "size follows the ground" on, the feet follow the
          // pointer and the size is set from the horizon (hold Shift to keep the size).
          const perspective =
            d.scene.resizeOnDrag && !e.shiftKey && d0.feet && d.subject.rotation === 0 && !isCutAtBottom(d)
          if (perspective && d0.feet && placeOnGround(d, d0.feet[0] + dx, d0.feet[1] + dy)) return
          d.subject.x = d0.x0 + dx
          d.subject.y = d0.y0 + dy
        }, d0.key)
        break
      }
      case 'horizon':
        update((d) => {
          setHorizonY(d, p.y)
          applyPerspective(d)
        }, d0.key)
        break
      case 'front': {
        const img = getImage(doc.background.assetId)
        if (img) paintOcclusion(d0.maskId, doc.background, img, d0.last, p, brush.size / 2 / disp, brush.hardness, healErase || e.altKey)
        d0.last = p
        bump()
        break
      }
      case 'heal': {
        const img = getImage(doc.background.assetId)
        if (img) paintHeal(doc.background, img, d0.last, p, brush.size / 2 / disp, healErase || e.altKey)
        d0.last = p
        bump()
        break
      }
      case 'background':
        update((d) => {
          d.background.x = d0.x0 + (p.x - d0.px)
          d.background.y = d0.y0 + (p.y - d0.py)
        }, d0.key)
        break
      case 'scale': {
        const dist = Math.hypot(p.x - d0.cx, p.y - d0.cy)
        update((d) => {
          d.subject.scale = Math.min(50, Math.max(0.01, (d0.scale0 * dist) / d0.dist0))
        }, d0.key)
        break
      }
      case 'rotate': {
        const ang = (Math.atan2(p.y - d0.cy, p.x - d0.cx) * 180) / Math.PI
        let r = d0.rot0 + ang - d0.ang0
        if (e.shiftKey) r = Math.round(r / 15) * 15
        r = ((((r + 180) % 360) + 360) % 360) - 180
        update((d) => {
          d.subject.rotation = Math.round(r * 10) / 10
        }, d0.key)
        break
      }
      case 'lasso': {
        const last = d0.pts[d0.pts.length - 1]
        if (Math.hypot(p.x - last.x, p.y - last.y) * disp >= 2) {
          d0.pts.push(p)
          setOutline([...d0.pts])
        }
        break
      }
      case 'box':
        d0.end = p
        setOutline(boxPoints(d0.start, p))
        break
      case 'brush':
        paintMask(d0.maskId, doc.subject, d0.last, p, brush.size / 2 / disp, brush.hardness, brush.mode)
        d0.last = p
        bump()
        break
      case 'crop': {
        const aspect = cropAspect
        setUI({ crop: resizeCrop(d0.start, d0.handle, p.x - d0.px, p.y - d0.py, aspect, doc.width, doc.height) })
        break
      }
    }
  }

  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    const d0 = drag.current
    if (d0 && (d0.mode === 'lasso' || d0.mode === 'box')) {
      const pts = d0.mode === 'box' ? boxPoints(d0.start, d0.end) : d0.pts
      const xs = pts.map((q) => q.x)
      const ys = pts.map((q) => q.y)
      const tiny = (Math.max(...xs) - Math.min(...xs)) * disp < 4 && (Math.max(...ys) - Math.min(...ys)) * disp < 4
      if (d0.mode === 'lasso' && d0.heal) {
        const img = getImage(doc.background.assetId)
        if (img && !tiny) fillHeal(doc.background, img, pts, d0.erase)
        bump()
      } else if (tiny) {
        if (d0.op === 'new') deselect() // a click beside the selection clears it
      } else selectByOutline(pts, d0.op)
      setOutline(null)
    }
    drag.current = null
    setDragging(false)
    if (svgRef.current?.hasPointerCapture(e.pointerId)) svgRef.current.releasePointerCapture(e.pointerId)
  }

  const onDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (tool === 'cut' && cutPoly) {
      finishPolygon(e.shiftKey ? 'add' : e.altKey ? 'subtract' : undefined)
      return
    }
    if (tool !== 'move' || !src) return
    const target = e.target as SVGElement
    if (target.dataset?.handle) return
    const p = toDoc(e)
    if (corners && pointInPolygon(p.x, p.y, corners)) return
    standAt(p.x, p.y)
  }

  const hy = horizonY(doc)
  const healing = tool === 'heal'
  const healPainted = healing && hasHealPaint(doc.background.assetId)

  let cursorStyle = 'default'
  if (tool === 'brush' || tool === 'heal' || tool === 'front') cursorStyle = 'none'
  if (tool === 'cut' || (tool === 'heal' && healShape === 'lasso')) cursorStyle = 'crosshair'
  else if (tool === 'move') cursorStyle = dragging ? 'grabbing' : 'grab'

  const hs = 10 / disp // handle size in document px
  const cropHandles: [string, number, number][] = crop
    ? [
        ['nw', crop.x, crop.y], ['n', crop.x + crop.w / 2, crop.y], ['ne', crop.x + crop.w, crop.y],
        ['e', crop.x + crop.w, crop.y + crop.h / 2], ['se', crop.x + crop.w, crop.y + crop.h],
        ['s', crop.x + crop.w / 2, crop.y + crop.h], ['sw', crop.x, crop.y + crop.h], ['w', crop.x, crop.y + crop.h / 2],
      ]
    : []

  return (
    <main className="stage">
      <div
        className="viewport"
        ref={viewportRef}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          importImage(e.dataTransfer, 'auto')
        }}
      >
        <div className="canvas-wrap" style={{ width: cssW, height: cssH }}>
          <canvas ref={canvasRef} className="main-canvas" style={{ width: cssW, height: cssH }} />
          {tool === 'cut' && <canvas ref={selCanvasRef} className="sel-canvas" style={{ width: cssW, height: cssH }} />}
          {(hasSubject || doc.background.kind === 'image') && (
            <svg
              ref={svgRef}
              className="overlay"
              viewBox={`0 0 ${doc.width} ${doc.height}`}
              width={cssW}
              height={cssH}
              style={{ cursor: cursorStyle }}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onPointerLeave={() => setCursor(null)}
              onDoubleClick={onDoubleClick}
            >
              {tool === 'move' && showHorizon && hy !== null && !compare && (
                <g className="horizon">
                  <line x1={0} y1={hy} x2={doc.width} y2={hy} className="horizon-line" />
                  <rect
                    x={0}
                    y={hy - 10 / disp}
                    width={86 / disp}
                    height={20 / disp}
                    rx={10 / disp}
                    className="horizon-handle"
                    data-handle="horizon"
                  >
                    <title>Horizon = camera eye level. Drag this tab up or down to adjust it.</title>
                  </rect>
                  <text x={10 / disp} y={hy + 4 / disp} className="horizon-label" style={{ fontSize: 11 / disp }}>
                    ↕ horizon
                  </text>
                </g>
              )}
              {tool === 'move' && corners && doc.subject.visible && !compare && (
                <g className="handles">
                  <polygon points={corners.map((p) => p.join(',')).join(' ')} className="sel-outline" />
                  {rotHandle && (
                    <>
                      <line x1={rotHandle.mx} y1={rotHandle.my} x2={rotHandle.x} y2={rotHandle.y} className="sel-outline" />
                      <circle cx={rotHandle.x} cy={rotHandle.y} r={hs * 0.7} className="handle rotate" data-handle="rotate">
                        <title>Drag to rotate (Shift = 15° steps)</title>
                      </circle>
                    </>
                  )}
                  {corners.map(([x, y], i) => (
                    <rect
                      key={i}
                      x={x - hs / 2}
                      y={y - hs / 2}
                      width={hs}
                      height={hs}
                      className="handle"
                      data-handle="scale"
                    >
                      <title>Drag to resize</title>
                    </rect>
                  ))}
                </g>
              )}
              {tool === 'brush' && cursor && (
                <g className="brush-cursor">
                  <circle cx={cursor.x} cy={cursor.y} r={brush.size / 2 / disp} className="outer" />
                  <circle
                    cx={cursor.x}
                    cy={cursor.y}
                    r={((brush.size / 2) * brush.hardness) / 100 / disp}
                    className={`inner ${brush.mode}`}
                  />
                </g>
              )}
              {tool === 'front' && cursor && (
                <g className="brush-cursor">
                  <circle cx={cursor.x} cy={cursor.y} r={brush.size / 2 / disp} className="outer" />
                  <circle
                    cx={cursor.x}
                    cy={cursor.y}
                    r={((brush.size / 2) * brush.hardness) / 100 / disp}
                    className={`inner ${healErase ? 'erase' : 'front'}`}
                  />
                </g>
              )}
              {tool === 'heal' && healShape === 'brush' && cursor && (
                <g className="brush-cursor">
                  <circle cx={cursor.x} cy={cursor.y} r={brush.size / 2 / disp} className="outer" />
                  <circle cx={cursor.x} cy={cursor.y} r={brush.size / 2 / disp} className={`inner ${healErase ? 'restore' : 'erase'}`} />
                </g>
              )}
              {outline && outline.length > 1 && (
                <polygon points={outline.map((q) => `${q.x},${q.y}`).join(' ')} className={`cut-path ${tool === 'heal' ? 'heal' : ''}`} />
              )}
              {tool === 'cut' && cutPoly && (
                <g>
                  <polyline
                    points={[...cutPoly, ...(cursor ? [cursor] : [])].map((q) => `${q.x},${q.y}`).join(' ')}
                    className="cut-path open"
                  />
                  {cutPoly.map((q, i) => (
                    <circle key={i} cx={q.x} cy={q.y} r={(i === 0 ? 5 : 3.5) / disp} className={`cut-dot ${i === 0 ? 'first' : ''}`} />
                  ))}
                </g>
              )}
              {tool === 'crop' && crop && (
                <g className="crop">
                  <path
                    className="crop-shade"
                    fillRule="evenodd"
                    d={`M0 0H${doc.width}V${doc.height}H0Z M${crop.x} ${crop.y}h${crop.w}v${crop.h}h${-crop.w}Z`}
                  />
                  <rect x={crop.x} y={crop.y} width={crop.w} height={crop.h} className="crop-rect" data-handle="move" />
                  {[1, 2].map((i) => (
                    <g key={i} className="crop-grid">
                      <line x1={crop.x + (crop.w * i) / 3} y1={crop.y} x2={crop.x + (crop.w * i) / 3} y2={crop.y + crop.h} />
                      <line x1={crop.x} y1={crop.y + (crop.h * i) / 3} x2={crop.x + crop.w} y2={crop.y + (crop.h * i) / 3} />
                    </g>
                  ))}
                  {cropHandles.map(([h, x, y]) => (
                    <rect key={h} x={x - hs / 2} y={y - hs / 2} width={hs} height={hs} className="handle" data-handle={h} />
                  ))}
                </g>
              )}
            </svg>
          )}
        </div>

        {!hasSubject && !hasPicture && !busy && tool !== 'heal' && tool !== 'front' && (
          <div className="empty-state">
            <h2>Put anyone, anywhere.</h2>
            <p>Upload a photo, then choose: cut out the person or thing and put it in a new place, or keep the whole picture and add things into it.</p>
            <DropZone
              title="Drop your photo or video here, or click to browse"
              subtitle="JPG, PNG, WebP or AVIF. Videos (MP4, WebM) open a window to pick frames. Also drag a picture from a web page, or paste with Ctrl+V."
              accept="image/*,video/*"
              onFile={(f) => loadSubject(f)}
              onDropData={(dt) => importImage(dt, 'subject')}
            />
            <div className="empty-actions">
              <CameraButton mode="body" label="Take a photo with the camera" onCapture={(b) => loadSubject(b)} />
              <VideoButton />
              {FACE_TO_BODY && (
                <button className="btn" onClick={() => setUI({ faceDialog: true })}>
                  <UserRound size={14} /> Only have a face? Create a full body
                </button>
              )}
            </div>
            {saved && (
              <button className="btn primary restore-btn" onClick={() => restoreLastProject()}>
                Continue your last project (saved {new Date(saved.savedAt).toLocaleString()})
              </button>
            )}
          </div>
        )}
      </div>

      {photoChoice && hasSubject && !busy && tool === 'move' && (
        <div className="choice-card" role="dialog" aria-label="What to do with this picture">
          <button className="icon-btn choice-close" onClick={() => setUI({ photoChoice: false })}
            title={hasPicture ? 'Keep it as it is' : 'Decide later (Remove background is in the left panel)'}>
            <X size={14} />
          </button>
          <b className="choice-title">What should happen to this picture?</b>
          <div className="choice-buttons">
            <button className="choice-btn primary" disabled={!health} onClick={() => runBackgroundRemoval()}>
              <Scissors size={20} />
              <span>
                <b>Remove its background</b>
                <small>{hasPicture ? 'Cut out the person or thing and put it into your scene' : 'Keep only the person or thing, then pick a new background'}</small>
              </span>
            </button>
            <button
              className="choice-btn"
              onClick={() => {
                if (hasPicture) keepPhotoAsIs()
                startCutting('lasso')
              }}
            >
              <Lasso size={20} />
              <span>
                <b>Cut it out myself</b>
                <small>Draw around the parts to keep or to remove: you decide what is background</small>
              </span>
            </button>
            {hasPicture ? (
              <>
                <button className="choice-btn" onClick={() => keepPhotoAsIs()}>
                  <ImageIcon size={20} />
                  <span>
                    <b>Keep it as it is</b>
                    <small>Put the whole picture into the scene, like a photo on a wall</small>
                  </span>
                </button>
                <button className="choice-btn" onClick={() => keepPhotoAsScene()}>
                  <Layers size={20} />
                  <span>
                    <b>Use it as the background</b>
                    <small>Replace the scene with this picture</small>
                  </span>
                </button>
              </>
            ) : (
              <button className="choice-btn" onClick={() => keepPhotoAsScene()}>
                <ImagePlus size={20} />
                <span>
                  <b>Keep the whole picture</b>
                  <small>Use it as the scene and add people or things into it</small>
                </span>
              </button>
            )}
          </div>
          {!health && (
            <span className="muted small">
              {aiState === 'starting' ? 'The AI is still starting: Remove its background turns on in a moment.' : 'Removing a background needs the AI backend (start.bat).'}
            </span>
          )}
        </div>
      )}

      {!hasSubject && hasPicture && !busy && tool === 'move' && !addHidden && (
        <div className="choice-card add-card">
          <button className="icon-btn choice-close" onClick={() => setAddHiddenFor(addKey)} title="Hide">
            <X size={14} />
          </button>
          <b className="choice-title">Add a person or thing into this picture</b>
          <div className="choice-row">
            {waiting > 0 && (
              <button className="btn primary" onClick={() => addNextFrame()}>
                <Plus size={14} /> Add the next video frame ({waiting} waiting)
              </button>
            )}
            <FileButton className={waiting > 0 ? 'btn' : 'btn primary'} accept="image/*,video/*" onFile={(f) => loadSubject(f)}>
              <Upload size={14} /> Upload a picture
            </FileButton>
            <CameraButton mode="body" label="Camera" onCapture={(b) => loadSubject(b)} />
            <VideoButton label="From a video" backLabel="From your video" />
            {FACE_TO_BODY && (
              <button className="btn" onClick={() => setUI({ faceDialog: true })}>
                <UserRound size={14} /> Face → full body
              </button>
            )}
          </div>
          <span className="muted small">You can also drop or paste a picture here.</span>
        </div>
      )}

      {hasSubject && !photoChoice && !busy && tool === 'move' && !compare && (
        <div className="floating-bar subject-bar">
          {waiting > 0 && (
            <>
              <button className="btn primary" onClick={() => addNextFrame()}
                title="Fixes this one into the picture and opens the next ticked video frame">
                <Plus size={14} /> Place it & add the next frame ({waiting} waiting)
              </button>
              <button className="icon-btn" onClick={() => setUI({ frameQueue: [] })} title={`Forget the ${waiting} waiting frame${waiting > 1 ? 's' : ''}`}>
                <X size={14} />
              </button>
            </>
          )}
          {hasPicture && !waiting && (
            <button className="btn" onClick={() => mergeIntoPicture()}
              title="Fixes this person / thing into the picture, so you can add another one">
              <Plus size={14} /> Add another person or thing
            </button>
          )}
          <button className="btn" onClick={() => removeSubject()} title="Delete this picture from the canvas (Delete key)">
            <Trash2 size={14} /> Delete picture
          </button>
        </div>
      )}

      {tool === 'crop' && crop && (
        <div className="floating-bar">
          <span>Crop</span>
          <select
            value={aspectIdx}
            onChange={(e) => {
              setAspectIdx(Number(e.target.value))
              const a = ASPECTS[Number(e.target.value)]
              const value = a.value === 'orig' ? doc.width / doc.height : a.value
              setUI({ cropAspect: value, crop: value ? fitAspect(doc.width, doc.height, value) : crop })
            }}
          >
            {ASPECTS.map((a, i) => (
              <option key={a.label} value={i}>
                {a.label}
              </option>
            ))}
          </select>
          <code>
            {Math.round(crop.w)} x {Math.round(crop.h)}
          </code>
          <button className="btn primary small" onClick={() => applyCrop(crop)}>
            <Check size={14} /> Apply
          </button>
          <button className="btn small" onClick={() => setUI({ tool: 'move', crop: null })}>
            <X size={14} /> Cancel
          </button>
        </div>
      )}

      {healing && (
        <div className="floating-bar heal-bar">
          <span className="dot erase" />
          <span>{healShape === 'lasso' ? 'Draw around anything to remove' : 'Paint over anything to remove'}</span>
          <button
            className={`btn small ${!healErase && healShape === 'brush' ? 'active' : ''}`}
            onClick={() => {
              setHealErase(false)
              setUI({ healShape: 'brush' })
            }}
            title="Paint over things (mark to remove)"
          >
            <Paintbrush size={13} />
          </button>
          <button
            className={`btn small ${!healErase && healShape === 'lasso' ? 'active' : ''}`}
            onClick={() => {
              setHealErase(false)
              setUI({ healShape: 'lasso' })
            }}
            title="Draw around things (mark everything inside)"
          >
            <Lasso size={13} />
          </button>
          <button className={`btn small ${healErase ? 'active' : ''}`} onClick={() => setHealErase(true)} title="Unmark (Alt + drag)">
            <Eraser size={13} />
          </button>
          <input
            type="range"
            min={6}
            max={300}
            value={brush.size}
            title="Brush size ([ and ])"
            style={{ width: 90, ['--lo' as string]: '0%', ['--hi' as string]: `${((brush.size - 6) / 294) * 100}%` }}
            onChange={(e) => setUI({ brush: { ...brush, size: Number(e.target.value) } })}
          />
          <button className="btn primary small" disabled={!healPainted} onClick={() => removePaintedObjects()}>
            <Wand2 size={13} /> Remove
          </button>
          <button
            className="btn small"
            disabled={!healPainted}
            title="Clear the paint"
            onClick={() => {
              clearHeal()
              bump()
            }}
          >
            <Trash2 size={13} />
          </button>
          <button className="btn small" onClick={() => setUI({ tool: 'move' })}>
            <Check size={13} /> Done
          </button>
        </div>
      )}

      {tool === 'front' && (
        <div className="floating-bar heal-bar">
          <Layers size={14} />
          <span>Paint what should be in front of the subject</span>
          <button className={`btn small ${healErase ? '' : 'active'}`} onClick={() => setHealErase(false)} title="Paint (bring in front)">
            <Paintbrush size={13} />
          </button>
          <button className={`btn small ${healErase ? 'active' : ''}`} onClick={() => setHealErase(true)} title="Unpaint (Alt + drag)">
            <Eraser size={13} />
          </button>
          <input
            type="range"
            min={4}
            max={300}
            value={brush.size}
            title="Brush size ([ and ])"
            style={{ width: 80, ['--lo' as string]: '0%', ['--hi' as string]: `${((brush.size - 4) / 296) * 100}%` }}
            onChange={(e) => setUI({ brush: { ...brush, size: Number(e.target.value) } })}
          />
          <button
            className="btn small"
            disabled={!doc.background.occlusionId}
            title="Remove all in-front painting"
            onClick={() =>
              update((d) => {
                d.background.occlusionId = null
              })
            }
          >
            <Trash2 size={13} />
          </button>
          <button className="btn small" onClick={() => setUI({ tool: 'move' })}>
            <Check size={13} /> Done
          </button>
        </div>
      )}

      {tool === 'cut' && hasSubject && (
        <div className="floating-bar cut-bar">
          <div className="cut-hint">
            {cut.shape === 'wand'
              ? 'Click a colour to select that area.'
              : cut.shape === 'polygon'
                ? 'Click corner after corner, then click the first corner to close.'
                : cut.shape === 'box'
                  ? 'Drag a box over a part.'
                  : 'Draw around a part.'}{' '}
            Shift = add more, Alt = take away. Then Delete cuts it away.
          </div>
          <div className="cut-row">
            {CUT_SHAPES.map(({ shape, label, title, Icon }) => (
              <button
                key={shape}
                className={`btn small ${cut.shape === shape ? 'active' : ''}`}
                title={title}
                onClick={() => setUI({ cut: { ...cut, shape }, cutPoly: null })}
              >
                <Icon size={13} /> {label}
              </button>
            ))}
            {cut.shape === 'wand' && (
              <>
                <input
                  type="range"
                  min={2}
                  max={80}
                  value={cut.tolerance}
                  title={`How close a colour must be: ${cut.tolerance}%`}
                  style={{ width: 80, ['--lo' as string]: '0%', ['--hi' as string]: `${((cut.tolerance - 2) / 78) * 100}%` }}
                  onChange={(e) => setUI({ cut: { ...cut, tolerance: Number(e.target.value) } })}
                />
                <label className="cut-check" title="Only the area touching the click (off: that colour everywhere)">
                  <input type="checkbox" checked={cut.contiguous} onChange={(e) => setUI({ cut: { ...cut, contiguous: e.target.checked } })} />
                  Touching only
                </label>
              </>
            )}
          </div>
          <div className="cut-row">
            <button className="btn small danger-text" disabled={!selected} onClick={() => cutSelection('remove')} title="Cut the selected parts away (Delete)">
              <Scissors size={13} /> Cut away
            </button>
            <button className="btn small" disabled={!selected} onClick={() => cutSelection('keep')} title="Keep only the selected part, cut away the rest">
              <Crop size={13} /> Keep only this
            </button>
            <button className="btn small" disabled={!selected} onClick={() => cutSelection('restore')} title="Bring the selected parts of the photo back">
              <Undo2 size={13} /> Bring back
            </button>
            <button className="btn small" onClick={() => invertSel()} title="Select everything that is not selected now">
              Invert
            </button>
            <button className="btn small" disabled={!selected} onClick={() => deselect()} title="Clear the selection (Esc)">
              <X size={13} />
            </button>
            <button className="btn small" onClick={() => setUI({ tool: 'move', cutPoly: null })}>
              <Check size={13} /> Done
            </button>
          </div>
        </div>
      )}

      {tool === 'brush' && hasSubject && (
        <div className="floating-bar hint">
          <span className={`dot ${brush.mode}`} />
          {brush.mode === 'erase' ? 'Erasing' : 'Restoring'} - faint areas are hidden parts of your photo. [ ] size, X switch,
          V to finish.
        </div>
      )}

      {compare && <div className="compare-badge">BEFORE</div>}

      <div className="stage-status">
        {doc.width} x {doc.height}px · preview {Math.round(renderScale * 100)}% · {renderMs} ms
      </div>

      {busy && (
        <div className="busy">
          <div className="busy-card">
            <Loader2 className="spin" size={28} />
            <p>{busy}</p>
            {busy.startsWith('Removing background') && (
              <button className="btn small" onClick={cancelRemoval}>
                Cancel
              </button>
            )}
          </div>
        </div>
      )}
    </main>
  )
}
