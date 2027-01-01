import { useMemo, useState } from 'react'
import { Brush, Eraser, Eraser as RemoveIcon, FlipHorizontal2, Image as ImageIcon, ImagePlus, Lasso, Layers, Link2, Plus, RotateCcw, Sparkles, Trash2, UserRound, Wand2, X } from 'lucide-react'
import {
  blurOriginalAsBackground,
  clearMask,
  importImage,
  invertCurrentMask,
  keepPhotoAsScene,
  loadBackground,
  loadBackgroundFromUrl,
  loadSubject,
  mergeIntoPicture,
  removeSubject,
  resetMask,
  runBackgroundRemoval,
  setBackgroundFill,
  startCutting,
} from '../actions'
import { getImage } from '../lib/assets'
import { scaledCopy } from '../lib/image'
import { FACE_TO_BODY } from '../features'
import { useEditor } from '../store'
import { BackgroundSearch } from './BackgroundSearch'
import { CameraButton } from './CameraCapture'
import { VideoButton } from './VideoFrames'
import { ColorField, DropZone, FileButton, Section, Segmented, Slider, Toggle } from './ui'

function useThumb(assetId: string | null): string | null {
  return useMemo(() => {
    const c = getImage(assetId)
    return c ? scaledCopy(c, 220).toDataURL('image/jpeg', 0.8) : null
  }, [assetId])
}

