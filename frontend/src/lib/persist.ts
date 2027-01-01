/**
 * Autosave: the current project (settings + the images and masks it uses) is kept in
 * the browser's IndexedDB, so closing or refreshing the page does not lose work.
 * Nothing leaves the computer.
 */

import { defaultDoc } from '../store'
import type { Doc } from '../types'
import { addImage, addMask, getImage, getMask, maskRev } from './assets'
import { createCanvas, get2d } from './filters'
import { canvasToBlob } from './image'

const DB_NAME = 'background-studio'
const STORE = 'projects'
const KEY = 'last'

interface Saved {
  version: 1
  savedAt: number
  doc: Doc
  images: Record<string, Blob>
  masks: Record<string, Blob>
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE))
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  } finally {
    db.close()
  }
}

// Encoded copies are cached: images never change once created, masks change per stroke.
const encoded = new Map<string, Blob>()

async function encodeImage(id: string): Promise<Blob | null> {
  const hit = encoded.get('i' + id)
  if (hit) return hit
  const c = getImage(id)
  if (!c) return null
  const blob = await canvasToBlob(c, 'image/jpeg', 0.95)
  encoded.set('i' + id, blob)
  return blob
}

async function encodeMask(id: number): Promise<Blob | null> {
  const key = `m${id}:${maskRev(id)}`
  const hit = encoded.get(key)
  if (hit) return hit
  const c = getMask(id)
  if (!c) return null
  const blob = await canvasToBlob(c, 'image/png')
  encoded.set(key, blob)
  return blob
}

export function hasContent(doc: Doc): boolean {
  return !!doc.subject.assetId || doc.background.kind === 'image'
}

export async function saveProject(doc: Doc): Promise<void> {
  if (!hasContent(doc)) return
  const images: Record<string, Blob> = {}
  const masks: Record<string, Blob> = {}
  for (const id of [doc.subject.assetId, doc.background.assetId]) {
    if (id && !images[id]) {
      const b = await encodeImage(id)
      if (b) images[id] = b
    }
  }
  for (const id of [doc.subject.maskId, doc.subject.aiMaskId, doc.background.occlusionId]) {
    if (id && !masks[id]) {
      const b = await encodeMask(id)
      if (b) masks[id] = b
    }
  }
  const record: Saved = { version: 1, savedAt: Date.now(), doc, images, masks }
  await run('readwrite', (s) => s.put(record, KEY))
}

export async function savedInfo(): Promise<{ savedAt: number } | null> {
  try {
    const rec = (await run('readonly', (s) => s.get(KEY))) as Saved | undefined
    return rec && hasContent(rec.doc) ? { savedAt: rec.savedAt } : null
  } catch {
    return null
  }
}

export async function deleteSaved(): Promise<void> {
  try {
    await run('readwrite', (s) => s.delete(KEY))
  } catch {
    // nothing saved
  }
}

async function blobToCanvasKeepAlpha(blob: Blob): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(blob)
  const c = createCanvas(bmp.width, bmp.height)
  get2d(c).drawImage(bmp, 0, 0)
  bmp.close()
  return c
}

/** Fill in settings that did not exist yet when an older project was saved. */
function withDefaults<T>(defaults: T, saved: unknown): T {
  if (Array.isArray(defaults) || typeof defaults !== 'object' || defaults === null) {
    return (saved === undefined ? defaults : saved) as T
  }
  const out: Record<string, unknown> = { ...(defaults as Record<string, unknown>) }
  const src = (saved && typeof saved === 'object' ? saved : {}) as Record<string, unknown>
  for (const k of Object.keys(src)) {
    const dv = (defaults as Record<string, unknown>)[k]
    out[k] = dv !== null && typeof dv === 'object' && !Array.isArray(dv) ? withDefaults(dv, src[k]) : src[k]
  }
  return out as T
}

/** Load the saved project; image/mask ids are re-created and the document re-mapped. */
export async function restoreProject(): Promise<Doc | null> {
  const rec = (await run('readonly', (s) => s.get(KEY))) as Saved | undefined
  if (!rec) return null
  const imageIds = new Map<string, string>()
  for (const [oldId, blob] of Object.entries(rec.images)) {
    imageIds.set(oldId, addImage(await blobToCanvasKeepAlpha(blob)))
  }
  const maskIds = new Map<number, number>()
  for (const [oldId, blob] of Object.entries(rec.masks)) {
    maskIds.set(Number(oldId), addMask(await blobToCanvasKeepAlpha(blob)))
  }
  const doc = withDefaults(defaultDoc(), structuredClone(rec.doc))
  const img = (id: string | null) => (id ? (imageIds.get(id) ?? null) : null)
  const mask = (id: number | null) => (id ? (maskIds.get(id) ?? 0) : 0)
  doc.subject.assetId = img(doc.subject.assetId)
  doc.subject.maskId = mask(doc.subject.maskId)
  doc.subject.aiMaskId = mask(doc.subject.aiMaskId) || doc.subject.maskId
  doc.background.assetId = img(doc.background.assetId)
  doc.background.occlusionId = doc.background.occlusionId ? mask(doc.background.occlusionId) || null : null
  if (!doc.background.assetId && doc.background.kind === 'image') doc.background.kind = 'gradient'
  return doc
}
