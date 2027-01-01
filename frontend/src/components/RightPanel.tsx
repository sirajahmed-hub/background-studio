import { useState } from 'react'
import { Crop, Download, Eye, EyeOff, FlipHorizontal2, Footprints, RotateCcw, Scissors, Wand2 } from 'lucide-react'
import {
  autoAlign,
  autoMatch,
  exportImage,
  redetectHorizon,
  fitBackground,
  placeSubject,
  resetAdjust,
  setCanvasSize,
} from '../actions'
import { getImage } from '../lib/assets'
import { applyPerspective, isCutAtBottom } from '../lib/perspective'
import { type AdjustTarget, type RightTab, useEditor } from '../store'
import type { Adjust, Doc } from '../types'
import { ColorField, Section, Segmented, Slider, Toggle } from './ui'

type Up = (recipe: (d: Doc) => void, key?: string) => void

// ---------------------------------------------------------------------------------
// Match tab
// ---------------------------------------------------------------------------------

function MatchTab() {
  const s = useEditor((st) => st.doc.subject)
  const update: Up = useEditor((st) => st.update)
  const m = s.match
  const sh = s.shadow
  const disabled = !s.assetId
  const photoBg = useEditor((st) => st.doc.background.kind === 'image')

  return (
    <>
      <div className="automatch">
        <button className="btn primary big full" disabled={disabled} onClick={() => autoMatch()}>
          <Wand2 size={16} /> Auto match to background
        </button>
        <p className="muted small">
          Analyses the scene's light, colour, contrast, noise, sharpness and light direction, then sets everything below.
          Hold <kbd>\</kbd> or the Compare button to see the difference.
        </p>
      </div>

      <Section title="Colour & light matching">
        <Toggle label="Match subject to background" checked={m.enabled}
          onChange={(v) => update((d) => { d.subject.match.enabled = v })} />
        {!photoBg && (
          <p className="muted small">Colour matching starts once a photo background is chosen.</p>
        )}
        <Slider label="Overall strength" value={m.amount} min={0} max={100} unit="%" defaultValue={100} disabled={!m.enabled}
          onChange={(v) => update((d) => { d.subject.match.amount = v }, 'm.amount')} />
        <Slider label="Exposure (brightness of the light)" value={m.luminance} min={0} max={100} unit="%" defaultValue={70} disabled={!m.enabled}
          hint="Adapts the subject to how bright the scene's light is (sunny, shade, dusk, night). Skin and clothes keep their own colours."
          onChange={(v) => update((d) => { d.subject.match.luminance = v }, 'm.lum')} />
        <Slider label="Contrast of the light" value={m.contrast} min={0} max={100} unit="%" defaultValue={30} disabled={!m.enabled}
          hint="Harsh sun gives more contrast, overcast or shade less"
          onChange={(v) => update((d) => { d.subject.match.contrast = v }, 'm.con')} />
        <Slider label="Light colour (white balance)" value={m.color} min={0} max={100} unit="%" defaultValue={60} disabled={!m.enabled}
          hint="Takes on the colour of the scene's light (warm sunset, cool shade, orange street lamps...)"
          onChange={(v) => update((d) => { d.subject.match.color = v }, 'm.col')} />
        <div className="field-row">
          <span>Sample light from</span>
          <Segmented small value={m.region}
            onChange={(v) => update((d) => { d.subject.match.region = v })}
            options={[
              { value: 'local', label: 'Around subject' },
              { value: 'global', label: 'Whole scene' },
            ]} />
        </div>
      </Section>

      <Section title="Blend into the scene">
        <Slider label="Light wrap" value={s.lightWrap} min={0} max={100} unit="%" defaultValue={25}
          hint="Background light spilling over the subject's edges - the #1 trick to hide a cut-out"
          onChange={(v) => update((d) => { d.subject.lightWrap = v }, 'lw')} />
        <Slider label="Light wrap width" value={s.lightWrapSize} min={1} max={60} unit="px" defaultValue={12}
          onChange={(v) => update((d) => { d.subject.lightWrapSize = v }, 'lws')} />
        <Slider label="Subject softness (depth)" value={s.blur} min={0} max={10} step={0.1} unit="px" defaultValue={0}
          hint="Match the scene's focus / resolution"
          onChange={(v) => update((d) => { d.subject.blur = v }, 's.blur')} />
        <Slider label="Subject grain (noise)" value={s.grain} min={0} max={100} unit="%" defaultValue={0}
          hint="Match the camera noise of the background"
          onChange={(v) => update((d) => { d.subject.grain = v }, 's.grain')} />
      </Section>

      <Section title="Scene light (re-light the subject)">
        <Toggle label="Re-light to match the scene" checked={s.relight.enabled}
          hint="Shades the subject from the direction of the scene's light and adds a rim of light on that side"
          onChange={(v) => update((d) => { d.subject.relight.enabled = v })} />
        {s.relight.enabled && (
          <div className="indent">
            <Slider label="Light direction" value={s.relight.angle} min={-180} max={180} unit="°" defaultValue={-120}
              hint="-90 = from above, 180 = from the left, 0 = from the right, -150 = upper left"
              onChange={(v) => update((d) => { d.subject.relight.angle = v }, 'rl.a')} />
            <Slider label="Shading" value={s.relight.amount} min={0} max={100} unit="%" defaultValue={35}
              onChange={(v) => update((d) => { d.subject.relight.amount = v }, 'rl.s')} />
            <Slider label="Rim light" value={s.relight.rim} min={0} max={100} unit="%" defaultValue={30}
              hint="Bright edge where light comes from behind (sunsets, windows, stage lights)"
              onChange={(v) => update((d) => { d.subject.relight.rim = v }, 'rl.r')} />
            <ColorField label="Light colour" value={s.relight.color}
              onChange={(v) => update((d) => { d.subject.relight.color = v }, 'rl.c')} />
          </div>
        )}
      </Section>

      <Section title="Distance haze (depth)">
        <Toggle label="Add haze when standing far away" checked={s.haze.auto}
          hint="Far-away things look lighter and softer in real photos. Uses the horizon line."
          onChange={(v) => update((d) => { d.subject.haze.auto = v })} />
        <Slider label="Extra haze" value={s.haze.amount} min={0} max={80} unit="%" defaultValue={0}
          hint="Mist, smog, dust or fog in the scene"
          onChange={(v) => update((d) => { d.subject.haze.amount = v }, 'hz.a')} />
        <div className="btn-row">
          <ColorField label="Haze colour" value={s.haze.color ?? '#c8d0d8'}
            onChange={(v) => update((d) => { d.subject.haze.color = v }, 'hz.c')} />
          {s.haze.color && (
            <button className="btn small" onClick={() => update((d) => { d.subject.haze.color = null })}>
              Auto colour
            </button>
          )}
        </div>
      </Section>

      <Section title="Shadows">
        <ColorField label="Shadow colour" value={sh.color}
          onChange={(v) => update((d) => { d.subject.shadow.color = v }, 'sh.color')} />

        <Toggle label="Contact shadow (under feet / object)" checked={sh.contact.enabled}
          onChange={(v) => update((d) => { d.subject.shadow.contact.enabled = v })} />
        {sh.contact.enabled && (
          <div className="indent">
            <Slider label="Opacity" value={sh.contact.opacity} min={0} max={100} unit="%" defaultValue={45}
              onChange={(v) => update((d) => { d.subject.shadow.contact.opacity = v }, 'sc.o')} />
            <Slider label="Width" value={sh.contact.size} min={10} max={200} unit="%" defaultValue={70}
              onChange={(v) => update((d) => { d.subject.shadow.contact.size = v }, 'sc.s')} />
            <Slider label="Softness" value={sh.contact.softness} min={0} max={100} unit="%" defaultValue={60}
              onChange={(v) => update((d) => { d.subject.shadow.contact.softness = v }, 'sc.f')} />
          </div>
        )}

        <Toggle label="Cast shadow (on the ground)" checked={sh.cast.enabled}
          onChange={(v) => update((d) => { d.subject.shadow.cast.enabled = v })} />
        {sh.cast.enabled && (
          <div className="indent">
            <Slider label="Opacity" value={sh.cast.opacity} min={0} max={100} unit="%" defaultValue={40}
              onChange={(v) => update((d) => { d.subject.shadow.cast.opacity = v }, 'cs.o')} />
            <Slider label="Direction" value={sh.cast.angle} min={-75} max={75} unit="°" defaultValue={-35}
              onChange={(v) => update((d) => { d.subject.shadow.cast.angle = v }, 'cs.a')} />
            <Slider label="Length" value={sh.cast.length} min={-150} max={150} unit="%" defaultValue={55}
              hint="Positive = behind the subject (light in front), negative = toward the camera (backlight)"
              onChange={(v) => update((d) => { d.subject.shadow.cast.length = v }, 'cs.l')} />
            <Slider label="Blur" value={sh.cast.blur} min={0} max={60} unit="px" defaultValue={10}
              onChange={(v) => update((d) => { d.subject.shadow.cast.blur = v }, 'cs.b')} />
          </div>
        )}

        <Toggle label="Floor reflection (wet or polished floor)" checked={sh.reflection.enabled}
          hint="Mirror image under the feet, for marble, tiles, water or wet streets"
          onChange={(v) => update((d) => { d.subject.shadow.reflection.enabled = v })} />
        {sh.reflection.enabled && (
          <div className="indent">
            <Slider label="Strength" value={sh.reflection.opacity} min={0} max={100} unit="%" defaultValue={30}
              onChange={(v) => update((d) => { d.subject.shadow.reflection.opacity = v }, 'rf.o')} />
            <Slider label="Length" value={sh.reflection.fade} min={5} max={100} unit="%" defaultValue={45}
              onChange={(v) => update((d) => { d.subject.shadow.reflection.fade = v }, 'rf.f')} />
          </div>
        )}

        <Toggle label="Drop shadow (against a wall)" checked={sh.drop.enabled}
          onChange={(v) => update((d) => { d.subject.shadow.drop.enabled = v })} />
        {sh.drop.enabled && (
          <div className="indent">
            <Slider label="Opacity" value={sh.drop.opacity} min={0} max={100} unit="%" defaultValue={35}
              onChange={(v) => update((d) => { d.subject.shadow.drop.opacity = v }, 'ds.o')} />
            <Slider label="Angle" value={sh.drop.angle} min={0} max={360} unit="°" defaultValue={60}
              onChange={(v) => update((d) => { d.subject.shadow.drop.angle = v }, 'ds.a')} />
            <Slider label="Distance" value={sh.drop.distance} min={0} max={200} unit="px" defaultValue={18}
              onChange={(v) => update((d) => { d.subject.shadow.drop.distance = v }, 'ds.d')} />
            <Slider label="Blur" value={sh.drop.blur} min={0} max={80} unit="px" defaultValue={16}
              onChange={(v) => update((d) => { d.subject.shadow.drop.blur = v }, 'ds.b')} />
          </div>
        )}
      </Section>
    </>
  )
}

