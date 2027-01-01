/**
 * "In front of the subject" mask: parts of the background (a railing, a table, grass
 * over the shoes...) that should cover the subject. Stored like the cut-out masks
 * (white, alpha = coverage) but in the background image's pixel space, so it follows
 * the background when it is moved or zoomed, and every stroke is undoable.
 */

import type { BackgroundParams } from '../types'
import { addMask, cloneMask, getMask, touchMask } from './assets'
import { createCanvas } from './filters'
import { docToBackground } from './healmask'

/** A fresh mask snapshot for a new stroke (copy of the current one, or empty). */
export function beginOcclusionStroke(currentId: number | null, img: HTMLCanvasElement): number {
  if (currentId && getMask(currentId)) return cloneMask(currentId)
  return addMask(createCanvas(img.width, img.height))
}

export function paintOcclusion(
  maskId: number,
  bg: BackgroundParams,
  img: HTMLCanvasElement,
  from: { x: number; y: number } | null,
  to: { x: number; y: number },
  radiusDoc: number,
  hardness: number,
  erase: boolean,
): void {
  const mask = getMask(maskId)
  const ctx = mask?.getContext('2d', { willReadFrequently: true })
  if (!mask || !ctx) return
  const r = Math.max(1, radiusDoc / bg.scale)
  const [x1, y1] = docToBackground(bg, img, to.x, to.y)
  const [x0, y0] = from ? docToBackground(bg, img, from.x, from.y) : [x1, y1]
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / Math.max(0.5, r * 0.2)))
  const inner = Math.min(0.98, Math.max(0, hardness / 100)) * r
  ctx.save()
  ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over'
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
