import { useEffect, useRef, useState } from 'react'
import { Camera, Loader2, RotateCcw, X } from 'lucide-react'
import { Segmented } from './ui'

type Status = 'asking' | 'live' | 'taken' | 'error'
type Timer = '0' | '3' | '10'

function cameraError(e: unknown): string {
  const name = (e as DOMException)?.name ?? ''
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Camera access was blocked. Click the camera icon at the right end of the address bar, choose "Allow", then press Try again. If it is still blocked, open Windows Settings → Privacy → Camera and allow desktop apps to use the camera.'
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError')
    return 'No camera was found. Connect a webcam and press Try again.'
  if (name === 'NotReadableError' || name === 'AbortError' || name === 'TrackStartError')
    return 'The camera is being used by another app (Zoom, Teams, Camera...). Close it and press Try again.'
  return `Could not start the camera${name ? ` (${name})` : ''}. Press Try again.`
}

/**
 * Take a photo with the webcam / phone camera. Opening it makes the browser show its own
 * "Allow camera?" popup. Nothing is recorded or uploaded until "Use this photo" is pressed.
 */
export function CameraCapture({
  mode,
  onCapture,
  onClose,
}: {
  /** face: oval guide for a head-and-shoulders photo; body: whole person */
  mode: 'face' | 'body'
  onCapture: (photo: Blob) => void
  onClose: () => void
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const generation = useRef(0)
  const [status, setStatus] = useState<Status>('asking')
  const [error, setError] = useState('')
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [deviceId, setDeviceId] = useState('')
  const [mirror, setMirror] = useState(true)
  const [timer, setTimer] = useState<Timer>(mode === 'body' ? '10' : '3')
  const [count, setCount] = useState<number | null>(null)
  const [shot, setShot] = useState<{ blob: Blob; url: string } | null>(null)

  const stop = () => {
    generation.current++
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
  }

  const start = async (id?: string) => {
    stop()
    const mine = generation.current
    setError('')
    setStatus('asking')
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(
        window.isSecureContext
          ? 'This browser cannot use a camera. Try Chrome, Edge or Firefox.'
          : 'The camera only works when the editor is opened at http://localhost:5173 (or over https).',
      )
      setStatus('error')
      return
    }
    try {
      const size = { width: { ideal: 1920 }, height: { ideal: 1080 } }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: id ? { deviceId: { exact: id }, ...size } : { facingMode: 'user', ...size },
      })
      if (mine !== generation.current) {
        // closed (or restarted) while the permission popup was open
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      streamRef.current = stream
      const settings = stream.getVideoTracks()[0]?.getSettings() ?? {}
      setMirror(settings.facingMode !== 'environment')
      setDeviceId(settings.deviceId ?? id ?? '')
      const video = videoRef.current
      if (video) {
        video.srcObject = stream
        await video.play().catch(() => undefined)
      }
      setStatus('live')
      const all = await navigator.mediaDevices.enumerateDevices()
      if (mine === generation.current) setDevices(all.filter((d) => d.kind === 'videoinput'))
    } catch (e) {
      if (mine !== generation.current) return
      setError(cameraError(e))
      setStatus('error')
    }
  }

  useEffect(() => {
    start()
    return stop
  }, [])

  useEffect(() => () => void (shot && URL.revokeObjectURL(shot.url)), [shot])

  const capture = () => {
    const video = videoRef.current
    if (!video || !video.videoWidth) return
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d')!
    if (mirror) {
      // keep the photo the way the person saw themselves in the preview
      ctx.translate(canvas.width, 0)
      ctx.scale(-1, 1)
    }
    ctx.drawImage(video, 0, 0)
    canvas.toBlob(
      (blob) => {
        if (!blob) return
        setShot({ blob, url: URL.createObjectURL(blob) })
        setStatus('taken')
      },
      'image/jpeg',
      0.95,
    )
  }

  // countdown before the photo is taken (time to pose / step back)
  useEffect(() => {
    if (count === null) return
    if (count <= 0) {
      setCount(null)
      capture()
      return
    }
    const t = window.setTimeout(() => setCount((c) => (c === null ? null : c - 1)), 1000)
    return () => window.clearTimeout(t)
  }, [count])

  const shoot = () => {
    if (timer === '0') capture()
    else setCount(Number(timer))
  }

  const close = () => {
    stop()
    onClose()
  }

  const use = () => {
    if (!shot) return
    stop()
    onCapture(shot.blob)
    onClose()
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="modal-backdrop camera-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal camera-modal" role="dialog" aria-label="Take a photo with the camera">
        <div className="modal-head">
          <Camera size={17} /> {mode === 'face' ? 'Take a photo of your face' : 'Take a photo'}
          <span className="spacer" />
          <button className="icon-btn" onClick={close} title="Close">
            <X size={16} />
          </button>
        </div>

        <div className="camera-body">
          <div className={`camera-view ${mirror ? 'mirror' : ''}`}>
            <video ref={videoRef} playsInline muted style={{ visibility: status === 'live' ? 'visible' : 'hidden' }} />
            {status === 'taken' && shot && <img src={shot.url} alt="your photo" />}
            {status === 'live' && mode === 'face' && <div className="face-guide" />}
            {count !== null && <div className="countdown">{count}</div>}
            {status === 'asking' && (
              <div className="camera-msg">
                <Loader2 size={20} className="spin" />
                <span>
                  Your browser is asking to use the camera. Click <b>Allow</b>.
                </span>
              </div>
            )}
            {status === 'error' && (
              <div className="camera-msg">
                <span className="error-text">{error}</span>
                <button className="btn" onClick={() => start(deviceId || undefined)}>
                  Try again
                </button>
              </div>
            )}
          </div>

          <div className="camera-actions">
            {status === 'taken' ? (
              <>
                <button className="btn" onClick={() => setStatus('live')}>
                  <RotateCcw size={14} /> Retake
                </button>
                <button className="btn primary big" onClick={use}>
                  Use this photo
                </button>
              </>
            ) : (
              <>
                {devices.length > 1 && (
                  <select
                    value={deviceId}
                    onChange={(e) => start(e.target.value)}
                    disabled={count !== null}
                    title="Camera"
                  >
                    {devices.map((d, i) => (
                      <option key={d.deviceId || i} value={d.deviceId}>
                        {d.label || `Camera ${i + 1}`}
                      </option>
                    ))}
                  </select>
                )}
                <Segmented<Timer>
                  small
                  value={timer}
                  onChange={setTimer}
                  options={[
                    { value: '0', label: 'Now' },
                    { value: '3', label: '3 s', title: 'Take the photo after 3 seconds' },
                    { value: '10', label: '10 s', title: 'Take the photo after 10 seconds (time to step back)' },
                  ]}
                />
                <span className="spacer" />
                <button
                  className="btn primary big"
                  disabled={status !== 'live' || count !== null}
                  onClick={shoot}
                >
                  <Camera size={16} /> {count !== null ? `Taking photo in ${count}...` : 'Take photo'}
                </button>
              </>
            )}
          </div>
          <p className="muted small">
            {mode === 'face'
              ? 'Look straight at the camera with your face inside the oval, in soft, even light.'
              : 'Step back until your whole body is in the picture. Soft, even light and a plain wall behind you give the cleanest cut-out.'}
          </p>
        </div>
      </div>
    </div>
  )
}

/** Button that opens the camera and loads the photo as the subject. */
export function CameraButton({
  mode,
  onCapture,
  className = 'btn',
  label = 'Take a photo',
}: {
  mode: 'face' | 'body'
  onCapture: (photo: Blob) => void
  className?: string
  label?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className={className} onClick={() => setOpen(true)} title="Use your webcam or phone camera">
        <Camera size={14} /> {label}
      </button>
      {open && <CameraCapture mode={mode} onCapture={onCapture} onClose={() => setOpen(false)} />}
    </>
  )
}