function SubjectSection() {
  const subject = useEditor((s) => s.doc.subject)
  const bodyHint = useEditor((s) => s.bodyHint)
  const health = useEditor((s) => s.health)
  const aiState = useEditor((s) => s.aiState)
  const model = useEditor((s) => s.model)
  const alphaMatting = useEditor((s) => s.alphaMatting)
  const postProcess = useEditor((s) => s.postProcess)
  const tool = useEditor((s) => s.tool)
  const brush = useEditor((s) => s.brush)
  const setUI = useEditor((s) => s.setUI)
  const update = useEditor((s) => s.update)
  const thumb = useThumb(subject.assetId)
  const hasPicture = useEditor((s) => s.doc.background.kind === 'image' && !!s.doc.background.assetId)
  const e = subject.edge

  return (
    <Section title="1 · Your photo">
      {!subject.assetId ? (
        <>
          <DropZone title="Upload photo" subtitle="The person or object to keep, or a video" accept="image/*,video/*" onFile={(f) => loadSubject(f)}
            onDropData={(dt) => importImage(dt, 'subject')} />
          <CameraButton mode="body" className="btn full" label="Take a photo with the camera" onCapture={(b) => loadSubject(b)} />
          <VideoButton className="btn full" />
          {FACE_TO_BODY && (
            <button className="btn full" onClick={() => setUI({ faceDialog: true })}>
              <UserRound size={14} /> Only have a face? Create a full body (AI)
            </button>
          )}
        </>
      ) : (
        <>
          <div className="thumb-row">
            {thumb && <img src={thumb} className="thumb checker" alt="subject" />}
            <div className="thumb-actions">
              <FileButton onFile={(f) => loadSubject(f)}>
                <ImageIcon size={14} /> Replace photo
              </FileButton>
              <CameraButton mode="body" label="Camera" onCapture={(b) => loadSubject(b)} />
              <VideoButton label="From a video" backLabel="Back to video" />
              <button
                className="btn"
                onClick={() =>
                  update((d) => {
                    d.subject.flipX = !d.subject.flipX
                  })
                }
              >
                <FlipHorizontal2 size={14} /> Flip
              </button>
              {FACE_TO_BODY && (
                <button className="btn" onClick={() => setUI({ faceDialog: true })} title="Generate a full-body photo from this face">
                  <UserRound size={14} /> Face → body
                </button>
              )}
              {hasPicture && (
                <button className="btn" onClick={() => mergeIntoPicture()} title="Fixes this one into the picture, so you can add another person or thing">
                  <Plus size={14} /> Add another
                </button>
              )}
              <button className="btn danger-text" onClick={() => removeSubject()} title="Delete this picture from the canvas (Delete key). Ctrl+Z brings it back.">
                <Trash2 size={14} /> Delete
              </button>
            </div>
          </div>

          {FACE_TO_BODY && bodyHint && (
            <div className="body-hint">
              <button className="icon-btn" onClick={() => setUI({ bodyHint: false })} title="Hide">
                <X size={14} />
              </button>
              <b>Only a face in this photo?</b>
              <span>AI can create the full body of this person (clothes and pose of your choice).</span>
              <button className="btn primary full" onClick={() => setUI({ faceDialog: true })}>
                <UserRound size={14} /> Create full body from this face
              </button>
            </div>
          )}

          <div className="sub-block">
            <div className="sub-title">
              <Wand2 size={14} /> AI background removal
            </div>
            <select
              value={model}
              onChange={(ev) => setUI({ model: ev.target.value })}
              disabled={!health}
              title="Segmentation model"
            >
              {(health?.models ?? [{ id: model, label: model, size_mb: 0 }]).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            <Toggle
              label="Fine hair & fur (alpha matting)"
              checked={alphaMatting}
              onChange={(v) => setUI({ alphaMatting: v })}
              hint="Refines semi-transparent edges. Slower; its first use can take about a minute (it prepares itself) and needs about 2 GB of free memory."
            />
            <Toggle
              label="Smooth mask"
              checked={postProcess}
              onChange={(v) => setUI({ postProcess: v })}
              hint="Cleans small specks and jagged edges; may lose fine hair."
            />
            <button className="btn primary full" disabled={!health} onClick={() => runBackgroundRemoval()}>
              <Sparkles size={14} /> {subject.maskId === subject.aiMaskId ? 'Remove background' : 'Re-run AI'}
            </button>
            <button className="btn full" onClick={() => keepPhotoAsScene()}
              title="Use the whole picture (with its own background) as the scene, then add people or things into it">
              <ImagePlus size={14} /> {hasPicture ? 'Use as the background' : 'Keep the whole picture'}
            </button>
            {!health && (
              <p className="muted small">
                {aiState === 'starting' ? 'The AI is still starting...' : 'Backend offline - AI removal unavailable.'}
              </p>
            )}
          </div>

          <div className="sub-block">
            <div className="sub-title">
              <Brush size={14} /> Refine the cut-out
            </div>
            <button
              className={`btn full ${tool === 'cut' ? 'active' : ''}`}
              onClick={() => (tool === 'cut' ? setUI({ tool: 'move', cutPoly: null }) : startCutting())}
              title="You mark what to cut: lasso, polygon, box or magic wand (L)"
            >
              <Lasso size={14} /> {tool === 'cut' ? 'Finish cutting' : 'Select & cut by hand'}
            </button>
            <div className="btn-row">
              <button
                className={`btn ${tool === 'brush' && brush.mode === 'erase' ? 'active' : ''}`}
                onClick={() => setUI({ tool: 'brush', brush: { ...brush, mode: 'erase' } })}
              >
                <Eraser size={14} /> Erase
              </button>
              <button
                className={`btn ${tool === 'brush' && brush.mode === 'restore' ? 'active' : ''}`}
                onClick={() => setUI({ tool: 'brush', brush: { ...brush, mode: 'restore' } })}
              >
                <Brush size={14} /> Restore
              </button>
            </div>
            {tool === 'brush' && (
              <>
                <Slider label="Brush size" value={brush.size} min={4} max={300} unit="px" defaultValue={40}
                  onChange={(v) => setUI({ brush: { ...brush, size: v } })} />
                <Slider label="Hardness" value={brush.hardness} min={0} max={100} unit="%" defaultValue={70}
                  onChange={(v) => setUI({ brush: { ...brush, hardness: v } })} />
              </>
            )}
            <div className="btn-row">
              <button className="btn small" onClick={resetMask} title="Back to the AI result">
                <RotateCcw size={13} /> Reset
              </button>
              <button className="btn small" onClick={invertCurrentMask} title="Swap kept and removed areas">
                Invert
              </button>
              <button className="btn small" onClick={clearMask} title="Keep the whole photo (no cut-out)">
                Keep all
              </button>
            </div>
          </div>

          <div className="sub-block">
            <div className="sub-title">Edges</div>
            <Slider label="Feather" value={e.feather} min={0} max={20} step={0.5} unit="px" defaultValue={1}
              hint="Soften the cut-out edge"
              onChange={(v) => update((d) => { d.subject.edge.feather = v }, 'edge.feather')} />
            <Slider label="Shrink / grow" value={e.shift} min={-10} max={10} step={0.5} unit="px" defaultValue={0}
              hint="Negative removes a thin outline of the old background"
              onChange={(v) => update((d) => { d.subject.edge.shift = v }, 'edge.shift')} />
            <Slider label="Remove colour fringe" value={e.defringe} min={0} max={100} unit="%" defaultValue={60}
              hint="Replaces leftover old-background colour in the edge with the subject's own colour"
              onChange={(v) => update((d) => { d.subject.edge.defringe = v }, 'edge.defringe')} />
          </div>
        </>
      )}
    </Section>
  )
}

function BackgroundSection() {
  const bg = useEditor((s) => s.doc.background)
  const hasSubject = useEditor((s) => !!s.doc.subject.assetId)
  const update = useEditor((s) => s.update)
  const autoAlign = useEditor((s) => s.autoAlign)
  const tool = useEditor((s) => s.tool)
  const health = useEditor((s) => s.health)
  const setUI = useEditor((s) => s.setUI)
  const [tab, setTab] = useState<'online' | 'upload' | 'color'>('online')
  const [url, setUrl] = useState('')

  return (
    <Section title="2 · New background">
      <Toggle
        label="Auto-align my photo to the background I pick"
        checked={autoAlign}
        onChange={(v) => setUI({ autoAlign: v })}
        hint="Stands the subject on the ground with the right size and perspective, then matches light, colour and shadows"
      />
      <Segmented
        value={tab}
        onChange={setTab}
        options={[
          { value: 'online', label: 'Search online' },
          { value: 'upload', label: 'Upload' },
          { value: 'color', label: 'Colour' },
        ]}
      />
      {tab === 'online' && <BackgroundSearch />}
      {tab === 'upload' && (
        <div className="stack">
          <DropZone title="Upload a background" subtitle="Or drag a picture here from any web page" onFile={(f) => loadBackground(f)}
            onDropData={(dt) => importImage(dt, 'background')} compact />
          <form
            className="search-row"
            onSubmit={(ev) => {
              ev.preventDefault()
              if (url.trim()) loadBackgroundFromUrl(url.trim())
            }}
          >
            <input value={url} onChange={(ev) => setUrl(ev.target.value)} placeholder="...or paste an image link (https://...)" />
            <button className="btn icon" type="submit" title="Load from link">
              <Link2 size={15} />
            </button>
          </form>
          {hasSubject && (
            <button className="btn full" onClick={blurOriginalAsBackground}>
              Use the original photo, blurred (portrait mode)
            </button>
          )}
        </div>
      )}
      {tab === 'color' && (
        <div className="stack">
          <Segmented
            small
            value={bg.kind === 'gradient' ? 'gradient' : 'color'}
            onChange={(v) => setBackgroundFill(v)}
            options={[
              { value: 'color', label: 'Solid' },
              { value: 'gradient', label: 'Gradient' },
            ]}
          />
          <ColorField label="Colour" value={bg.color}
            onChange={(v) => update((d) => { d.background.color = v; if (d.background.kind === 'image') d.background.kind = 'color' }, 'bg.color')} />
          {bg.kind === 'gradient' && (
            <>
              <ColorField label="Second colour" value={bg.color2}
                onChange={(v) => update((d) => { d.background.color2 = v }, 'bg.color2')} />
              <Slider label="Angle" value={bg.gradientAngle} min={0} max={360} unit="°" defaultValue={180}
                onChange={(v) => update((d) => { d.background.gradientAngle = v }, 'bg.angle')} />
            </>
          )}
        </div>
      )}
      {bg.kind === 'image' && (
        <button
          className={`btn full ${tool === 'heal' ? 'active' : ''}`}
          disabled={!health}
          title={health ? 'Paint over people, cars, signs... and the AI fills the space' : 'Needs the backend'}
          onClick={() => setUI({ tool: tool === 'heal' ? 'move' : 'heal' })}
        >
          <RemoveIcon size={14} /> {tool === 'heal' ? 'Finish removing objects' : 'Remove objects from background'}
        </button>
      )}
      {bg.kind === 'image' && hasSubject && (
        <button
          className={`btn full ${tool === 'front' ? 'active' : ''}`}
          title="Paint parts of the background that should be in front of the subject: grass over the shoes, a railing, a table..."
          onClick={() => setUI({ tool: tool === 'front' ? 'move' : 'front' })}
        >
          <Layers size={14} /> {tool === 'front' ? 'Finish in-front painting' : 'Put parts of the background in front'}
        </button>
      )}
      {bg.kind === 'image' && bg.credit && (
        <p className="credit">
          Photo by{' '}
          <a href={bg.credit.authorUrl || bg.credit.sourceUrl} target="_blank" rel="noreferrer">
            {bg.credit.author || 'unknown'}
          </a>{' '}
          on{' '}
          <a href={bg.credit.sourceUrl} target="_blank" rel="noreferrer">
            {bg.credit.provider}
          </a>{' '}
          · {bg.credit.license}
        </p>
      )}
    </Section>
  )
}

export function LeftPanel() {
  return (
    <aside className="panel left">
      <SubjectSection />
      <BackgroundSection />
    </aside>
  )
}
