import { Brush, Crop, Download, FilePlus2, Lasso, Maximize, Minus, MousePointer2, Plus, Redo2, SplitSquareHorizontal, Undo2 } from 'lucide-react'
import { newProject, startCutting } from '../actions'
import { useEditor } from '../store'

export function TopBar() {
  const canUndo = useEditor((s) => s.past.length > 0)
  const canRedo = useEditor((s) => s.future.length > 0)
  const tool = useEditor((s) => s.tool)
  const zoom = useEditor((s) => s.zoom)
  const compare = useEditor((s) => s.compare)
  const health = useEditor((s) => s.health)
  const healthError = useEditor((s) => s.healthError)
  const aiState = useEditor((s) => s.aiState)
  const hasDoc = useEditor((s) => !!s.doc.subject.assetId || s.doc.background.kind === 'image')
  const { undo, redo, setUI } = useEditor.getState()
  const doc = useEditor((s) => s.doc)

  return (
    <header className="topbar">
      <div className="brand">
        <span className="logo">◐</span> Background Studio
      </div>

      <div className="tb-group">
        <button
          className="icon-btn"
          disabled={!hasDoc}
          title="New project (your work is autosaved in this browser)"
          onClick={() => {
            const ask =
              'Start a new project?\n\nYour current work stays saved: "Continue your last project" on the start screen ' +
              'brings it back (until you add a picture to the new project).'
            if (window.confirm(ask)) newProject()
          }}
        >
          <FilePlus2 size={17} />
        </button>
        <button className="icon-btn" disabled={!canUndo} onClick={undo} title="Undo (Ctrl+Z)">
          <Undo2 size={17} />
        </button>
        <button className="icon-btn" disabled={!canRedo} onClick={redo} title="Redo (Ctrl+Y)">
          <Redo2 size={17} />
        </button>
      </div>

      <div className="tb-group">
        <button className={`icon-btn ${tool === 'move' ? 'active' : ''}`} onClick={() => setUI({ tool: 'move', crop: null })} title="Move / resize / rotate (V)">
          <MousePointer2 size={17} />
        </button>
        <button className={`icon-btn ${tool === 'brush' ? 'active' : ''}`} disabled={!doc.subject.assetId} onClick={() => setUI({ tool: 'brush', crop: null })} title="Mask brush (B)">
          <Brush size={17} />
        </button>
        <button
          className={`icon-btn ${tool === 'cut' ? 'active' : ''}`}
          disabled={!doc.subject.assetId}
          onClick={() => startCutting()}
          title="Select & cut by hand: lasso, polygon, box, magic wand (L)"
        >
          <Lasso size={17} />
        </button>
        <button
          className={`icon-btn ${tool === 'crop' ? 'active' : ''}`}
          disabled={!hasDoc}
          onClick={() => setUI({ tool: 'crop', crop: { x: 0, y: 0, w: doc.width, h: doc.height }, cropAspect: null })}
          title="Crop (C)"
        >
          <Crop size={17} />
        </button>
      </div>

      <div className="tb-group">
        <button
          className={`btn compare-btn ${compare ? 'active' : ''}`}
          disabled={!doc.subject.assetId}
          onPointerDown={() => setUI({ compare: true })}
          onPointerUp={() => setUI({ compare: false })}
          onPointerLeave={() => setUI({ compare: false })}
          title="Hold to see the plain cut-out without matching (or hold \)"
        >
          <SplitSquareHorizontal size={15} /> Hold to compare
        </button>
      </div>

      <div className="tb-group">
        <button className="icon-btn" onClick={() => setUI({ zoom: Math.max(0.1, zoom / 1.25) })} title="Zoom out (Ctrl+-)">
          <Minus size={16} />
        </button>
        <button className="zoom-label" onClick={() => setUI({ zoom: 1 })} title="Fit to screen (Ctrl+0)">
          {Math.round(zoom * 100)}%
        </button>
        <button className="icon-btn" onClick={() => setUI({ zoom: Math.min(8, zoom * 1.25) })} title="Zoom in (Ctrl+=)">
          <Plus size={16} />
        </button>
        <button className="icon-btn" onClick={() => setUI({ zoom: 1 })} title="Fit">
          <Maximize size={15} />
        </button>
      </div>

      <div className="spacer" />

      <div
        className={`status-pill ${health ? 'ok' : 'down'}`}
        title={health ? 'AI and online search are available' : healthError ?? 'Connecting...'}
      >
        <span className="dot" /> {health ? 'AI backend online' : aiState === 'starting' ? 'AI starting...' : 'AI backend offline'}
      </div>

      <button className="btn primary" disabled={!hasDoc} onClick={() => setUI({ rightTab: 'export' })}>
        <Download size={15} /> Export
      </button>
    </header>
  )
}

export function Toasts() {
  const toasts = useEditor((s) => s.toasts)
  const dismiss = useEditor((s) => s.dismissToast)
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} onClick={() => dismiss(t.id)}>
          {t.text}
        </div>
      ))}
    </div>
  )
}
