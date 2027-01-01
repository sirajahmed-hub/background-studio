/** Tone / colour adjustments. Every value is 0 at "no change". */
export interface Adjust {
  exposure: number // -100..100  (±2 stops)
  brightness: number // -100..100 (mid-tone gamma)
  contrast: number // -100..100
  highlights: number // -100..100
  shadows: number // -100..100
  whites: number // -100..100
  blacks: number // -100..100
  saturation: number // -100..100
  vibrance: number // -100..100
  temperature: number // -100..100 (blue .. amber)
  tint: number // -100..100 (green .. magenta)
  hue: number // -180..180 degrees
}

export const DEFAULT_ADJUST: Adjust = {
  exposure: 0,
  brightness: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  saturation: 0,
  vibrance: 0,
  temperature: 0,
  tint: 0,
  hue: 0,
}

/** Automatic colour harmonisation of the subject to the background. */
export interface MatchParams {
  enabled: boolean
  amount: number // 0..100 master strength
  luminance: number // 0..100 match average brightness
  contrast: number // 0..100 match tonal range
  color: number // 0..100 match colour cast / ambient light
  region: 'local' | 'global' // sample background around the subject, or the whole frame
}

export interface EdgeParams {
  feather: number // 0..20 px soften the cut-out edge
  shift: number // -10..10 px shrink (-) / grow (+) the mask
  defringe: number // 0..100 remove old-background colour halo
}

export interface ShadowParams {
  color: string
  contact: { enabled: boolean; opacity: number; size: number; softness: number }
  cast: { enabled: boolean; opacity: number; angle: number; length: number; blur: number }
  drop: { enabled: boolean; opacity: number; angle: number; distance: number; blur: number }
  /** mirror image on a wet / polished floor */
  reflection: { enabled: boolean; opacity: number; fade: number }
}

export interface SubjectParams {
  assetId: string | null
  maskId: number // current mask snapshot
  aiMaskId: number // mask produced by AI / import, used by "Reset mask"
  visible: boolean
  x: number // centre, canvas px
  y: number
  scale: number // relative to the source image pixels
  rotation: number // degrees
  flipX: boolean
  opacity: number // 0..100
  edge: EdgeParams
  match: MatchParams
  adjust: Adjust
  blur: number // 0..10 px (match depth of field / softness)
  grain: number // 0..100 (match sensor noise)
  lightWrap: number // 0..100
  lightWrapSize: number // 1..60 px
  shadow: ShadowParams
  relight: RelightParams
  haze: HazeParams
}

export interface Credit {
  provider: string
  author: string
  authorUrl: string
  sourceUrl: string
  license: string
}

export interface BackgroundParams {
  kind: 'image' | 'color' | 'gradient'
  assetId: string | null
  color: string
  color2: string
  gradientAngle: number
  x: number // centre, canvas px
  y: number
  scale: number
  flipX: boolean
  adjust: Adjust
  blur: number // 0..40 px
  credit: Credit | null
  /** horizon (camera eye level) as a y position in the background image's pixels */
  horizon: number | null
  /** mask (in background-image pixels) of parts drawn IN FRONT of the subject */
  occlusionId: number | null
}

/** Re-light the subject to match the direction and colour of the scene's light. */
export interface RelightParams {
  enabled: boolean
  amount: number // 0..100 directional shading (lit side brighter, far side darker)
  rim: number // 0..100 rim / back light on the edges facing the light
  angle: number // degrees, direction TOWARDS the light (0 = right, -90 = up, 180 = left)
  color: string // colour of the light
}

/** Atmospheric haze: far-away things look lighter and lower in contrast. */
export interface HazeParams {
  amount: number // 0..100 extra haze set by hand
  auto: boolean // add haze automatically the farther back the subject stands
  color: string | null // null = taken from the scene near the horizon
}

/** Real-world sizes used to scale the subject with perspective. */
export interface SceneParams {
  perspective: boolean // size the subject from the horizon (auto-align, double-click, sliders)
  resizeOnDrag: boolean // while dragging, the size follows the ground (off = plain move)
  cameraHeight: number // metres above the ground the background was shot from
  subjectHeight: number // real height of the subject in metres
  /** how much the picture was enlarged beyond the background photo to keep the person's detail;
   *  pixel-sized effects (light wrap, shadow blur, background blur) are multiplied by it so the
   *  scene looks the same, only sharper. Missing in older projects = 1. */
  detail?: number
}

export interface GlobalParams {
  adjust: Adjust
  grain: number // 0..100 unify grain over the whole picture
  vignette: number // 0..100
}

export interface Doc {
  width: number
  height: number
  subject: SubjectParams
  background: BackgroundParams
  global: GlobalParams
  scene: SceneParams
}

export type Tool = 'move' | 'brush' | 'crop' | 'heal' | 'front' | 'cut'
/** how the "Select & cut" tool selects: drawn outline, clicked corners, box, or similar colour */
export type CutShape = 'lasso' | 'polygon' | 'box' | 'wand'

export interface CropRect {
  x: number
  y: number
  w: number
  h: number
}
