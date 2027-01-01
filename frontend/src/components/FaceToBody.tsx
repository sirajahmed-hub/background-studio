import { useEffect, useMemo, useState } from 'react'
import { Image as ImageIcon, Loader2, Sparkles, UserRound, X } from 'lucide-react'
import { createFullBody, loadSubject, sceneLighting } from '../actions'
import { getImage } from '../lib/assets'
import { canvasToBlob, scaledCopy } from '../lib/image'
import { detectPose, type Pose } from '../lib/pose'
import { useEditor } from '../store'
import { CameraButton } from './CameraCapture'
import { FileButton, Toggle } from './ui'

const EXAMPLES = [
  { label: 'Standing · navy suit', text: 'standing, wearing a navy blue suit with a white shirt and black leather shoes' },
  { label: 'Standing · shalwar kameez', text: 'standing, traditional white shalwar kameez with a waistcoat and sandals' },
  { label: 'Standing · denim jacket', text: 'standing relaxed, black denim jacket, dark jeans, white sneakers, hands in pockets' },
  { label: 'Sitting · on a bench', text: 'sitting on a wooden park bench, light linen shirt, beige chinos, loafers' },
  { label: 'Sitting · on a chair', text: 'sitting on a chair, black formal suit, white shirt, black shoes' },
  { label: 'Sitting · on the ground', text: 'sitting cross-legged on the ground, white kurta and shalwar, barefoot' },
  { label: 'Walking', text: 'walking towards the camera, white t-shirt, blue jeans, white sneakers' },
]

/**
 * Only have a face (selfie / headshot, uploaded or taken with the camera)? Generate a
 * full-body photo of the same person with AI, then use it as the subject.
 */
export function FaceToBody() {
  const open = useEditor((s) => s.faceDialog)
  const setUI = useEditor((s) => s.setUI)
  const health = useEditor((s) => s.health)
  const subjectId = useEditor((s) => s.doc.subject.assetId)
  const hasBg = useEditor((s) => s.doc.background.kind === 'image')

  const [upload, setUpload] = useState<Blob | null>(null)
  const [description, setDescription] = useState(EXAMPLES[0].text)
  const [matchLight, setMatchLight] = useState(true)
  const [consent, setConsent] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{ blob: Blob; pose: Pose } | null>(null)

  const uploadUrl = useMemo(() => (upload ? URL.createObjectURL(upload) : null), [upload])
  const resultUrl = useMemo(() => (result ? URL.createObjectURL(result.blob) : null), [result])
  const currentUrl = useMemo(() => {
    const c = getImage(subjectId)
    return c ? scaledCopy(c, 320).toDataURL('image/jpeg', 0.85) : null
  }, [subjectId])
  const lightHint = useMemo(() => (open && hasBg ? sceneLighting() : ''), [open, hasBg])
  // a new photo was uploaded / taken in the editor: start from that photo
  useEffect(() => {
    setUpload(null)
    setResult(null)
    setError(null)
  }, [subjectId])
  useEffect(() => () => void (uploadUrl && URL.revokeObjectURL(uploadUrl)), [uploadUrl])
  useEffect(() => () => void (resultUrl && URL.revokeObjectURL(resultUrl)), [resultUrl])

  if (!open) return null
  const available = health?.free_ai?.available !== false || !!health?.ai?.enabled
  const faceUrl = uploadUrl ?? currentUrl
  const pose = detectPose(description)
  const close = () => setUI({ faceDialog: false })

  const pickFace = (photo: Blob) => {
    setUpload(photo)
    setError(null)
  }

  const generate = async () => {
    setError(null)
    setLoading(true)
    try {
      let face: Blob | null = upload
      if (!face) {
        const c = getImage(subjectId)
        if (c) face = await canvasToBlob(scaledCopy(c, 1024), 'image/jpeg', 0.92)
      }
      if (!face) throw new Error('Take or choose a face photo first.')
      const { blob } = await createFullBody(face, description, matchLight && hasBg, consent)
      setResult({ blob, pose })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }

  const use = async () => {
    if (!result) return
    close()
    await loadSubject(result.blob, { realHeight: result.pose.height, fromAI: true })
    const toast = useEditor.getState().toast
    if (!hasBg) toast('Now choose a background in step 2 on the left.', 'info')
    else if (result.pose.id !== 'standing')
      toast(
        `Placed as a ${result.pose.label.toLowerCase()} person (about ${result.pose.height.toFixed(2)} m tall). Change "Subject's real height" under Layout if needed.`,
        'info',
      )
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !loading && close()}>
      <div className="modal" role="dialog" aria-label="Create a full body from a face">
        <div className="modal-head">
          <UserRound size={17} /> Create a full-body photo from a face
          <span className="spacer" />
          <button className="icon-btn" onClick={close} disabled={loading} title="Close">
            <X size={16} />
          </button>
        </div>

        {!available ? (
          <div className="modal-body" style={{ gridTemplateColumns: '1fr' }}>
            <div className="setup-note">
              The AI service is not installed on this computer yet. Close the app and run <code>start.bat</code>{' '}
              again: it installs it automatically (one time).
            </div>
          </div>
        ) : (
          <div className="modal-body">
            <div className="col">
              <div className="sub-title">1. Face photo</div>
              <div className="face-preview">
                {faceUrl ? <img src={faceUrl} alt="face" /> : <span>Take a photo or choose one</span>}
              </div>
              <div className="btn-row">
                <CameraButton mode="face" onCapture={pickFace} className="btn primary" />
                <FileButton className="btn" onFile={pickFace}>
                  <ImageIcon size={14} /> Choose a photo
                </FileButton>
              </div>
              {upload && currentUrl && (
                <button className="btn small" onClick={() => setUpload(null)}>
                  Use my current photo instead
                </button>
              )}

              <div className="sub-title">2. Describe the body, clothes and pose</div>
              <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
              <p className="pose-line">
                Pose: <b>{pose.label}</b>
                <span className="muted"> · write it in your own words, e.g. "sitting on a bench", "walking", "baitha hua"</span>
              </p>
              <div className="chips">
                {EXAMPLES.map((ex) => (
                  <button key={ex.label} className="chip" onClick={() => setDescription(ex.text)} title={ex.text}>
                    {ex.label}
                  </button>
                ))}
              </div>
              {hasBg && (
                <Toggle
                  label="Light it like my background"
                  checked={matchLight}
                  onChange={setMatchLight}
                  hint={lightHint || 'Uses the colour and direction of the light in your background'}
                />
              )}
              <label className="consent">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                <span>
                  This is my own face, or I have this person's permission. I will not use the result to deceive,
                  harass or impersonate anyone. The photo is processed by an online AI service.
                </span>
              </label>
              <button className="btn primary big" disabled={!consent || loading || !faceUrl} onClick={generate}>
                {loading ? <Loader2 size={16} className="spin" /> : <Sparkles size={16} />}
                {loading ? 'Creating... (about a minute)' : result ? 'Try again' : 'Create full body'}
              </button>
              {error && <p className="error-text">{error}</p>}
            </div>

            <div className="col">
              <div className="sub-title">3. Result</div>
              <div className="result-preview">
                {resultUrl ? (
                  <img src={resultUrl} alt="generated full body" />
                ) : (
                  <span>{loading ? 'The AI is drawing the full body...' : 'The generated photo appears here.'}</span>
                )}
              </div>
              <button className="btn primary full" disabled={!result || loading} onClick={use}>
                Use this as my photo
              </button>
              <p className="muted small">
                Then pick any background in step 2: it is placed and matched automatically. AI can make mistakes, so
                check the face and hands.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