// ---------------------------------------------------------------------------------
// Adjust tab
// ---------------------------------------------------------------------------------

const LIGHT: { k: keyof Adjust; label: string; min?: number; max?: number }[] = [
  { k: 'exposure', label: 'Exposure' },
  { k: 'brightness', label: 'Brightness' },
  { k: 'contrast', label: 'Contrast' },
  { k: 'highlights', label: 'Highlights' },
  { k: 'shadows', label: 'Shadows' },
  { k: 'whites', label: 'Whites' },
  { k: 'blacks', label: 'Blacks' },
]
const COLOR: { k: keyof Adjust; label: string; min?: number; max?: number }[] = [
  { k: 'temperature', label: 'Temperature' },
  { k: 'tint', label: 'Tint' },
  { k: 'saturation', label: 'Saturation' },
  { k: 'vibrance', label: 'Vibrance' },
  { k: 'hue', label: 'Hue', min: -180, max: 180 },
]

function AdjustTab() {
  const target = useEditor((st) => st.adjustTarget)
  const setUI = useEditor((st) => st.setUI)
  const doc = useEditor((st) => st.doc)
  const update: Up = useEditor((st) => st.update)

  const adjust = target === 'subject' ? doc.subject.adjust : target === 'background' ? doc.background.adjust : doc.global.adjust
  const setAdj = (k: keyof Adjust, v: number) =>
    update((d) => {
      const a = target === 'subject' ? d.subject.adjust : target === 'background' ? d.background.adjust : d.global.adjust
      a[k] = v
    }, `adj.${target}.${k}`)

  const row = (f: { k: keyof Adjust; label: string; min?: number; max?: number }) => (
    <Slider key={f.k} label={f.label} value={adjust[f.k]} min={f.min ?? -100} max={f.max ?? 100}
      onChange={(v) => setAdj(f.k, v)} />
  )

  return (
    <>
      <div className="tab-intro">
        <Segmented<AdjustTarget>
          value={target}
          onChange={(v) => setUI({ adjustTarget: v })}
          options={[
            { value: 'subject', label: 'Subject' },
            { value: 'background', label: 'Background' },
            { value: 'global', label: 'Whole image' },
          ]}
        />
        <button className="btn small" onClick={() => resetAdjust(target)} title="Reset these adjustments">
          <RotateCcw size={13} /> Reset
        </button>
      </div>
      <Section title="Light">{LIGHT.map(row)}</Section>
      <Section title="Colour">{COLOR.map(row)}</Section>
      {target === 'background' && (
        <Section title="Background effects">
          <Slider label="Blur (depth of field)" value={doc.background.blur} min={0} max={40} step={0.5} unit="px"
            hint="Blur the background like a portrait lens"
            onChange={(v) => update((d) => { d.background.blur = v }, 'bg.blur')} />
        </Section>
      )}
      {target === 'global' && (
        <Section title="Finishing">
          <Slider label="Film grain (unifies both layers)" value={doc.global.grain} min={0} max={100} unit="%"
            onChange={(v) => update((d) => { d.global.grain = v }, 'g.grain')} />
          <Slider label="Vignette" value={doc.global.vignette} min={0} max={100} unit="%"
            onChange={(v) => update((d) => { d.global.vignette = v }, 'g.vig')} />
        </Section>
      )}
      <p className="muted small pad">Double-click any slider to reset it.</p>
    </>
  )
}

