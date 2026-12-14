/**
 * The engine-neutral reference store (docs/architecture/references.md): "this file refers to that file,
 * of this kind". Analyzers report strings only (a project-relative path, a stable key); this module
 * validates them, stores them (`file-references`, `file-keys`), resolves them to file records, keeps
 * them resolved as files move or appear, and answers "Used by" and "Uses" with bounded, indexed reads.
 * No engine appears here. Server only; all of it goes through the local API or plain SQL on our own
 * tables, never through the user's folders.
 */
import { sql } from 'drizzle-orm'
import { NotFound } from 'payload'
import type { Payload, PayloadRequest, Where } from 'payload'

import type { KeyOut, ReferenceOut } from '../analysis/types'
import { pause, rowReader } from '../lib/pagedRows'
import { identityKey } from '../storage/paths'
import { CHUNK, chunked, inTransaction } from './tx'

/** How many Uses rows a file page fetches (and says it lists). Matches the GameMaker analyzer's per-file cap. */
export const USES_LIMIT = 1000

export const REFERENCE_LIMITS = { perFile: 5000, keysPerFile: 50, path: 1024, key: 200, kind: 32 } as const
export const REFERENCE_KIND_PATTERN = /^[a-z][a-z0-9-]{0,31}$/
/** Reference kinds emitted by sidecar bookkeeping files (.import / .uid / .meta) omitted from normal Used by lists. */
export const SIDECAR_KINDS = ['import-of', 'uid-of', 'meta-of'] as const
/** Reference rows `usedBy` looks at in one call; beyond this the total is a lower bound. */
export const USED_BY_SCAN_LIMIT = 5000
/** Rows of missing sources are skipped without counting against the cap, but at most this many times the cap are read. */
const USED_BY_READ_FACTOR = 10

export type ReferenceVia = 'path' | 'case' | 'key'
export type UseState = 'ok' | 'case' | 'moved' | 'ambiguous' | 'missing' | 'unknown-target'

// ------------------------------------------------------------------ validation

const CONTROL = new RegExp('[\u0000-\u001f\u007f-\u009f' + String.fromCharCode(0x2028, 0x2029) + '\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]')
const SCHEME_OR_DRIVE = /^[A-Za-z][A-Za-z0-9+.-]*:/

/**
 * A path as stored: NFC, forward slashes, relative. Anything else is dropped, never repaired or cut:
 * a backslash, a leading slash, a drive letter or scheme, a "." or ".." or empty segment, a control
 * character, or more than REFERENCE_LIMITS.path characters.
 */
export function cleanPath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > REFERENCE_LIMITS.path) return null
  if (CONTROL.test(value) || value.includes('\\') || value.startsWith('/') || SCHEME_OR_DRIVE.test(value)) return null
  const nfc = value.normalize('NFC')
  if (nfc.length > REFERENCE_LIMITS.path) return null
  if (nfc.split('/').some((s) => s === '' || s === '.' || s === '..')) return null
  return nfc
}

/** True when a name has a control, line-separator, zero-width or bidi-control character: what `cleanPath` and `cleanKey` refuse. */
export const hasUnsafeChars = (value: string): boolean => CONTROL.test(value)

/** Joins a scope and a key as stored. U+001F cannot be in either part: `cleanPath` and `cleanKey` refuse control characters. */
const SCOPE_SEP = ''
export const scopedKey = (scope: string | undefined, key: string): string => (scope ? scope + SCOPE_SEP + key : key)
/** The key as an analyzer wrote it, without its scope. */
export const unscopedKey = (stored: string): string => stored.slice(stored.lastIndexOf(SCOPE_SEP) + 1)

/** An optional scope (a folder path relative to the source's root): '' when absent, null when invalid. */
function cleanScope(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return ''
  return cleanPath(value)
}

/** A key as stored: 1 to REFERENCE_LIMITS.key characters, no control characters. */
export function cleanKey(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > REFERENCE_LIMITS.key || CONTROL.test(value)) return null
  return value
}

/** The cleaned reference, or null when it must be dropped (a bad kind, a bad field, or neither path nor key). */
export function validateReference(ref: unknown): ReferenceOut | null {
  if (!ref || typeof ref !== 'object') return null
  const r = ref as Record<string, unknown>
  if (typeof r.kind !== 'string' || !REFERENCE_KIND_PATTERN.test(r.kind)) return null
  const out: ReferenceOut = { kind: r.kind }
  if (r.targetPath !== undefined && r.targetPath !== null) {
    const p = cleanPath(r.targetPath)
    if (p === null) return null
    out.targetPath = p
  }
  if (r.targetKey !== undefined && r.targetKey !== null) {
    const k = cleanKey(r.targetKey)
    const scope = cleanScope(r.scope)
    if (k === null || scope === null) return null
    out.targetKey = scopedKey(scope, k)
  }
  return out.targetPath === undefined && out.targetKey === undefined ? null : out
}

/** The cleaned key, or null. `ownerPath` is a path (see cleanPath); absent means the file itself. */
export function validateKey(key: unknown): KeyOut | null {
  if (!key || typeof key !== 'object') return null
  const k = key as Record<string, unknown>
  const clean = cleanKey(k.key)
  if (clean === null) return null
  const scope = cleanScope(k.scope)
  if (scope === null) return null
  const out: KeyOut = { key: scopedKey(scope, clean) }
  if (k.ownerPath !== undefined && k.ownerPath !== null) {
    const p = cleanPath(k.ownerPath)
    if (p === null) return null
    out.ownerPath = p
  }
  return out
}

export interface Validated<T> {
  items: T[]
  /** Entries dropped as invalid, as duplicates or for being over the per-file limit. */
  dropped: number
  /** Valid entries beyond the per-file limit were left out. */
  truncated: boolean
}

function validateList<T>(list: unknown, one: (x: unknown) => T | null, ident: (x: T) => string, max: number): Validated<T> {
  const out: T[] = []
  const seen = new Set<string>()
  let dropped = 0
  let truncated = false
  if (!Array.isArray(list)) return { items: out, dropped: 0, truncated: false }
  for (const raw of list) {
    const v = one(raw)
    if (v === null) {
      dropped++
      continue
    }
    const id = ident(v)
    if (seen.has(id)) {
      dropped++
      continue
    }
    if (out.length >= max) {
      dropped++
      truncated = true
      continue
    }
    seen.add(id)
    out.push(v)
  }
  return { items: out, dropped, truncated }
}

