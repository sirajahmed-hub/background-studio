import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronLeft, ChevronRight, Download, Film, Image as ImageIcon, Loader2, Pause, Play, Plus, Scissors,
  Sparkles, Trash2, UserRound, X,
} from 'lucide-react'
import { addFrames, loadBackground, openVideo as openVideoWindow } from '../actions'
import { removeBackground } from '../lib/api'
import { createCanvas, get2d } from '../lib/filters'
import { blobToCanvas, canvasToBlob, downloadBlob, maskFromGrayscale, scaledCopy } from '../lib/image'
import { findScenes, formatTime, grab, openVideo, seek, sharpestNear, type Scene, type VideoInfo } from '../lib/video'
import { makeZip } from '../lib/zip'
import { useEditor } from '../store'
import { FileButton } from './ui'

const VIDEO_TYPES = 'video/*,.mp4,.m4v,.mov,.webm,.mkv'

/** “Take photos from a video”, or “Back to your video” once one is open. */
export function VideoButton({ className = 'btn', label = 'Take photos from a video', backLabel = 'Back to your video' }: { className?: string; label?: string; backLabel?: string }) {
  const file = useEditor((s) => s.videoFile)
  const setUI = useEditor((s) => s.setUI)
  if (file)
    return (
      <button className={className} onClick={() => setUI({ videoDialog: true })} title={`Your video: ${file.name}`}>
        <Film size={14} /> {backLabel}
      </button>
    )
  return (
    <FileButton className={className} accept={VIDEO_TYPES} onFile={openVideoWindow} title="Pick frames from a video, then remove their background">
      <Film size={14} /> {label}
    </FileButton>
  )
}

interface Frame {
  id: number
  time: number
  blob: Blob
  thumb: string
  selected: boolean
}

/** One frame at 30 frames per second (most phone and camera videos). */
const FRAME_STEP = 1 / 30

const stamp = (t: number) => formatTime(t, 2).replace(':', 'm').replace('.', 's') // 0m12s40: safe in file names

/** Makes repeated names unique (the same frame added twice): a.jpg, a_2.jpg, ... */
function uniqueNames(names: string[]): string[] {
  const seen = new Map<string, number>()
  return names.map((n) => {
    const k = (seen.get(n) ?? 0) + 1
    seen.set(n, k)
    return k === 1 ? n : n.replace(/(\.[a-z]+)$/i, `_${k}$1`)
  })
}

/**
 * "Take photos from a video": play or scrub a video, pick frames (scenes are found
 * automatically, with the sharpest frame of each), then use a frame as the photo or the
 * background, or save frames and cut-outs. The video never leaves the browser.
 */
