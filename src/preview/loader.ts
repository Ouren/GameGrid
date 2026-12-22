/**
 * Unified server-side preview loader (`src/preview/loader.ts`).
 * Provides per-pass cached `files` / `file-metadata` loading (single + chunked batch),
 * canonical preview extension sets, and cooperative deadline/yield helpers.
 * Never touches `fs` or imports Three.js.
 */
import type { Payload } from 'payload'

import { BROWSER_IMAGE_EXTS } from '@/engine/image/exts'

export type PreviewId = string | number

export interface PreviewFileRow {
  id: PreviewId
  name: string
  relPath?: string
  ext?: string | null
  class: string
  status: string
  size?: number
}

/** Canonical browser-renderable image extensions for preview dispatch and GameMaker resources. */
export const PREVIEW_IMAGE_EXTS: ReadonlySet<string> = BROWSER_IMAGE_EXTS

/** Canonical audio extensions supported across preview dispatch and GameMaker sounds. */
export const PREVIEW_AUDIO_EXTS: ReadonlySet<string> = new Set([
  'wav',
  'wave',
  'ogg',
  'opus',
  'mp3',
  'flac',
  'aif',
  'aiff',
  'aifc',
  'm4a',
])

/** After this long a search lets the server's other work run before going on. */
export const YIELD_MS = 15

const CHUNK = 400
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const keyId = (id: PreviewId): string => String(id)

/** `work`, or a rejection as soon as `signal` aborts. The work itself is left to stop by itself. */
export function within<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Error('the lookup took too long'))
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

/**
 * A time limit that is looked at, not waited for: a chain of database queries can settle in
 * microtasks alone, where no timer ever fires. Now and then it also lets the server's other work run.
 * The returned check throws once the time is spent.
 */
export function deadline(limitMs: number): () => Promise<void> {
  const end = performance.now() + limitMs
  let yielded = performance.now()
  return async () => {
    if (performance.now() - yielded >= YIELD_MS) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      yielded = performance.now()
    }
    if (performance.now() >= end) throw new LookupTimeoutError()
  }
}

class LookupTimeoutError extends Error {
  override name = 'LookupTimeoutError'
  constructor() {
    super('the lookup took too long')
  }
}

/** Per-request cached loader for `files` and `file-metadata` docs during preview resolution. */
export function createPreviewLoader(payload: Payload) {
  const fileCache = new Map<string, PreviewFileRow | null>()
  const metaCache = new Map<string, Record<string, unknown> | null>()

  const getFile = async (id: PreviewId): Promise<PreviewFileRow | null> => {
    const key = String(id)
    if (fileCache.has(key)) return fileCache.get(key) ?? null
    const res = await payload
      .find({ collection: 'files', where: { id: { equals: id } }, depth: 0, limit: 1, overrideAccess: true })
      .catch(() => null)
    const doc = (res?.docs[0] as unknown as PreviewFileRow | undefined) ?? null
    fileCache.set(key, doc)
    return doc
  }

  const getMeta = async (id: PreviewId, analyzer: string): Promise<Record<string, unknown> | null> => {
    const key = `${analyzer}:${String(id)}`
    if (metaCache.has(key)) return metaCache.get(key) ?? null
    const res = await payload
      .find({
        collection: 'file-metadata',
        where: { and: [{ fileRecordId: { equals: keyId(id) } }, { analyzer: { equals: analyzer } }] },
        depth: 0,
        limit: 1,
        pagination: false,
        overrideAccess: true,
      })
      .catch(() => null)
    const row = res?.docs[0] as unknown as { error?: string | null; data?: unknown } | undefined
    const data = row && !row.error && isObj(row.data) ? row.data : null
    metaCache.set(key, data)
    return data
  }

  const preloadFiles = async (ids: readonly PreviewId[]): Promise<void> => {
    const missing = [...new Set(ids.map(String))].filter((k) => !fileCache.has(k))
    for (let i = 0; i < missing.length; i += CHUNK) {
      const chunk = missing.slice(i, i + CHUNK)
      const res = await payload
        .find({
          collection: 'files',
          where: { id: { in: chunk } },
          depth: 0,
          limit: chunk.length,
          pagination: false,
          overrideAccess: true,
        })
        .catch(() => null)
      for (const k of chunk) fileCache.set(k, null)
      for (const d of res?.docs ?? []) {
        fileCache.set(String(d.id), d as unknown as PreviewFileRow)
      }
    }
  }

  const getFilesMany = async (ids: readonly PreviewId[]): Promise<Map<string, PreviewFileRow>> => {
    await preloadFiles(ids)
    const out = new Map<string, PreviewFileRow>()
    for (const id of ids) {
      const key = String(id)
      const doc = fileCache.get(key)
      if (doc) out.set(key, doc)
    }
    return out
  }

  const getMetaMany = async (ids: readonly PreviewId[], analyzer: string): Promise<Map<string, Record<string, unknown>>> => {
    const uniqueKeys = [...new Set(ids.map(String))]
    const missing = uniqueKeys.filter((k) => !metaCache.has(`${analyzer}:${k}`))
    for (let i = 0; i < missing.length; i += CHUNK) {
      const chunk = missing.slice(i, i + CHUNK)
      const res = await payload
        .find({
          collection: 'file-metadata',
          where: { and: [{ fileRecordId: { in: chunk } }, { analyzer: { equals: analyzer } }] },
          depth: 0,
          limit: chunk.length,
          pagination: false,
          overrideAccess: true,
        })
        .catch(() => null)
      for (const k of chunk) metaCache.set(`${analyzer}:${k}`, null)
      for (const row of (res?.docs ?? []) as unknown as { fileRecordId: string; error?: string | null; data?: unknown }[]) {
        if (!row.error && isObj(row.data)) {
          metaCache.set(`${analyzer}:${String(row.fileRecordId)}`, row.data)
        }
      }
    }
    const out = new Map<string, Record<string, unknown>>()
    for (const k of uniqueKeys) {
      const data = metaCache.get(`${analyzer}:${k}`)
      if (data) out.set(k, data)
    }
    return out
  }

  return { getFile, getMeta, preloadFiles, getFilesMany, getMetaMany }
}