// ---------------------------------------------------------------------------------
// Layout tab
// ---------------------------------------------------------------------------------

const PRESETS: { label: string; w: number; h: number }[] = [
  { label: 'Square 1080 x 1080', w: 1080, h: 1080 },
  { label: 'Portrait 4:5 1080 x 1350', w: 1080, h: 1350 },
  { label: 'Story 1080 x 1920', w: 1080, h: 1920 },
  { label: 'Full HD 1920 x 1080', w: 1920, h: 1080 },
  { label: '4K 3840 x 2160', w: 3840, h: 2160 },
  { label: 'Passport 600 x 600', w: 600, h: 600 },
  { label: 'A4 300dpi 2480 x 3508', w: 2480, h: 3508 },
]

function NumberField({ label, value, onChange, step = 1 }: { label: string; value: number; onChange: (v: number) => void; step?: number }) {
  return (
    <label className="num-field">
      <span>{label}</span>
      <input type="number" step={step} value={Math.round(value * 100) / 100}
        onChange={(e) => {
          const v = Number(e.target.value)
          if (!Number.isNaN(v)) onChange(v)
        }} />
    </label>
  )
}

function LayoutTab() {
  const doc = useEditor((st) => st.doc)
  const update: Up = useEditor((st) => st.update)
  const setUI = useEditor((st) => st.setUI)
  const s = doc.subject
  const bg = doc.background
  const bgImg = getImage(bg.assetId)
  const [w, setW] = useState(doc.width)
  const [h, setH] = useState(doc.height)
  const [synced, setSynced] = useState(`${doc.width}x${doc.height}`)
  if (synced !== `${doc.width}x${doc.height}`) {
    setSynced(`${doc.width}x${doc.height}`)
    setW(doc.width)
    setH(doc.height)
  }
  const cover = bgImg ? Math.max(doc.width / bgImg.width, doc.height / bgImg.height) : 1
  const showHorizon = useEditor((st) => st.showHorizon)
  const sc = doc.scene
  const cut = s.assetId ? isCutAtBottom(doc) : false

  return (
    <>
      {s.assetId && bg.kind === 'image' && (
        <Section title="Ground & perspective">
          <button className="btn primary full" onClick={() => autoAlign()}>
            <Footprints size={14} /> Auto-align to the scene
          </button>
          {cut ? (
            <p className="muted small">
              Your photo is cut above the feet (head and shoulders), so it is placed at the bottom of the frame instead
              of on the ground.
            </p>
          ) : (
            <>
              <Toggle
                label="Resize while dragging (size follows the ground)"
                checked={sc.resizeOnDrag}
                onChange={(v) => update((d) => { d.scene.resizeOnDrag = v })}
                hint="Off: dragging just moves the subject. On: dragging it up the ground makes it smaller, like a real photo (hold Shift to move without resizing)."
              />
              <Toggle label="Show horizon line" checked={showHorizon} onChange={(v) => setUI({ showHorizon: v })} />
              <Slider label="Camera height" value={sc.cameraHeight} min={0.3} max={3} step={0.05} unit=" m" defaultValue={1.5}
                hint="How high the background photo was taken from (eye level is about 1.5 m)"
                onChange={(v) => update((d) => { d.scene.cameraHeight = v; applyPerspective(d) }, 'scene.cam')} />
              <Slider label="Subject's real height" value={sc.subjectHeight} min={0.2} max={2.5} step={0.01} unit=" m" defaultValue={1.75}
                hint="Person ~1.6-1.9 m, child ~1.1 m, dog ~0.6 m"
                onChange={(v) => update((d) => { d.scene.subjectHeight = v; applyPerspective(d) }, 'scene.subj')} />
              <button className="btn small" onClick={redetectHorizon}>Re-detect horizon</button>
              <p className="muted small">
                Drag the yellow horizon line to where the ground meets the far distance (camera eye level).
                Double-click anywhere on the ground to stand the subject there.
              </p>
            </>
          )}
        </Section>
      )}

      {s.assetId && (
        <Section title="Subject">
          <div className="btn-row">
            <button className="btn small" onClick={() => placeSubject('smart')} title="Stand on the ground, centred">Stand on ground</button>
            <button className="btn small" onClick={() => placeSubject('center')}>Centre</button>
            <button className="btn small" onClick={() => placeSubject('fit')}>Fit height</button>
          </div>
          <div className="grid2">
            <NumberField label="X" value={s.x} onChange={(v) => update((d) => { d.subject.x = v }, 's.x')} />
            <NumberField label="Y" value={s.y} onChange={(v) => update((d) => { d.subject.y = v }, 's.y')} />
          </div>
          <Slider label="Size" value={Math.round(s.scale * 1000) / 10} min={1} max={400} step={0.1} unit="%" defaultValue={100}
            onChange={(v) => update((d) => { d.subject.scale = Math.max(0.01, v / 100) }, 's.scale')} />
          <Slider label="Rotation" value={s.rotation} min={-180} max={180} step={0.5} unit="°"
            onChange={(v) => update((d) => { d.subject.rotation = v }, 's.rot')} />
          <Slider label="Opacity" value={s.opacity} min={0} max={100} unit="%" defaultValue={100}
            onChange={(v) => update((d) => { d.subject.opacity = v }, 's.op')} />
          <div className="btn-row">
            <button className="btn small" onClick={() => update((d) => { d.subject.flipX = !d.subject.flipX })}>
              <FlipHorizontal2 size={13} /> Flip
            </button>
            <button className="btn small" onClick={() => update((d) => { d.subject.visible = !d.subject.visible })}>
              {s.visible ? <EyeOff size={13} /> : <Eye size={13} />} {s.visible ? 'Hide' : 'Show'}
            </button>
          </div>
        </Section>
      )}

      {bg.kind === 'image' && bgImg && (
        <Section title="Background placement">
          <div className="btn-row">
            <button className="btn small" onClick={() => fitBackground('cover')}>Fill frame</button>
            <button className="btn small" onClick={() => fitBackground('contain')}>Fit inside</button>
            <button className="btn small" onClick={() => update((d) => { d.background.flipX = !d.background.flipX })}>
              <FlipHorizontal2 size={13} /> Flip
            </button>
          </div>
          <Slider label="Zoom" value={Math.round((bg.scale / cover) * 100)} min={20} max={400} unit="%" defaultValue={100}
            onChange={(v) => update((d) => { d.background.scale = (cover * v) / 100 }, 'bg.zoom')} />
          <p className="muted small">Drag the background on the canvas (outside the subject) to reposition it.</p>
        </Section>
      )}

      <Section title="Canvas size & crop">
        <button className="btn full" onClick={() => setUI({ tool: 'crop', crop: { x: 0, y: 0, w: doc.width, h: doc.height }, cropAspect: null })}>
          <Crop size={14} /> Crop...
        </button>
        <select
          value=""
          onChange={(e) => {
            const p = PRESETS[Number(e.target.value)]
            if (p) setCanvasSize(p.w, p.h)
          }}
        >
          <option value="">Resize canvas to a preset...</option>
          {PRESETS.map((p, i) => (
            <option key={p.label} value={i}>
              {p.label}
            </option>
          ))}
        </select>
        <div className="grid2 align-end">
          <NumberField label="Width" value={w} onChange={setW} />
          <NumberField label="Height" value={h} onChange={setH} />
        </div>
        <div className="btn-row">
          <button className="btn small" onClick={() => setCanvasSize(w, h)}>Apply size</button>
          {bgImg && (
            <button className="btn small" onClick={() => setCanvasSize(bgImg.width, bgImg.height)}>
              Background's size
            </button>
          )}
        </div>
      </Section>
    </>
  )
}