export function VideoFrames() {
  const open = useEditor((s) => s.videoDialog)
  const file = useEditor((s) => s.videoFile)
  const setUI = useEditor((s) => s.setUI)
  const health = useEditor((s) => s.health)
  const model = useEditor((s) => s.model)
  const hasPicture = useEditor((s) => s.doc.background.kind === 'image' && !!s.doc.background.assetId)

  const player = useRef<HTMLVideoElement>(null)
  const scanner = useRef<HTMLVideoElement>(null)
  const nextId = useRef(1)
  const [info, setInfo] = useState<VideoInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [scenes, setScenes] = useState<Scene[]>([])
  const [scan, setScan] = useState(0)
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [frames, setFrames] = useState<Frame[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const url = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url])

  // A new video: load it in the player and in a hidden second element that looks for scenes,
  // so the user can already play and pick frames while the scan runs.
  useEffect(() => {
    const p = player.current
    const s = scanner.current
    if (!url || !p || !s) return
    const signal = { cancelled: false }
    setInfo(null)
    setError(null)
    setScenes([])
    setScan(0)
    setTime(0)
    setPlaying(false)
    setFrames([])
    setNote(null)
    ;(async () => {
      try {
        const i = await openVideo(p, url)
        if (signal.cancelled) return
        setInfo(i)
        await openVideo(s, url)
        const found = await findScenes(s, i, (sc, done) => {
          if (!signal.cancelled) {
            setScenes(sc)
            setScan(done)
          }
        }, signal)
        if (!signal.cancelled) {
          setScenes(found)
          setScan(1)
        }
      } catch (e) {
        if (!signal.cancelled) setError((e as Error).message)
      }
    })()
    return () => {
      signal.cancelled = true
      s.removeAttribute('src')
      s.load()
    }
  }, [url])

  useEffect(() => {
    if (!open) player.current?.pause()
  }, [open])

  const close = () => setUI({ videoDialog: false })
  const selected = frames.filter((f) => f.selected)

  // Player actions (jump, step, add, sharpest) run one after another in the order they were
  // clicked: otherwise a quick second click moves the player before the first frame is taken.
  const queue = useRef<Promise<void>>(Promise.resolve())
  const serial = (fn: () => Promise<void>): Promise<void> => {
    const next = queue.current.then(fn)
    queue.current = next.catch(() => undefined)
    return next
  }

  const takeFrame = async () => {
    const p = player.current
    if (!p || !info) return
    p.pause()
    // read the time together with the picture: the player may move while the JPEG is encoded
    const time = p.currentTime
    const c = grab(p)
    const blob = await canvasToBlob(c, 'image/jpeg', 0.95)
    const frame: Frame = {
      id: nextId.current++,
      time,
      blob,
      thumb: scaledCopy(c, 240).toDataURL('image/jpeg', 0.8),
      selected: true,
    }
    setFrames((fs) => [...fs, frame])
  }

  const moveTo = async (t: number) => {
    const p = player.current
    if (!p) return
    p.pause()
    await seek(p, t)
    setTime(p.currentTime)
  }

  const addCurrent = () => serial(takeFrame)
  const goTo = (t: number) => serial(() => moveTo(t))

  const addScene = (sc: Scene) =>
    serial(async () => {
      await moveTo(sc.time)
      await takeFrame()
    })

  const stepFrame = (dir: number) =>
    void serial(async () => {
      const p = player.current
      if (p) await moveTo(p.currentTime + dir * FRAME_STEP)
    })

  const togglePlay = () => {
    const p = player.current
    if (!p) return
    if (p.paused) void p.play()
    else p.pause()
  }

  const sharpest = () =>
    serial(async () => {
      const p = player.current
      if (!p) return
      p.pause()
      setBusy('Looking for the sharpest frame nearby...')
      try {
        await sharpestNear(p, p.currentTime)
        setTime(p.currentTime)
      } finally {
        setBusy(null)
      }
    })

  const toggle = (id: number) => setFrames((fs) => fs.map((f) => (f.id === id ? { ...f, selected: !f.selected } : f)))
  const remove = (id: number) => setFrames((fs) => fs.filter((f) => f.id !== id))
  const removeTicked = () => setFrames((fs) => fs.filter((f) => !f.selected))
  const base = (file?.name ?? 'video').replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_').slice(0, 40) || 'video'

  // all ticked frames: the first opens now, the others are added into the picture one after another
  const useFrames = async () => {
    if (!selected.length) return
    close()
    await addFrames(selected.map((f) => f.blob))
  }

  const useAsBackground = async () => {
    const f = selected[0]
    if (!f) return
    close()
    await loadBackground(f.blob, {
      provider: 'Video frame',
      author: '',
      authorUrl: '',
      sourceUrl: '',
      license: `From your video ${file?.name ?? ''} at ${formatTime(f.time)}`,
    })
  }

  const saveFrames = async () => {
    if (!selected.length) return
    if (selected.length === 1) return downloadBlob(selected[0].blob, `${base}_${stamp(selected[0].time)}.jpg`)
    setBusy('Packing frames...')
    try {
      const names = uniqueNames(selected.map((f) => `${base}_${stamp(f.time)}.jpg`))
      const zip = await makeZip(selected.map((f, i) => ({ name: names[i], blob: f.blob })))
      downloadBlob(zip, `${base}_frames.zip`)
    } finally {
      setBusy(null)
    }
  }

  const saveCutouts = async () => {
    if (!selected.length) return
    setNote(null)
    const out: { name: string; blob: Blob }[] = []
    try {
      for (let i = 0; i < selected.length; i++) {
        setBusy(`Removing backgrounds... ${i + 1} of ${selected.length}`)
        const f = selected[i]
        const c = await blobToCanvas(f.blob, 8192)
        const upload = await canvasToBlob(scaledCopy(c, 2048), 'image/jpeg', 0.95)
        const { mask } = await removeBackground(upload, { model, alphaMatting: false, postProcess: false })
        const m = await maskFromGrayscale(mask, c.width, c.height)
        const cut = createCanvas(c.width, c.height)
        const ctx = get2d(cut)
        ctx.drawImage(c, 0, 0)
        ctx.globalCompositeOperation = 'destination-in'
        ctx.drawImage(m, 0, 0)
        out.push({ name: `${base}_${stamp(f.time)}_cutout.png`, blob: await canvasToBlob(cut, 'image/png') })
      }
      const names = uniqueNames(out.map((o) => o.name))
      if (out.length === 1) downloadBlob(out[0].blob, out[0].name)
      else downloadBlob(await makeZip(out.map((o, i) => ({ name: names[i], blob: o.blob }))), `${base}_cutouts.zip`)
    } catch (e) {
      setNote((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  // Keys while the window is open: Space play/pause, arrows one frame, Enter add frame, Esc close.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.key === 'Escape') close()
      else if (e.key === ' ') togglePlay()
      else if (e.key === 'ArrowLeft') stepFrame(-1)
      else if (e.key === 'ArrowRight') stepFrame(1)
      else if (e.key === 'Enter') void addCurrent()
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selected.length && !busy) removeTicked()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!file) return null
  const scanning = !error && scan < 1
  const sizeText = info ? `${info.width} × ${info.height} · ${formatTime(info.duration)}` : 'Opening...'

  return (
    <div
      className="modal-backdrop"
      style={open ? undefined : { display: 'none' }}
      onMouseDown={(e) => e.target === e.currentTarget && !busy && close()}
    >
      <div className="modal video-modal" role="dialog" aria-label="Take photos from a video">
        <div className="modal-head">
          <Film size={17} /> Take photos from a video
          <span className="video-file" title={file.name}>
            {file.name} <span className="muted">{sizeText}</span>
          </span>
          <span className="spacer" />
          <FileButton className="btn small" accept={VIDEO_TYPES} onFile={openVideoWindow} title="Open a different video (the frames of this one are cleared)">
            Choose another video
          </FileButton>
          <button className="icon-btn" onClick={close} disabled={!!busy} title="Close (your frames stay here)">
            <X size={16} />
          </button>
        </div>

        <div className="video-body">
          <div className="video-player">
            <div className="video-stage">
              <video
                ref={player}
                onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
                onSeeked={(e) => setTime(e.currentTarget.currentTime)}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onClick={togglePlay}
              />
              {error && (
                <div className="video-msg">
                  <span className="error-text">{error}</span>
                </div>
              )}
              {!info && !error && (
                <div className="video-msg">
                  <Loader2 size={20} className="spin" /> Opening the video...
                </div>
              )}
            </div>
            <div className="video-controls">
              <button className="icon-btn" onClick={togglePlay} disabled={!info} title="Play / pause (Space)">
                {playing ? <Pause size={16} /> : <Play size={16} />}
              </button>
              <button className="icon-btn" onClick={() => stepFrame(-1)} disabled={!info} title="One frame back (←)">
                <ChevronLeft size={16} />
              </button>
              <button className="icon-btn" onClick={() => stepFrame(1)} disabled={!info} title="One frame forward (→)">
                <ChevronRight size={16} />
              </button>
              <input
                type="range"
                min={0}
                max={info?.duration ?? 0}
                step={0.01}
                value={time}
                disabled={!info}
                style={{ ['--played' as string]: `${info ? (time / info.duration) * 100 : 0}%` }}
                onChange={(e) => {
                  const p = player.current
                  if (p) p.currentTime = Number(e.target.value)
                  setTime(Number(e.target.value))
                }}
              />
              <span className="video-time">
                {formatTime(time, 2)} / {formatTime(info?.duration ?? 0)}
              </span>
            </div>
            <div className="btn-row">
              <button className="btn primary" onClick={addCurrent} disabled={!info || !!busy} title="Enter">
                <Plus size={14} /> Add this frame
              </button>
              <button className="btn" onClick={sharpest} disabled={!info || !!busy} title="Checks half a second around this point and jumps to the least blurred frame">
                <Sparkles size={14} /> Sharpest frame nearby
              </button>
            </div>
            <p className="muted small">
              Click a scene on the right, or play and pause where you like. ← → move one frame, Space plays or
              pauses, Enter adds the frame. The video stays on this computer.
            </p>
          </div>

          <div className="video-scenes">
            <div className="sub-title">
              Scenes{' '}
              <span className="muted small">
                {error
                  ? ''
                  : scanning
                    ? `finding scenes... ${Math.round(scan * 100)} %`
                    : `${scenes.length} found, sharpest frame of each`}
              </span>
            </div>
            {scanning && (
              <div className="video-progress">
                <div style={{ width: `${Math.round(scan * 100)}%` }} />
              </div>
            )}
            <div className="scene-grid">
              {scenes.map((sc) => (
                <div key={`${sc.index}-${sc.time}`} className={`scene-card ${Math.abs(time - sc.time) < 0.05 ? 'current' : ''}`}>
                  <button className="scene-thumb" onClick={() => goTo(sc.time)} title="Show this frame in the player">
                    <img src={sc.thumb} alt={`scene ${sc.index}`} />
                    <span>
                      Scene {sc.index} · {formatTime(sc.time)}
                    </span>
                  </button>
                  <button className="scene-add" onClick={() => addScene(sc)} disabled={!!busy} title="Add this frame">
                    <Plus size={14} />
                  </button>
                </div>
              ))}
              {!scenes.length && !error && <span className="muted small">Scenes appear here while the video is read.</span>}
            </div>
          </div>
        </div>

        <div className="video-tray">
          <div className="sub-title">
            Your frames <span className="muted small">{frames.length ? `${selected.length} of ${frames.length} ticked` : 'add frames from the player or the scenes'}</span>
          </div>
          <div className="frame-strip">
            {frames.map((f) => (
              <div key={f.id} className={`frame-card ${f.selected ? 'on' : ''}`}>
                <button className="frame-thumb" onClick={() => toggle(f.id)} title={f.selected ? 'Untick' : 'Tick'}>
                  <img src={f.thumb} alt={`frame at ${formatTime(f.time)}`} />
                  <input type="checkbox" checked={f.selected} readOnly tabIndex={-1} />
                  <span>{formatTime(f.time, 2)}</span>
                </button>
                <button className="frame-remove" onClick={() => remove(f.id)} title="Remove from the list">
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
          <div className="btn-row video-actions">
            <button className="btn primary" disabled={!selected.length || !!busy} onClick={useFrames}
              title={hasPicture
                ? 'Adds the ticked frames into your picture one after another: cut each out or keep it whole, place it, then add the next'
                : 'The first ticked frame opens as your photo (cut it out, or keep it as the scene); the other ticked frames are then added into it one after another'}>
              <UserRound size={14} />{' '}
              {hasPicture
                ? selected.length > 1 ? `Add ${selected.length} frames to my picture` : 'Add to my picture'
                : selected.length > 1 ? `Use these ${selected.length} frames` : 'Use as my photo'}
            </button>
            <button className="btn" disabled={!selected.length || !!busy} onClick={useAsBackground}>
              <ImageIcon size={14} /> Use as background
            </button>
            <button className="btn" disabled={!selected.length || !!busy} onClick={saveFrames}>
              <Download size={14} /> Save {selected.length > 1 ? `${selected.length} frames (.zip)` : 'frame'}
            </button>
            <button className="btn" disabled={!selected.length || !!busy || !health} onClick={saveCutouts}
              title={health ? 'Removes the background of each ticked frame and saves transparent PNGs' : 'Needs the AI backend (start.bat)'}>
              <Scissors size={14} /> Remove backgrounds & save
            </button>
            <button className="btn danger-text" disabled={!selected.length || !!busy} onClick={removeTicked}
              title="Delete the ticked frames from this list (Delete key)">
              <Trash2 size={14} /> Delete {selected.length > 1 ? `${selected.length} frames` : 'frame'}
            </button>
            {busy && (
              <span className="muted small">
                <Loader2 size={13} className="spin" /> {busy}
              </span>
            )}
          </div>
          {selected.length > 1 && (
            <p className="muted small">
              {hasPicture ? 'The ticked frames go into your picture one after another' : 'The first ticked frame opens as your photo (keep the whole picture to use it as the scene); the others then go into it one after another'}:
              cut each one out or keep it whole, drag it where you like, then press <b>Place it &amp; add the next frame</b>. Use
              as background takes the first ticked frame. All frames stay here for later (From your video).
            </p>
          )}
          {note && <p className="error-text">{note}</p>}
        </div>

        <video ref={scanner} className="video-scanner" muted playsInline />
      </div>
    </div>
  )
}
