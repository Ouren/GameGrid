/**
 * FileAccess: how every area other than the indexer reads indexed files. Callers hold a `files`
 * record id, never a path. Reads go through the storage adapter, so the adapter's guards (code
 * files, links, real-path containment) apply on top of the checks here.
 *
 * Contract: docs/contracts/step-5-analysis.md §1. `get` returns null only when no record exists;
 * a record that is code or not present is refused with a typed error.
 */
import type { Payload } from 'payload'

import { isCodeFile, scriptPreviewLanguageForExt } from '../lib/codeFiles'
import { toStorageSource } from '../model/folderSources'
import type { File as FileDoc } from '../payload-types'
import { identityKey } from './paths'
import type { MountedRoot, RelPath, StorageAdapter } from './types'

export type { FileDoc }

export class FileNotFoundError extends Error {
  readonly code = 'FILE_NOT_FOUND' as const
  constructor(what: string) {
    super(`File not found, or not present on disk: ${what}`)
    this.name = 'FileNotFoundError'
  }
}
export class CodeFileExcludedError extends Error {
  readonly code = 'CODE_FILE_EXCLUDED' as const
  constructor(what: string) {
    super(`Code files are tracked but never read or parsed: ${what}`)
    this.name = 'CodeFileExcludedError'
  }
}
export class OffLimitsRefError extends Error {
  readonly code = 'OFF_LIMITS_REF' as const
  constructor(ref: string, why: string) {
    super(`Reference ${JSON.stringify(ref.slice(0, 200))} is not allowed: ${why}`)
    this.name = 'OffLimitsRefError'
  }
}

export interface FileAccess {
  get(fileRecordId: string | number): Promise<FileDoc | null>
  openRead(fileRecordId: string | number, range?: { start: number; end?: number }): Promise<ReadableStream<Uint8Array>>
  readBytes(fileRecordId: string | number, maxBytes?: number): Promise<Uint8Array>
  /** Bounded leading slice strictly for the read-only text viewer (permits listed script extensions; keeps all other reads blocked). */
  readTextPreviewSlice?(fileRecordId: string | number, maxBytes: number): Promise<{ doc: FileDoc; bytes: Uint8Array; totalBytes: number }>
  /** `ref` is untrusted: URI-decoded, resolved against the file's folder, kept inside the root, and only an indexed record is returned. */
  resolveSibling(fileRecordId: string | number, ref: string): Promise<FileDoc | null>
  /**
   * `resolveSibling` for many refs at once: the base record and root are loaded once and the index is
   * queried in chunks. Result i answers refs[i]. Each ref passes the same `resolveRef` containment;
   * a refused ref, an unindexed or not-present file, a link and a code file all give null.
   */
  resolveSiblings(fileRecordId: string | number, refs: readonly string[]): Promise<(FileDoc | null)[]>
  /**
   * The real OS path of a present file inside its root, or null when there is none (missing, not
   * present, outside the root, a link, or a backend without local paths). Code files ARE returned:
   * the caller decides what may be done with one (revealing is harmless, opening is not). Only for
   * the OS shell integration: never store, log or send this to a page.
   */
  osPath(fileRecordId: string | number): Promise<{ path: string; isCode: boolean } | null>
  close(): Promise<void>
}

/** identityKey values per query in resolveSiblings. */
const SIBLING_CHUNK = 400

const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/

/**
 * Turns an untrusted reference into a root-relative path, relative to the folder holding `baseRel`.
 * Throws OffLimitsRefError for schemes, absolute paths, backslashes, query/fragment parts, and
 * anything that climbs out of the root.
 */
