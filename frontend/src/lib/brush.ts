import type { SubjectParams } from '../types'
import { getMask, touchMask } from './assets'
import { apply, subjectSourceMatrix } from './geometry'

/**
 * Paint into a mask snapshot along a segment given in document pixels.
 * Erase removes subject, restore brings original photo pixels back.
 */
export function paintMask(
  maskId: number,
  s: SubjectParams,
  from: { x: number; y: number } | null,
  to: { x: number; y: number },
  radiusDoc: number,
  hardness: number,
  mode: 'erase' | 'restore',
): void {
  const mask = getMask(maskId)
  if (!mask) return
  const ctx = mask.getContext('2d', { willReadFrequently: true })
  if (!ctx) return
  const inv = subjectSourceMatrix(s, mask.width, mask.height).inverse()
  const r = Math.max(0.5, radiusDoc / Math.max(1e-6, s.scale))
  const [x1, y1] = apply(inv, to.x, to.y)
  const [x0, y0] = from ? apply(inv, from.x, from.y) : [x1, y1]
  const dist = Math.hypot(x1 - x0, y1 - y0)
  const spacing = Math.max(0.5, r * 0.2)
  const steps = Math.max(1, Math.ceil(dist / spacing))
  const inner = Math.min(0.98, Math.max(0, hardness / 100)) * r

  ctx.save()
  ctx.globalCompositeOperation = mode === 'erase' ? 'destination-out' : 'source-over'
  for (let i = from ? 1 : 0; i <= steps; i++) {
    const t = i / steps
    const x = x0 + (x1 - x0) * t
    const y = y0 + (y1 - y0) * t
    const g = ctx.createRadialGradient(x, y, inner, x, y, r)
    g.addColorStop(0, 'rgba(255,255,255,1)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = g
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
  touchMask(maskId)
}