/** Valid references of one file: duplicates by (kind, targetPath, targetKey) collapse, the first stays. */
export const validateReferences = (list: unknown): Validated<ReferenceOut> =>
  validateList(list, validateReference, (r) => JSON.stringify([r.kind, r.targetPath ?? null, r.targetKey ?? null]), REFERENCE_LIMITS.perFile)

/** Valid keys of one file: duplicates by (key, ownerPath) collapse. */
export const validateKeys = (list: unknown): Validated<KeyOut> =>
  validateList(list, validateKey, (k) => JSON.stringify([k.key, k.ownerPath ?? null]), REFERENCE_LIMITS.keysPerFile)

// ------------------------------------------------------------------ labels

export interface KindLabels {
  /** Heading on the referring file's page. */
  uses: string
  /** Heading on the target's page. */
  usedBy: string
}

/** kind -> wording. Engines add theirs with `registerReferenceKind`; the panel needs no change. */
export const REFERENCE_KIND_LABELS: Record<string, KindLabels> = {}

export function registerReferenceKind(kind: string, labels: KindLabels): void {
  REFERENCE_KIND_LABELS[kind] = labels
}

/** The labels of a kind; an unregistered kind gets its name capitalised ("sub-resource" -> "Sub resource") for both. */
export function referenceKindLabels(kind: string): KindLabels {
  const known = Object.prototype.hasOwnProperty.call(REFERENCE_KIND_LABELS, kind) ? REFERENCE_KIND_LABELS[kind] : undefined
  if (known) return known
  const words = kind.replace(/-+/g, ' ').trim()
  const label = words ? words[0]!.toUpperCase() + words.slice(1) : 'Reference'
  return { uses: label, usedBy: label }
}

// ------------------------------------------------------------------ small helpers

const num = (id: string): number => Number(id)
const dirOf = (rel: string): string => {
  const i = rel.lastIndexOf('/')
  return i < 0 ? '' : rel.slice(0, i)
}
/** Shared leading folders of two folders, counted in segments. */
function sharedFolders(a: string, b: string): number {
  const x = a.split('/')
  const y = b.split('/')
  let n = 0
  while (n < x.length && n < y.length && x[n] === y[n] && x[n] !== '') n++
  return n
}

export interface FileInfo {
  id: string
  sourceId: string
  relPath: string
  identityKey: string
  name: string
  assetType: string
  status: string
}

const FILE_SELECT = { sourceId: true, relPath: true, identityKey: true, name: true, assetType: true, status: true } as const