export function resolveRef(baseRel: string, ref: string): string {
  if (typeof ref !== 'string' || ref === '') throw new OffLimitsRefError(String(ref), 'empty')
  if (ref.length > 1024) throw new OffLimitsRefError(ref, 'too long')
  // Check the raw form first (a scheme or "?" is never part of a plain file reference)...
  if (SCHEME.test(ref)) throw new OffLimitsRefError(ref, 'has a URL scheme')
  if (/[?#]/.test(ref)) throw new OffLimitsRefError(ref, 'has a query or fragment')
  let decoded: string
  try {
    decoded = decodeURIComponent(ref)
  } catch {
    throw new OffLimitsRefError(ref, 'is not valid percent-encoding')
  }
  // ...then again after decoding (%3A, %2F, %5C and friends), once only.
  if (/[\u0000-\u001f]/.test(decoded)) throw new OffLimitsRefError(ref, 'has control characters')
  if (SCHEME.test(decoded)) throw new OffLimitsRefError(ref, 'has a URL scheme')
  if (decoded.includes('\\')) throw new OffLimitsRefError(ref, 'has a backslash')
  if (decoded.startsWith('/')) throw new OffLimitsRefError(ref, 'is absolute')
  const last = decoded.slice(decoded.lastIndexOf('/') + 1)
  if (last === '.' || last === '..') throw new OffLimitsRefError(ref, 'names a folder, not a file')
  const out = baseRel.split('/').slice(0, -1) // the file's folder
  for (const seg of decoded.split('/')) {
    if (seg === '') throw new OffLimitsRefError(ref, 'has an empty path segment')
    if (seg === '.') continue
    if (seg === '..') {
      if (out.length === 0) throw new OffLimitsRefError(ref, 'leaves the root')
      out.pop()
    } else {
      out.push(seg)
    }
  }
  if (out.length === 0) throw new OffLimitsRefError(ref, 'does not name a file')
  return out.join('/')
}

export function createFileAccess(opts: { payload: Payload; adapter: StorageAdapter }): FileAccess {
  const { payload, adapter } = opts
  const mounts = new Map<string, Promise<MountedRoot>>()

  function rootFor(sourceId: string): Promise<MountedRoot> {
    let m = mounts.get(sourceId)
    if (!m) {
      m = (async () => {
        let doc
        try {
          doc = await payload.findByID({ collection: 'folder-sources', id: sourceId, depth: 0 })
        } catch {
          throw new FileNotFoundError(`folder source ${sourceId}`)
        }
        return adapter.mount(toStorageSource(doc))
      })()
      mounts.set(sourceId, m)
      m.catch(() => mounts.delete(sourceId)) // a failed mount is retried next time
    }
    return m
  }

  async function record(id: string | number): Promise<FileDoc | null> {
    try {
      return await payload.findByID({ collection: 'files', id, depth: 0 })
    } catch {
      return null
    }
  }

  /** A record that may be read: it exists, is present, and is not code. */
  function readable(doc: FileDoc | null, id: string | number): FileDoc {
    if (!doc) throw new FileNotFoundError(String(id))
    if (doc.class === 'code') throw new CodeFileExcludedError(doc.relPath)
    if (doc.status !== 'present' || doc.kind !== 'file') throw new FileNotFoundError(doc.relPath)
    return doc
  }

  const open = async (id: string | number) => {
    const doc = readable(await record(id), id)
    return { doc, root: await rootFor(doc.sourceId) }
  }

  return {
    async get(id) {
      const doc = await record(id)
      return doc ? readable(doc, id) : null
    },

    async openRead(id, range) {
      const { doc, root } = await open(id)
      return root.openRead(doc.relPath as RelPath, range)
    },

    async readBytes(id, maxBytes) {
      const { doc, root } = await open(id)
      return root.readBytes(doc.relPath as RelPath, maxBytes)
    },

    async readTextPreviewSlice(id, maxBytes) {
      const doc = await record(id)
      if (!doc) throw new FileNotFoundError(String(id))
      if (doc.status !== 'present' || doc.kind !== 'file') throw new FileNotFoundError(doc.relPath)
      const baseName = doc.relPath.split(/[/\\]/).pop() ?? ''
      const dotIdx = baseName.lastIndexOf('.')
      const relExt = dotIdx > 0 ? baseName.slice(dotIdx + 1) : ''
      if (
        (doc.class === 'code' || isCodeFile(doc.relPath)) &&
        (!scriptPreviewLanguageForExt(relExt) || (doc.ext ? !scriptPreviewLanguageForExt(doc.ext) : false))
      ) {
        throw new CodeFileExcludedError(doc.relPath)
      }
      const root = await rootFor(doc.sourceId)
      if (!root.readTextPreviewSlice) throw new FileNotFoundError(doc.relPath)
      const { bytes, totalBytes } = await root.readTextPreviewSlice(doc.relPath as RelPath, maxBytes)
      return { doc, bytes, totalBytes }
    },

    async resolveSibling(id, ref) {
      const { doc, root } = await open(id)
      const rel = resolveRef(doc.relPath, ref)
      const found = await payload.find({
        collection: 'files',
        where: { and: [{ sourceId: { equals: doc.sourceId } }, { identityKey: { equals: identityKey(rel, root.caseSensitive) } }] },
        limit: 1,
        depth: 0,
      })
      const sib = found.docs[0]
      if (!sib || sib.status !== 'present' || sib.kind !== 'file') return null
      if (sib.class === 'code') throw new CodeFileExcludedError(sib.relPath)
      return sib
    },

    async resolveSiblings(id, refs) {
      const { doc, root } = await open(id)
      const keys = refs.map((ref) => {
        try {
          return identityKey(resolveRef(doc.relPath, ref), root.caseSensitive)
        } catch (e) {
          if (e instanceof OffLimitsRefError) return null
          throw e
        }
      })
      const unique = [...new Set(keys.filter((k): k is string => k !== null))]
      const byKey = new Map<string, FileDoc>()
      for (let i = 0; i < unique.length; i += SIBLING_CHUNK) {
        const found = await payload.find({
          collection: 'files',
          where: { and: [{ sourceId: { equals: doc.sourceId } }, { identityKey: { in: unique.slice(i, i + SIBLING_CHUNK) } }] },
          pagination: false,
          depth: 0,
        })
        for (const sib of found.docs) {
          if (sib.status === 'present' && sib.kind === 'file' && sib.class !== 'code') byKey.set(sib.identityKey, sib)
        }
      }
      return keys.map((k) => (k === null ? null : (byKey.get(k) ?? null)))
    },

    async osPath(id) {
      const doc = await record(id)
      if (!doc || doc.status !== 'present' || doc.kind !== 'file') return null
      try {
        const root = await rootFor(doc.sourceId)
        if (!root.osPath) return null
        return { path: await root.osPath(doc.relPath as RelPath), isCode: doc.class === 'code' }
      } catch {
        return null // outside the root, a link, vanished: all the same to the caller
      }
    },

    async close() {
      const all = [...mounts.values()]
      mounts.clear()
      await Promise.all(all.map((m) => m.then((r) => r.unmount()).catch(() => undefined)))
    },
  }
}
