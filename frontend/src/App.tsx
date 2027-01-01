import { useEffect } from 'react'
import { cutSelection, deselect, finishPolygon, hasSelected, importImage, removePaintedObjects, removeSubject, startCutting } from './actions'
import { FaceToBody } from './components/FaceToBody'
import { FACE_TO_BODY } from './features'
import { VideoFrames } from './components/VideoFrames'
import { LeftPanel } from './components/LeftPanel'
import { RightPanel } from './components/RightPanel'
import { Stage } from './components/Stage'
import { Toasts, TopBar } from './components/TopBar'
import { Loader2 } from 'lucide-react'
import { AIStatusError, getHealth } from './lib/api'
import { looksLikeImageUrl } from './lib/transfer'
import { saveProject } from './lib/persist'
import { useEditor } from './store'

function useBackendHealth() {
  useEffect(() => {
    let stop = false
    let timer: number | undefined
    const check = async () => {
      try {
        const h = await getHealth()
        if (stop) return
        const st = useEditor.getState()
        const known = h.models.some((m) => m.id === st.model)
        if (st.aiState === 'starting') st.toast('The AI is ready.', 'success')
        st.setUI({ health: h, healthError: null, aiState: null, model: known ? st.model : h.default_model })
        timer = window.setTimeout(check, 30000)
      } catch (e) {
        if (stop) return
        const aiState = e instanceof AIStatusError ? (e.starting ? 'starting' : 'failed') : null
        useEditor.getState().setUI({ health: null, healthError: (e as Error).message, aiState })
        timer = window.setTimeout(check, aiState === 'starting' ? 1000 : 4000)
      }
    }
    check()
    return () => {
      stop = true
      window.clearTimeout(timer)
    }
  }, [])
}

function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null
  if (!t) return false
  if (t instanceof HTMLInputElement) return !['range', 'checkbox', 'color', 'button'].includes(t.type)
  return t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable
}

function useShortcuts() {
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const st = useEditor.getState()
      if (st.videoDialog) return // the video window has its own keys (frames, play, Esc)
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 'z' && !isTyping(e)) {
        e.preventDefault()
        if (e.shiftKey) st.redo()
        else st.undo()
        return
      }
      if (mod && e.key.toLowerCase() === 'y' && !isTyping(e)) {
        e.preventDefault()
        st.redo()
        return
      }
      if (mod && (e.key === '=' || e.key === '+')) {
        e.preventDefault()
        st.setUI({ zoom: Math.min(8, st.zoom * 1.25) })
        return
      }
      if (mod && e.key === '-') {
        e.preventDefault()
        st.setUI({ zoom: Math.max(0.1, st.zoom / 1.25) })
        return
      }
      if (mod && e.key === '0') {
        e.preventDefault()
        st.setUI({ zoom: 1 })
        return
      }
      if (mod || isTyping(e)) return
      const hasSubject = !!st.doc.subject.assetId
      switch (e.key) {
        case 'v':
        case 'V':
          st.setUI({ tool: 'move', crop: null })
          break
        case 'b':
        case 'B':
          if (hasSubject) st.setUI({ tool: 'brush', crop: null })
          break
        case 'l':
        case 'L':
          if (hasSubject) startCutting()
          break
        case 'c':
        case 'C':
          st.setUI({ tool: 'crop', crop: { x: 0, y: 0, w: st.doc.width, h: st.doc.height }, cropAspect: null })
          break
        case 'x':
        case 'X':
          st.setUI({ brush: { ...st.brush, mode: st.brush.mode === 'erase' ? 'restore' : 'erase' } })
          break
        case '[':
          st.setUI({ brush: { ...st.brush, size: Math.max(4, Math.round(st.brush.size / 1.2)) } })
          break
        case ']':
          st.setUI({ brush: { ...st.brush, size: Math.min(300, Math.round(st.brush.size * 1.2)) } })
          break
        case '\\':
          if (hasSubject) st.setUI({ compare: true })
          break
        case 'Delete':
        case 'Backspace':
          // "Select & cut": cut the selected parts away
          if (st.tool === 'cut' && hasSelected() && !st.busy) {
            e.preventDefault()
            cutSelection('remove')
            break
          }
          // delete the selected picture (the move tool's selection)
          if (hasSubject && st.tool === 'move' && !st.busy && !st.faceDialog) {
            e.preventDefault()
            removeSubject()
          }
          break
        case 'Escape':
          if (st.faceDialog) st.setUI({ faceDialog: false })
          else if (st.photoChoice) st.setUI({ photoChoice: false })
          else if (st.cutPoly) st.setUI({ cutPoly: null })
          else if (st.tool === 'cut' && hasSelected()) deselect()
          else if (st.tool !== 'move') st.setUI({ tool: 'move', crop: null })
          break
        case 'Enter':
          if (st.tool === 'cut' && st.cutPoly) {
            e.preventDefault()
            finishPolygon()
          } else if (st.tool === 'heal') {
            e.preventDefault()
            removePaintedObjects()
          }
          break
        case 'ArrowLeft':
        case 'ArrowRight':
        case 'ArrowUp':
        case 'ArrowDown': {
          if (!hasSubject || st.tool !== 'move') return
          e.preventDefault()
          const step = e.shiftKey ? 10 : 1
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
          st.update((d) => {
            d.subject.x += dx
            d.subject.y += dy
          }, 'nudge')
          break
        }
      }
    }
    const up = (e: KeyboardEvent) => {
      if (e.key === '\\') useEditor.getState().setUI({ compare: false })
    }
    // Paste a copied picture ("Copy image" in any browser) or a picture link.
    const paste = (e: ClipboardEvent) => {
      if (isTyping(e as unknown as KeyboardEvent) || !e.clipboardData) return
      const dt = e.clipboardData
      const hasFile = [...dt.items].some((i) => i.kind === 'file' && i.type.startsWith('image/'))
      if (!hasFile && !looksLikeImageUrl(dt.getData('text/plain')) && !dt.getData('text/html').includes('<img')) return
      e.preventDefault()
      importImage(dt, 'auto')
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('paste', paste)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('paste', paste)
    }
  }, [])
}

/** Save the project to the browser ~2 s after the last change (or brush stroke). */
function useAutosave() {
  const doc = useEditor((s) => s.doc)
  const tick = useEditor((s) => s.renderTick)
  useEffect(() => {
    const t = window.setTimeout(() => {
      saveProject(useEditor.getState().doc).catch((e) => console.warn('autosave failed', e))
    }, 2000)
    return () => window.clearTimeout(t)
  }, [doc, tick])
}

export default function App() {
  useBackendHealth()
  useShortcuts()
  useAutosave()
  const health = useEditor((s) => s.health)
  const healthError = useEditor((s) => s.healthError)
  const aiState = useEditor((s) => s.aiState)
  return (
    <div className="app">
      <TopBar />
      {!health && aiState === 'starting' && (
        <div className="banner info">
          <Loader2 size={13} className="spin" /> Starting the AI: cutting out, removing objects and online search are ready
          in a few seconds. You can already open pictures and videos.
        </div>
      )}
      {!health && aiState === 'failed' && <div className="banner">{healthError}</div>}
      {!health && healthError && !aiState && (
        <div className="banner">
          AI backend not reachable - background removal and online search are disabled. Start it with{' '}
          <code>start.ps1</code> (or see README). Uploads, colours, matching and export still work.
        </div>
      )}
      <div className="workspace">
        <LeftPanel />
        <Stage />
        <RightPanel />
      </div>
      {FACE_TO_BODY && <FaceToBody />}
      <VideoFrames />
      <Toasts />
    </div>
  )
}