// ---------------------------------------------------------------------------------
// Export tab
// ---------------------------------------------------------------------------------

function ExportTab() {
  const doc = useEditor((st) => st.doc)
  const [format, setFormat] = useState<'png' | 'jpeg' | 'webp'>('jpeg')
  const [quality, setQuality] = useState(95)
  const [pct, setPct] = useState(100)
  const outW = Math.round((doc.width * pct) / 100)
  const outH = Math.round((doc.height * pct) / 100)
  return (
    <>
      <Section title="Download">
        <Segmented value={format} onChange={setFormat}
          options={[
            { value: 'jpeg', label: 'JPG' },
            { value: 'png', label: 'PNG' },
            { value: 'webp', label: 'WebP' },
          ]} />
        {format !== 'png' && (
          <Slider label="Quality" value={quality} min={50} max={100} unit="%" defaultValue={95} onChange={setQuality} />
        )}
        <Slider label="Output size" value={pct} min={10} max={200} unit="%" defaultValue={100} onChange={setPct} />
        <p className="muted small">
          {outW} x {outH} px {pct > 100 && '(upscaled)'}
        </p>
        <button className="btn primary big full" disabled={!doc.subject.assetId && doc.background.kind !== 'image'}
          onClick={() => exportImage({ format, quality, scale: pct / 100 })}>
          <Download size={16} /> Download image
        </button>
        <button className="btn full" disabled={!doc.subject.assetId}
          onClick={() => exportImage({ format: 'png', quality: 100, scale: pct / 100, subjectOnly: true })}>
          <Scissors size={14} /> Download cut-out only (transparent PNG)
        </button>
      </Section>
      {doc.background.credit && (
        <p className="muted small pad">
          Background: {doc.background.credit.license} by {doc.background.credit.author || 'unknown'} ({doc.background.credit.provider}).
          Check the licence before commercial use and credit the author where required.
        </p>
      )}
    </>
  )
}

export function RightPanel() {
  const tab = useEditor((st) => st.rightTab)
  const setUI = useEditor((st) => st.setUI)
  return (
    <aside className="panel right">
      <div className="tabs">
        {(
          [
            ['match', 'Match'],
            ['adjust', 'Adjust'],
            ['layout', 'Layout'],
            ['export', 'Export'],
          ] as [RightTab, string][]
        ).map(([k, label]) => (
          <button key={k} className={tab === k ? 'active' : ''} onClick={() => setUI({ rightTab: k })}>
            {label}
          </button>
        ))}
      </div>
      <div className="tab-body">
        {tab === 'match' && <MatchTab />}
        {tab === 'adjust' && <AdjustTab />}
        {tab === 'layout' && <LayoutTab />}
        {tab === 'export' && <ExportTab />}
      </div>
    </aside>
  )
}