/** File records by id (missing ids are absent from the map). */
async function loadFiles(payload: Payload, ids: readonly string[]): Promise<Map<string, FileInfo>> {
  const out = new Map<string, FileInfo>()
  const wanted = [...new Set(ids)].filter((s) => /^\d+$/.test(s))
  for (const part of chunked(wanted)) {
    const r = await payload.find({
      collection: 'files',
      where: { id: { in: part.map(num) } },
      select: FILE_SELECT,
      limit: part.length,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    for (const d of r.docs) out.set(String(d.id), toInfo(d))
  }
  return out
}

function toInfo(d: { id: number | string } & Record<string, unknown>): FileInfo {
  return {
    id: String(d.id),
    sourceId: String(d.sourceId ?? ''),
    relPath: String(d.relPath ?? ''),
    identityKey: String(d.identityKey ?? ''),
    name: String(d.name ?? ''),
    assetType: String(d.assetType ?? ''),
    status: String(d.status ?? ''),
  }
}

// ------------------------------------------------------------------ resolution

export interface Resolution {
  fileId: string | null
  via: ReferenceVia | null
  ambiguous: boolean
}
const UNRESOLVED: Resolution = { fileId: null, via: null, ambiguous: false }

const FOLD_PAGE = 500
const FOLD_PAGES = 10
const FOLD_PATHS = 20

/**
 * Present files whose relPath equals one of `paths` apart from case, by lowercased path. One superset query
 * (LIKE, substring) per chunk of paths rather than one per path, read in id order a page at a time so that
 * unrelated substring matches cannot push the real one off a cap. Bounded: FOLD_PAGES pages a chunk.
 */
async function foldedCandidates(payload: Payload, sourceId: string, paths: readonly string[]): Promise<Map<string, FileInfo[]>> {
  const out = new Map<string, FileInfo[]>()
  for (const part of chunked(paths, FOLD_PATHS)) {
    const wanted = new Set(part.map((p) => p.toLowerCase()))
    let after = 0
    for (let page = 0; page < FOLD_PAGES; page++) {
      const r = await payload.find({
        collection: 'files',
        where: {
          and: [
            { sourceId: { equals: sourceId } },
            { status: { equals: 'present' } },
            { id: { greater_than: after } },
            { or: part.map((p) => ({ relPath: { like: p } })) },
          ],
        },
        select: FILE_SELECT,
        sort: 'id',
        limit: FOLD_PAGE,
        pagination: false,
        depth: 0,
        overrideAccess: true,
      })
      for (const d of r.docs) {
        const i = toInfo(d)
        const lower = i.relPath.normalize('NFC').toLowerCase()
        if (i.status !== 'present' || !wanted.has(lower)) continue
        const list = out.get(lower) ?? []
        list.push(i)
        out.set(lower, list)
      }
      if (r.docs.length < FOLD_PAGE) break
      after = Number((r.docs[r.docs.length - 1] as { id: number | string }).id)
    }
  }
  return out
}

/**
 * Present records of one folder source by path. The stored identity key depends on the root's case
 * sensitivity, which is not known here, so both forms are asked for. An exact relPath wins over a
 * case-folded match; a record that is not present is never returned.
 */
async function findByPaths(payload: Payload, sourceId: string, paths: readonly string[]): Promise<Map<string, { info: FileInfo; via: 'path' | 'case'; ambiguous: boolean }>> {
  const out = new Map<string, { info: FileInfo; via: 'path' | 'case'; ambiguous: boolean }>()
  const unique = [...new Set(paths.map((p) => p.normalize('NFC')))]
  for (const part of chunked(unique, Math.floor(CHUNK / 2))) {
    const keys = [...new Set(part.flatMap((p) => [identityKey(p, true), identityKey(p, false)]))]
    const r = await payload.find({
      collection: 'files',
      where: { and: [{ sourceId: { equals: sourceId } }, { identityKey: { in: keys } }] },
      select: FILE_SELECT,
      limit: keys.length + 10,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    const byKey = new Map<string, FileInfo[]>()
    for (const d of r.docs) {
      const info = toInfo(d)
      if (info.status !== 'present') continue
      const list = byKey.get(info.identityKey) ?? []
      list.push(info)
      byKey.set(info.identityKey, list)
    }
    const pending: string[] = []
    const candsOf = new Map<string, FileInfo[]>()
    for (const p of part) {
      const cands = [...(byKey.get(identityKey(p, true)) ?? []), ...(byKey.get(identityKey(p, false)) ?? [])]
      const exact = cands.find((c) => c.relPath.normalize('NFC') === p)
      if (exact) {
        out.set(p, { info: exact, via: 'path', ambiguous: false })
        continue
      }
      candsOf.set(p, cands)
      pending.push(p)
    }
    // No exact file. On a case-sensitive root the stored key keeps the case, so files that differ only in
    // case are not reachable by key: look for them by their path, case-insensitively (SQLite LIKE folds ASCII).
    // One lookup for all of them, not one per path.
    const folds = pending.length ? await foldedCandidates(payload, sourceId, pending) : new Map<string, FileInfo[]>()
    for (const p of pending) {
      const cands = candsOf.get(p)!
      for (const c of folds.get(p.toLowerCase()) ?? []) if (!cands.some((x) => x.id === c.id)) cands.push(c)
      if (!cands.length) continue
      // A 'case' match must differ from the written path in case only, not in anything else.
      const lower = p.toLowerCase()
      const folded = cands.filter((c) => c.relPath.normalize('NFC').toLowerCase() === lower).sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
      // Several files that differ only in case: none is surely the one meant, so say so.
      if (folded.length) out.set(p, { info: folded[0]!, via: 'case', ambiguous: new Set(folded.map((c) => c.id)).size > 1 })
    }
  }
  return out
}

const KEY_ROW_PAGE = 1000
const KEY_ROW_PAGES = 10

/** Present owners of keys (same folder source), by key. A key may have many owners (copied packs). */
async function findByKeys(payload: Payload, sourceId: string, keys: readonly string[]): Promise<Map<string, FileInfo[]>> {
  const out = new Map<string, FileInfo[]>()
  const unique = [...new Set(keys)]
  const ownerIds = new Map<string, Set<string>>() // key -> owner ids
  // Small key chunks, each read in id order a page at a time, so that copies of a pack cannot cut one key
  // off at a silent limit and the result does not change between runs. Bounded: KEY_ROW_PAGES pages a chunk.
  for (const part of chunked(unique, 20)) {
    let after = 0
    for (let page = 0; page < KEY_ROW_PAGES; page++) {
      const r = await payload.find({
        collection: 'file-keys',
        where: { and: [{ key: { in: part } }, { ownerFileId: { exists: true } }, { id: { greater_than: after } }] },
        select: { key: true, ownerFileId: true },
        sort: 'id',
        limit: KEY_ROW_PAGE,
        pagination: false,
        depth: 0,
        overrideAccess: true,
      })
      for (const d of r.docs) {
        if (!d.ownerFileId) continue
        const set = ownerIds.get(d.key) ?? new Set<string>()
        set.add(d.ownerFileId)
        ownerIds.set(d.key, set)
      }
      if (r.docs.length < KEY_ROW_PAGE) break
      after = Number(r.docs[r.docs.length - 1]!.id)
    }
  }
  const files = await loadFiles(payload, [...ownerIds.values()].flatMap((s) => [...s]))
  for (const [key, ids] of ownerIds) {
    const owners = [...ids].map((id) => files.get(id)).filter((f): f is FileInfo => !!f && f.status === 'present' && f.sourceId === sourceId)
    if (owners.length) out.set(key, owners)
  }
  return out
}

/** The owner whose folder shares the most leading folders with `fromFolder`; ties go to the shorter, then the lower path. */
function nearest(owners: readonly FileInfo[], fromFolder: string): FileInfo {
  let best = owners[0]!
  let bestScore = sharedFolders(dirOf(best.relPath), fromFolder)
  for (const o of owners.slice(1)) {
    const score = sharedFolders(dirOf(o.relPath), fromFolder)
    if (score > bestScore || (score === bestScore && (o.relPath.length < best.relPath.length || (o.relPath.length === best.relPath.length && o.relPath < best.relPath)))) {
      best = o
      bestScore = score
    }
  }
  return best
}

export interface Wanted {
  targetPath?: string | null
  targetKey?: string | null
}

/** Resolves many references of files in one folder source: path, then case, then key, else unresolved. */
async function resolveMany(payload: Payload, from: { sourceId: string; relPath: string }, wanted: readonly Wanted[]): Promise<Resolution[]> {
  const paths = wanted.map((w) => w.targetPath).filter((p): p is string => !!p)
  const byPath = paths.length ? await findByPaths(payload, from.sourceId, paths) : new Map()
  const keys = wanted
    .filter((w) => !(w.targetPath && byPath.has(w.targetPath.normalize('NFC'))))
    .map((w) => w.targetKey)
    .filter((k): k is string => !!k)
  const byKey = keys.length ? await findByKeys(payload, from.sourceId, keys) : new Map<string, FileInfo[]>()
  const folder = dirOf(from.relPath)
  return wanted.map((w): Resolution => {
    if (w.targetPath) {
      const hit = byPath.get(w.targetPath.normalize('NFC'))
      if (hit) return { fileId: hit.info.id, via: hit.via, ambiguous: hit.ambiguous }
    }
    if (w.targetKey) {
      const owners = byKey.get(w.targetKey)
      if (owners?.length) {
        const distinct = new Set(owners.map((o) => o.id)).size
        return { fileId: nearest(owners, folder).id, via: 'key', ambiguous: distinct > 1 }
      }
    }
    return UNRESOLVED
  })
}

// ------------------------------------------------------------------ writing

const REF_FIELDS = { sourceFileId: true, analyzer: true, kind: true, ordinal: true, targetFileId: true, targetPath: true, targetKey: true, via: true, ambiguous: true } as const

/** Re-resolves one file's references, as the runner does right after `replaceReferences`. Returns how many changed. */
export async function resolveReferencesOf(payload: Payload, sourceFileId: string, analyzer?: string): Promise<number> {
  const src = (await loadFiles(payload, [sourceFileId])).get(sourceFileId)
  if (!src) return 0
  const where: Where = analyzer
    ? { and: [{ sourceFileId: { equals: sourceFileId } }, { analyzer: { equals: analyzer } }] }
    : { sourceFileId: { equals: sourceFileId } }
  const rows = (await payload.find({ collection: 'file-references', where, select: REF_FIELDS, limit: REFERENCE_LIMITS.perFile + 1, pagination: false, depth: 0, overrideAccess: true })).docs
  return applyResolutions(payload, src, rows)
}

type RefRow = { id: number | string; targetFileId?: string | null; targetPath?: string | null; targetKey?: string | null; via?: string | null; ambiguous?: boolean | null }

async function applyResolutions(payload: Payload, src: FileInfo, rows: readonly RefRow[]): Promise<number> {
  if (!rows.length) return 0
  const res = await resolveMany(payload, src, rows)
  const changed: { id: number | string; r: Resolution }[] = []
  let applied = 0
  rows.forEach((row, i) => {
    const r = res[i]!
    if ((row.targetFileId ?? null) !== r.fileId || (row.via ?? null) !== r.via || Boolean(row.ambiguous) !== r.ambiguous) changed.push({ id: row.id, r })
  })
  for (const part of chunked(changed)) {
    await inTransaction(payload, async (req) => {
      for (const c of part) if (await tolerateGone(() => updateRef(payload, c.id, c.r, req))) applied++
    })
  }
  return applied
}

/** A row the runner replaced since it was read is gone: skip it (false) instead of failing the whole chunk. */
async function tolerateGone(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run()
    return true
  } catch (e) {
    if (e instanceof NotFound) return false
    throw e
  }
}

const updateRef = (payload: Payload, id: number | string, r: Resolution, req?: PayloadRequest) =>
  payload.update({ collection: 'file-references', id, data: { targetFileId: r.fileId, via: r.via, ambiguous: r.ambiguous }, depth: 0, overrideAccess: true, req })

/** Re-resolves one file's key rows (the owner of a key, by its owner path or the file itself). */
export async function resolveKeysOf(payload: Payload, fileId: string): Promise<number> {
  const src = (await loadFiles(payload, [fileId])).get(fileId)
  if (!src) return 0
  const rows = (
    await payload.find({
      collection: 'file-keys',
      where: { writerFileId: { equals: fileId } },
      select: { writerFileId: true, ownerFileId: true, ownerPath: true },
      limit: REFERENCE_LIMITS.keysPerFile + 1,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
  ).docs
  return applyKeyOwners(payload, src, rows)
}

type KeyRow = { id: number | string; ownerFileId?: string | null; ownerPath?: string | null }

async function applyKeyOwners(payload: Payload, src: FileInfo, rows: readonly KeyRow[]): Promise<number> {
  if (!rows.length) return 0
  const withPath = rows.filter((r) => r.ownerPath)
  const found = withPath.length ? await findByPaths(payload, src.sourceId, withPath.map((r) => r.ownerPath!)) : new Map()
  const changed: { id: number | string; owner: string | null }[] = []
  let applied = 0
  for (const row of rows) {
    const owner = row.ownerPath ? (found.get(row.ownerPath.normalize('NFC'))?.info.id ?? null) : src.id
    if ((row.ownerFileId ?? null) !== owner) changed.push({ id: row.id, owner })
  }
  for (const part of chunked(changed)) {
    await inTransaction(payload, async (req) => {
      for (const c of part) {
        if (await tolerateGone(() => payload.update({ collection: 'file-keys', id: c.id, data: { ownerFileId: c.owner }, depth: 0, overrideAccess: true, req }))) applied++
      }
    })
  }
  return applied
}

export interface ReplaceReport {
  stored: number
  dropped: number
  truncated: boolean
}

/**
 * Replaces every reference row of (sourceFileId, analyzer) with `refs`, in transactions of CHUNK rows. Invalid
 * and duplicate entries are dropped (counted in the report), the rest keep their order as `ordinal`.
 * Rows are stored unresolved; call `resolveReferencesOf` next.
 */
export async function replaceReferences(payload: Payload, args: { sourceFileId: string; analyzer: string; refs: readonly unknown[] }): Promise<ReplaceReport> {
  const v = validateReferences(args.refs)
  // One transaction per chunk, the delete in the first, so a file with thousands of references does not hold
  // the writer connection for the whole insert loop. A failure part-way leaves a partial list; the runner
  // records an error on the metadata row, and a row with an error is analyzed again on the next pass.
  const parts = chunked(v.items.map((r, i) => ({ r, i })))
  for (let n = 0; n < Math.max(parts.length, 1); n++) {
    await inTransaction(payload, async (req) => {
      if (n === 0) {
        await payload.delete({
          collection: 'file-references',
          where: { and: [{ sourceFileId: { equals: args.sourceFileId } }, { analyzer: { equals: args.analyzer } }] },
          depth: 0,
          overrideAccess: true,
          req,
        })
      }
      for (const { r, i } of parts[n] ?? []) {
        await payload.create({
          collection: 'file-references',
          data: {
            sourceFileId: args.sourceFileId,
            analyzer: args.analyzer,
            kind: r.kind,
            ordinal: i,
            targetFileId: null,
            targetPath: r.targetPath ?? null,
            targetKey: r.targetKey ?? null,
            via: null,
            ambiguous: false,
          },
          depth: 0,
          overrideAccess: true,
          req,
        })
      }
    })
  }
  return { stored: v.items.length, dropped: v.dropped, truncated: v.truncated }
}

/** Like `replaceReferences`, for the keys a file declares. Rows are stored with the owner unset; call `resolveKeysOf` next. */
export async function replaceKeys(payload: Payload, args: { writerFileId: string; analyzer: string; keys: readonly unknown[] }): Promise<ReplaceReport> {
  const v = validateKeys(args.keys)
  await inTransaction(payload, async (req) => {
    await payload.delete({
      collection: 'file-keys',
      where: { and: [{ writerFileId: { equals: args.writerFileId } }, { analyzer: { equals: args.analyzer } }] },
      depth: 0,
      overrideAccess: true,
      req,
    })
    for (const part of chunked(v.items)) {
      for (const k of part) {
        await payload.create({
          collection: 'file-keys',
          data: { writerFileId: args.writerFileId, analyzer: args.analyzer, key: k.key, ownerFileId: null, ownerPath: k.ownerPath ?? null },
          depth: 0,
          overrideAccess: true,
          req,
        })
      }
    }
  })
  return { stored: v.items.length, dropped: v.dropped, truncated: v.truncated }
}

/** Removes the rows one analyzer wrote for a file (references it made and keys it declared). */
export async function deleteForAnalyzer(payload: Payload, fileId: string, analyzer: string): Promise<void> {
  await inTransaction(payload, async (req) => {
    await payload.delete({ collection: 'file-references', where: { and: [{ sourceFileId: { equals: fileId } }, { analyzer: { equals: analyzer } }] }, depth: 0, overrideAccess: true, req })
    await payload.delete({ collection: 'file-keys', where: { and: [{ writerFileId: { equals: fileId } }, { analyzer: { equals: analyzer } }] }, depth: 0, overrideAccess: true, req })
  })
}

/**
 * Removes everything a file wrote: its references and keys. References that point at it stay, and read as
 * missing. Returns the analyzers that have an analysis (metadata) row for the file, so that a caller can make those analyses run again.
 */
export async function deleteForFile(payload: Payload, fileId: string): Promise<string[]> {
  // Every analyzer that has a metadata row for the file, however many references or keys it wrote: reading
  // them off the reference rows missed those past the per-file read limit.
  const analyzers = new Set<string>()
  for (let page = 1; ; page++) {
    const rows = await payload.find({ collection: 'file-metadata', where: { fileRecordId: { equals: fileId } }, select: { analyzer: true }, limit: 200, page, pagination: true, depth: 0, overrideAccess: true })
    for (const r of rows.docs) if (typeof (r as { analyzer?: string }).analyzer === 'string') analyzers.add((r as { analyzer: string }).analyzer)
    if (!rows.hasNextPage) break
  }
  await inTransaction(payload, async (req) => {
    await payload.delete({ collection: 'file-references', where: { sourceFileId: { equals: fileId } }, depth: 0, overrideAccess: true, req })
    await payload.delete({ collection: 'file-keys', where: { writerFileId: { equals: fileId } }, depth: 0, overrideAccess: true, req })
  })
  return [...analyzers]
}

// ------------------------------------------------------------------ relink

export interface RelinkReport {
  checked: number
  relinked: number
  stillMissing: number
  /** Stopped at maxRows or by the signal: more rows may be waiting for the next run. */
  truncated: boolean
}

/**
 * After a scan: rows left unresolved, or whose target is no longer present, are looked at again (a file
 * moved, was restored, or a key owner appeared). Keys first, then references, so that a reference can
 * land on an owner found in the same run. Keyset-paged by id with a pause between pages. One bad row
 * never stops the run. A cancel returns what was done, with `truncated` set.
 */
export async function relinkUnresolved(payload: Payload, opts: { signal?: AbortSignal; maxRows?: number; pageSize?: number; sourceId?: string } = {}): Promise<RelinkReport> {
  const maxRows = opts.maxRows ?? 20000
  const pageSize = opts.pageSize ?? 500
  const report: RelinkReport = { checked: 0, relinked: 0, stillMissing: 0, truncated: false }
  const phases = RELINK_PHASES
  const saved = relinkCursors.get(payload) ?? new Map<string, number>()
  relinkCursors.set(payload, saved)
  const db = rowReader(payload)
  try {
    // Round one gives each phase an equal share; round two hands what the quick phases left over to the
    // phases that ran out, so that the whole budget is used when there is work for it.
    const open = new Set(phases.map((_, n) => n))
    for (let round = 0; round < 2 && open.size; round++) {
      let left = open.size
      for (const n of [...open]) {
        const { table, which } = phases[n]!
        const name = `${table}:${which}:${opts.sourceId ?? ''}`
        const budget = Math.ceil((maxRows - report.checked) / left--)
        let used = 0
        let after = saved.get(name) ?? 0
        let exhausted = false
        while (used < budget) {
          opts.signal?.throwIfAborted()
          const take = Math.min(pageSize, budget - used)
          const rows = await db.all<{ id: number }>(relinkQuery(table, which, after, take, opts.sourceId))
          if (rows.length) {
            const done = await relinkPage(payload, table, rows.map((r) => r.id))
            report.checked += rows.length
            used += rows.length
            report.relinked += done.relinked
            report.stillMissing += done.stillMissing
            after = rows[rows.length - 1]!.id
            saved.set(name, after)
          }
          if (rows.length < take) {
            exhausted = true
            break
          }
          await pause()
        }
        // Finished the phase: the next run starts again from the beginning. Out of budget: it carries on from here.
        if (exhausted) {
          saved.set(name, 0)
          open.delete(n)
        }
      }
    }
    if (open.size) report.truncated = true
  } catch (e) {
    if (opts.signal?.aborted) report.truncated = true
    else throw e
  }
  return report
}

type RelinkTable = 'file_references' | 'file_keys'
const RELINK_PHASES: { table: RelinkTable; which: 'nullRows' | 'goneRows' }[] = [
  { table: 'file_keys', which: 'nullRows' },
  { table: 'file_keys', which: 'goneRows' },
  { table: 'file_references', which: 'nullRows' },
  { table: 'file_references', which: 'goneRows' },
]
/** Where each phase stopped last time (per database), so that rows that cannot resolve do not eat the budget every run. */
const relinkCursors = new WeakMap<object, Map<string, number>>()

/**
 * Rows to look at again: no target, or a target that is not present. Only rows whose source file is
 * present (the others cannot be relinked). Walks the row table in id order (no sort); the files table is
 * only probed by primary key.
 */
function relinkQuery(table: RelinkTable, which: 'nullRows' | 'goneRows', after: number, limit: number, sourceId?: string) {
  const [own, src] = table === 'file_references' ? ['target_file_id', 'source_file_id'] : ['owner_file_id', 'writer_file_id']
  const keyOnly = table === 'file_keys' ? 'AND r.owner_path IS NOT NULL ' : ''
  const inSource = sourceId === undefined ? '' : `AND s.source_id = '${sourceId.replace(/'/g, "''")}' `
  const sourcePresent = `AND EXISTS (SELECT 1 FROM files s WHERE s.id = CAST(r.${src} AS INTEGER) AND s.status = 'present' ${inSource}) `
  const target =
    which === 'nullRows'
      ? `r.${own} IS NULL `
      : `r.${own} IS NOT NULL AND EXISTS (SELECT 1 FROM files f WHERE f.id = CAST(r.${own} AS INTEGER) AND +f.status != 'present') `
  return sql.raw(`SELECT r.id AS id FROM ${table} r WHERE ${target}${keyOnly}${sourcePresent}AND r.id > ${Number(after)} ORDER BY r.id LIMIT ${Number(limit)}`)
}

/** Re-resolves the given rows; a failure in one source file's rows counts them as still missing and goes on. */
async function relinkPage(payload: Payload, table: 'file_references' | 'file_keys', ids: readonly number[]): Promise<{ relinked: number; stillMissing: number }> {
  let relinked = 0
  let stillMissing = 0
  const collection = table === 'file_references' ? 'file-references' : 'file-keys'
  const srcField = table === 'file_references' ? 'sourceFileId' : 'writerFileId'
  const rows = (await payload.find({ collection, where: { id: { in: [...ids] } }, limit: ids.length, pagination: false, depth: 0, overrideAccess: true })).docs as unknown as (RefRow &
    KeyRow & { sourceFileId?: string; writerFileId?: string })[]
  const bySource = new Map<string, typeof rows>()
  for (const r of rows) {
    const s = String((r as Record<string, unknown>)[srcField])
    bySource.set(s, [...(bySource.get(s) ?? []), r])
  }
  const sources = await loadFiles(payload, [...bySource.keys()])
  for (const [sid, group] of bySource) {
    const src = sources.get(sid)
    try {
      if (!src || src.status !== 'present') throw new Error('source not present')
      const changed = table === 'file_references' ? await applyResolutions(payload, src, group) : await applyKeyOwners(payload, src, group)
      relinked += changed
      stillMissing += group.length - changed
    } catch {
      stillMissing += group.length
    }
  }
  return { relinked, stillMissing }
}

/**
 * Targeted re-resolution, instead of a pass over every row: what may now resolve because these files
 * appeared, came back or moved (`fileIds`), or because these keys now have an owner (`keys`). It looks at
 * key rows whose owner path is one of the files, and at reference rows that point at one of the files,
 * name one of their paths, or name one of those keys, and re-resolves them (a row already right is left
 * alone; a row whose source is not present is skipped). Every matching row is visited, WAITING_ROWS at a
 * time by id; a cancel through `signal` throws.
 */
export async function resolveWaitingOn(
  payload: Payload,
  opts: { fileIds?: readonly string[]; keys?: readonly string[]; signal?: AbortSignal; pageSize?: number },
): Promise<{ checked: number; relinked: number }> {
  const size = Math.max(1, opts.pageSize ?? WAITING_ROWS)
  const out = { checked: 0, relinked: 0 }
  const ids = [...new Set(opts.fileIds ?? [])].filter((s) => /^\d+$/.test(s))
  /** Calls `visit` with each page of the rows matching `where`, in id order. */
  const pages = async (collection: 'file-references' | 'file-keys', where: Where, visit: (docs: { id: string | number; key?: string }[]) => Promise<void>): Promise<void> => {
    let cursor = 0
    for (;;) {
      opts.signal?.throwIfAborted()
      const docs = (
        await payload.find({ collection, where: { and: [where, { id: { greater_than: cursor } }] }, select: collection === 'file-keys' ? { key: true } : { kind: true }, sort: 'id', limit: size, pagination: false, depth: 0, overrideAccess: true })
      ).docs as unknown as { id: string | number; key?: string }[]
      if (!docs.length) return
      await visit(docs)
      cursor = Number(docs[docs.length - 1]!.id)
      if (docs.length < size) return
    }
  }
  const run = async (table: RelinkTable, rowIds: number[]) => {
    for (const part of chunked(rowIds)) {
      opts.signal?.throwIfAborted()
      const r = await relinkPage(payload, table, part)
      out.checked += part.length
      out.relinked += r.relinked
    }
  }
  const refs = (where: Where) => pages('file-references', where, (docs) => run('file_references', docs.map((d) => Number(d.id))))
  for (const part of chunked(ids, 100)) {
    const files = [...(await loadFiles(payload, part)).values()].filter((f) => f.status === 'present')
    if (!files.length) continue
    const paths = [...new Set(files.map((f) => f.relPath.normalize('NFC')))]
    const keys = new Set<string>()
    await pages('file-keys', { ownerPath: { in: paths } }, async (docs) => {
      for (const d of docs) if (d.key !== undefined) keys.add(d.key)
      await run('file_keys', docs.map((d) => Number(d.id)))
    })
    await refs({ or: [{ targetFileId: { in: files.map((f) => f.id) } }, { targetPath: { in: paths } }] })
    for (const k of chunked([...keys], 200)) await refs({ targetKey: { in: k } })
  }
  for (const part of chunked([...new Set(opts.keys ?? [])], 50)) await refs({ targetKey: { in: part } })
  return out
}
const WAITING_ROWS = 5000

// ------------------------------------------------------------------ reads

export interface FileRef {
  id: string
  name: string
  relPath: string
  assetType: string
  status: string
}
const fileRef = (f: FileInfo): FileRef => ({ id: f.id, name: f.name, relPath: f.relPath, assetType: f.assetType, status: f.status })

export interface UsedByRow {
  id: string
  kind: string
  via: ReferenceVia | null
  ambiguous: boolean
  source: FileRef
}
export interface UsedBy {
  /** Rows whose source file is present, among the rows looked at. */
  total: number
  /** More rows exist than were looked at (USED_BY_SCAN_LIMIT), so `total` and `byKind` are at least this. */
  totalIsLowerBound: boolean
  byKind: Record<string, number>
  rows: UsedByRow[]
  /** Pass as `afterId` for the next page; absent on the last. */
  nextAfterId?: string
}

/**
 * Which files refer to `targetFileId`, from the index on the target column, never a scan of files.
 * Only rows whose source record is present count. At most USED_BY_SCAN_LIMIT reference rows are looked
 * at per pass; `afterId` pages through the listing (the counts are always from the start).
 */
export async function usedBy(
  payload: Payload,
  targetFileId: string,
  opts: { excludeKinds?: readonly string[]; kinds?: readonly string[]; limit?: number; afterId?: string | number; scanLimit?: number } = {},
): Promise<UsedBy> {
  const cap = Math.max(1, Math.min(opts.scanLimit ?? USED_BY_SCAN_LIMIT, USED_BY_SCAN_LIMIT))
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 500))
  const after = opts.afterId === undefined ? 0 : Number(opts.afterId) || 0
  const conds: Where[] = [{ targetFileId: { equals: targetFileId } }]
  if (opts.kinds?.length) conds.push({ kind: { in: [...opts.kinds] } })
  if (opts.excludeKinds?.length) conds.push({ kind: { not_in: [...opts.excludeKinds] } })

  const scan = async (from: number, visit: (row: { id: number; kind: string; via: ReferenceVia | null; ambiguous: boolean; src: FileInfo }) => boolean): Promise<boolean> => {
    // Returns true when the scan stopped because rows remain (the cap, or the visitor said stop).
    let cursor = from
    let scanned = 0 // rows of present sources: rows of missing sources do not use up the cap
    let read = 0
    while (scanned < cap && read < cap * USED_BY_READ_FACTOR) {
      const take = Math.min(CHUNK, cap - scanned)
      const page = (
        await payload.find({
          collection: 'file-references',
          where: { and: [...conds, { id: { greater_than: cursor } }] },
          select: { sourceFileId: true, kind: true, via: true, ambiguous: true },
          sort: 'id',
          limit: take,
          pagination: false,
          depth: 0,
          overrideAccess: true,
        })
      ).docs
      if (!page.length) return false
      const files = await loadFiles(payload, page.map((p) => p.sourceFileId))
      for (const p of page) {
        const src = files.get(p.sourceFileId)
        cursor = Number(p.id)
        read++
        if (!src || src.status !== 'present') continue
        scanned++
        if (visit({ id: Number(p.id), kind: p.kind, via: (p.via as ReferenceVia | null) ?? null, ambiguous: Boolean(p.ambiguous), src })) return true
      }
      if (page.length < take) return false
    }
    // The cap was reached: is there really one more?
    const more = await payload.find({ collection: 'file-references', where: { and: [...conds, { id: { greater_than: cursor } }] }, select: { kind: true }, sort: 'id', limit: 1, pagination: false, depth: 0, overrideAccess: true })
    return more.docs.length > 0
  }

  let total = 0
  // No prototype: a kind named "constructor" or "toString" must count like any other.
  const byKind: Record<string, number> = Object.create(null)
  const rows: UsedByRow[] = []
  let more = false
  const toRow = (r: { id: number; kind: string; via: ReferenceVia | null; ambiguous: boolean; src: FileInfo }): UsedByRow => ({ id: String(r.id), kind: r.kind, via: r.via, ambiguous: r.ambiguous, source: fileRef(r.src) })

  const capped = await scan(0, (r) => {
    total++
    byKind[r.kind] = (byKind[r.kind] ?? 0) + 1
    if (after === 0 && rows.length < limit) rows.push(toRow(r))
    return false
  })
  if (after === 0) {
    more = total > rows.length
  } else {
    // Listing pass: from afterId, one past the page to know whether a next page exists.
    const listed: UsedByRow[] = []
    await scan(after, (r) => {
      listed.push(toRow(r))
      return listed.length > limit
    })
    more = listed.length > limit
    rows.push(...listed.slice(0, limit))
  }
  const out: UsedBy = { total, totalIsLowerBound: capped, byKind, rows }
  if (more && rows.length) out.nextAfterId = rows[rows.length - 1]!.id
  return out
}

export interface UsesRow {
  id: string
  kind: string
  state: UseState
  via: ReferenceVia | null
  ambiguous: boolean
  /** The target record, when it exists (it may not be present: see `state`). */
  target: FileRef | null
  targetPath: string | null
  targetKey: string | null
}

/** What `sourceFileId` refers to, in the order the analyzer listed it, with the state of each target. */
export async function usesOf(payload: Payload, sourceFileId: string, opts: { limit?: number } = {}): Promise<UsesRow[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? 200, REFERENCE_LIMITS.perFile))
  const docs = (
    await payload.find({
      collection: 'file-references',
      where: { sourceFileId: { equals: sourceFileId } },
      sort: ['analyzer', 'ordinal', 'id'],
      limit,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
  ).docs
  const targets = await loadFiles(payload, docs.map((d) => d.targetFileId).filter((t): t is string => !!t))
  return docs.map((d): UsesRow => {
    const via = (d.via as ReferenceVia | null) ?? null
    const t = d.targetFileId ? targets.get(d.targetFileId) : undefined
    const base = { id: String(d.id), kind: d.kind, via, ambiguous: Boolean(d.ambiguous), target: t ? fileRef(t) : null, targetPath: d.targetPath ?? null, targetKey: d.targetKey ? unscopedKey(d.targetKey) : null }
    let state: UseState
    if (!d.targetFileId) state = 'missing'
    else if (!t) state = 'unknown-target'
    else if (t.status !== 'present') state = 'missing'
    else if (d.ambiguous) state = 'ambiguous'
    else if (d.targetPath) {
      // Judged against where the target is now, not how it was found: a target that moved since the row
      // was resolved reads "moved" even when the row still says it was found by path.
      const [want, have] = [d.targetPath.normalize('NFC'), t.relPath.normalize('NFC')]
      state = want === have ? 'ok' : want.toLowerCase() === have.toLowerCase() ? 'case' : 'moved'
    } else state = via === 'case' ? 'case' : 'ok'
    return { ...base, state }
  })
}

export interface GraphEdge {
  id: string
  sourceFileId: string
  targetFileId: string | null
  targetPath: string | null
  kind: string
  via: ReferenceVia | null
  ambiguous: boolean
}

export interface TraverseOptions {
  maxDepth?: number
  maxNodes?: number
  kinds?: readonly string[]
  excludeKinds?: readonly string[]
  /** Record matching outgoing edges without adding their targets to visited nodes or expanding past them. */
  stopOnKinds?: readonly string[]
}

export interface ReferenceGraph {
  rootIds: string[]
  nodeIds: string[]
  depthByNode: Map<string, number>
  edges: GraphEdge[]
  missingEdges: GraphEdge[]
  truncated: boolean
  maxDepthReached: number
}

function toGraphEdge(d: Record<string, unknown>): GraphEdge {
  return {
    id: String(d.id ?? ''),
    sourceFileId: String(d.sourceFileId ?? ''),
    targetFileId: typeof d.targetFileId === 'string' || typeof d.targetFileId === 'number' ? String(d.targetFileId) : null,
    targetPath: typeof d.targetPath === 'string' ? d.targetPath : null,
    kind: String(d.kind ?? ''),
    via: (d.via as ReferenceVia | null) ?? null,
    ambiguous: Boolean(d.ambiguous),
  }
}

/** Batched 1-hop outgoing reference edges keyed by `sourceFileId`. Uses `payload.find` (fake-Payload compatible). */
export async function outgoingForMany(
  payload: Payload,
  sourceFileIds: readonly string[],
  opts: { kinds?: readonly string[]; excludeKinds?: readonly string[] } = {},
): Promise<Map<string, GraphEdge[]>> {
  const out = new Map<string, GraphEdge[]>()
  const unique = [...new Set(sourceFileIds.filter(Boolean))]
  for (const batch of chunked(unique, CHUNK)) {
    const conds: Where[] = [batch.length === 1 ? { sourceFileId: { equals: batch[0]! } } : { sourceFileId: { in: batch } }]
    if (opts.kinds?.length) conds.push(opts.kinds.length === 1 ? { kind: { equals: opts.kinds[0]! } } : { kind: { in: [...opts.kinds] } })
    if (opts.excludeKinds?.length) conds.push({ kind: { not_in: [...opts.excludeKinds] } })
    const res = await payload.find({
      collection: 'file-references',
      where: conds.length === 1 ? conds[0] : { and: conds },
      select: { sourceFileId: true, targetFileId: true, targetPath: true, kind: true, via: true, ambiguous: true },
      sort: ['analyzer', 'ordinal', 'id'],
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    for (const raw of res.docs as unknown as Record<string, unknown>[]) {
      const edge = toGraphEdge(raw)
      if (!edge.sourceFileId) continue
      const list = out.get(edge.sourceFileId)
      if (list) list.push(edge)
      else out.set(edge.sourceFileId, [edge])
    }
  }
  return out
}

/** Batched 1-hop incoming reference edges keyed by `targetFileId`. */
export async function incomingForMany(
  payload: Payload,
  targetFileIds: readonly string[],
  opts: { kinds?: readonly string[]; excludeKinds?: readonly string[] } = {},
): Promise<Map<string, GraphEdge[]>> {
  const out = new Map<string, GraphEdge[]>()
  const unique = [...new Set(targetFileIds.filter(Boolean))]
  for (const batch of chunked(unique, CHUNK)) {
    const conds: Where[] = [batch.length === 1 ? { targetFileId: { equals: batch[0]! } } : { targetFileId: { in: batch } }]
    if (opts.kinds?.length) conds.push(opts.kinds.length === 1 ? { kind: { equals: opts.kinds[0]! } } : { kind: { in: [...opts.kinds] } })
    if (opts.excludeKinds?.length) conds.push({ kind: { not_in: [...opts.excludeKinds] } })
    const res = await payload.find({
      collection: 'file-references',
      where: conds.length === 1 ? conds[0] : { and: conds },
      select: { sourceFileId: true, targetFileId: true, targetPath: true, kind: true, via: true, ambiguous: true },
      sort: ['analyzer', 'ordinal', 'id'],
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    for (const raw of res.docs as unknown as Record<string, unknown>[]) {
      const edge = toGraphEdge(raw)
      if (!edge.targetFileId) continue
      const list = out.get(edge.targetFileId)
      if (list) list.push(edge)
      else out.set(edge.targetFileId, [edge])
    }
  }
  return out
}

/** Bounded, cycle-safe transitive BFS over `file-references` starting at `rootFileIds`. */
export async function traverseReferences(
  payload: Payload,
  rootFileIds: readonly string[],
  opts: TraverseOptions = {},
): Promise<ReferenceGraph> {
  const maxDepth = Math.max(0, Math.min(opts.maxDepth ?? 8, 32))
  const maxNodes = Math.max(1, Math.min(opts.maxNodes ?? 2000, 10_000))
  const excludeKinds = opts.excludeKinds ?? SIDECAR_KINDS
  const stopOn = opts.stopOnKinds?.length ? new Set(opts.stopOnKinds) : null

  const rootIds: string[] = []
  const nodeIds: string[] = []
  const visited = new Set<string>()
  const depthByNode = new Map<string, number>()
  const edges: GraphEdge[] = []
  const missingEdges: GraphEdge[] = []
  let truncated = false
  let maxDepthReached = 0

  for (const rawRoot of rootFileIds) {
    const id = String(rawRoot)
    if (!id || visited.has(id)) continue
    if (nodeIds.length >= maxNodes) {
      truncated = true
      break
    }
    visited.add(id)
    rootIds.push(id)
    nodeIds.push(id)
    depthByNode.set(id, 0)
  }

  let frontier = [...rootIds]
  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
    const bySource = await outgoingForMany(payload, frontier, { kinds: opts.kinds, excludeKinds })
    const nextFrontier: string[] = []
    for (const srcId of frontier) {
      for (const edge of bySource.get(srcId) ?? []) {
        edges.push(edge)
        if (!edge.targetFileId) {
          missingEdges.push(edge)
          continue
        }
        if (stopOn?.has(edge.kind)) continue
        if (!visited.has(edge.targetFileId)) {
          if (nodeIds.length >= maxNodes) {
            truncated = true
            continue
          }
          visited.add(edge.targetFileId)
          nodeIds.push(edge.targetFileId)
          depthByNode.set(edge.targetFileId, depth + 1)
          if (depth + 1 > maxDepthReached) maxDepthReached = depth + 1
          nextFrontier.push(edge.targetFileId)
        }
      }
    }
    if (depth + 1 >= maxDepth && nextFrontier.length > 0) truncated = true
    frontier = nextFrontier
  }

  return { rootIds, nodeIds, depthByNode, edges, missingEdges, truncated, maxDepthReached }
}
