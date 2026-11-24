/**
 * Test helpers for the step-3 gate (scanning + indexing), docs/areas/file-io.md §12.
 *
 * Independence rule: the disk listing here uses plain `fs`, never the storage adapter or the
 * indexer, so the index is checked against a second opinion. The ignore rules used for that
 * listing are a deliberate, small copy of the documented built-in defaults (file-io.md §9).
 */
import { createHash } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { Payload } from 'payload'
import { expect } from 'vitest'

import { currentOs, localAdapter } from '@/storage'
import type { FolderSource, MountedRoot, RelPath, StorageAdapter } from '@/storage'

// ---------------------------------------------------------------- records

export interface FileRec {
  id: string | number
  sourceId: string
  relPath: string
  identityKey: string
  name: string
  ext: string
  kind: string
  class: string
  assetType: string
  size: number
  mtimeMs: number
  fileId?: string | null
  checksum: string | null
  status: 'present' | 'missing' | 'offline' | 'error'
  errorCode?: string | null
}

export interface EventRec {
  id: string | number
  fileRecordId: string
  type: 'added' | 'changed' | 'moved' | 'removed' | 'restored'
  fromPath?: string | null
  toPath?: string | null
  at: string
}

/** Keeps these helpers typecheckable whether or not the generated Payload types know the collections yet. */
interface LoosePayload {
  find(args: Record<string, unknown>): Promise<{ docs: unknown[] }>
}

const loose = (p: Payload) => p as unknown as LoosePayload

export async function fetchFiles(payload: Payload, sourceId: string): Promise<FileRec[]> {
  const res = await loose(payload).find({
    collection: 'files',
    where: { sourceId: { equals: sourceId } },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  return res.docs as FileRec[]
}

export async function fetchEvents(payload: Payload, fileId: string | number): Promise<EventRec[]> {
  const res = await loose(payload).find({
    collection: 'file-events',
    where: { fileRecordId: { equals: String(fileId) } },
    sort: 'at',
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  return res.docs as EventRec[]
}

export async function findRec(payload: Payload, sourceId: string, relPath: string): Promise<FileRec | undefined> {
  return (await fetchFiles(payload, sourceId)).find((r) => r.relPath === relPath)
}

/** The result counters may be numbers or arrays of items; this accepts either. */
export const count = (v: unknown): number => (Array.isArray(v) ? v.length : typeof v === 'number' ? v : 0)

// ---------------------------------------------------------------- waiting

/** Polls until `fn` returns something truthy. Never a fixed sleep. */
export async function waitFor<T>(
  fn: () => T | Promise<T>,
  opts: { timeoutMs?: number; intervalMs?: number; description?: string } = {},
): Promise<NonNullable<Awaited<T>>> {
  const { timeoutMs = 30_000, intervalMs = 50, description = 'condition' } = opts
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  for (;;) {
    try {
      const v = await fn()
      if (v) return v as NonNullable<Awaited<T>>
    } catch (e) {
      lastError = e
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${timeoutMs} ms waiting for ${description}${lastError ? `: ${String(lastError)}` : ''}`)
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
}

// ---------------------------------------------------------------- independent disk listing

const IGNORED_DIRS = new Set([
  '.git', '.svn', '.hg', 'node_modules', '.vs', '.idea', '.vscode',
  '.godot', '.import', 'Intermediate', 'Saved', 'DerivedDataCache', 'Binaries',
  'Library', 'Temp', 'Obj', '$RECYCLE.BIN', 'System Volume Information',
])
const IGNORED_FILES = new Set(['Thumbs.db', 'desktop.ini', '.DS_Store'])

/** Mirror of the documented built-in ignore defaults, for the plain-fs listing only. */
export function defaultIsIgnored(rel: string, isDir: boolean): boolean {
  const name = rel.split('/').pop() as string
  if (isDir) return IGNORED_DIRS.has(name)
  return (
    IGNORED_FILES.has(name) ||
    name.startsWith('._') ||
    /\.(tmp|swp|blend1|blend@)$/.test(name) ||
    name.endsWith('~') ||
    name.startsWith('~$') ||
    name.startsWith('.~lock.')
  )
}

export interface DiskEntry {
  rel: string
  size: number
  mtimeMs: number
}

export type IgnorePredicate = (rel: string, isDir: boolean) => boolean

/** Walks `root` with plain fs. Skips links. Relative paths are POSIX and the real on-disk spelling, like RelPath. */
export function listDisk(root: string, isIgnored: IgnorePredicate = defaultIsIgnored): Map<string, DiskEntry> {
  const out = new Map<string, DiskEntry>()
  const walk = (dir: string, prefix: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const rel = (prefix ? `${prefix}/${e.name}` : e.name)
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) {
        if (!isIgnored(rel, true) && !defaultIsIgnored(rel, true)) walk(path.join(dir, e.name), rel)
      } else if (e.isFile()) {
        if (isIgnored(rel, false) || defaultIsIgnored(rel, false)) continue
        try {
          const st = fs.statSync(path.join(dir, e.name))
          out.set(rel, { rel, size: st.size, mtimeMs: st.mtimeMs })
        } catch {
          /* vanished while listing */
        }
      }
    }
  }
  walk(root, '')
  return out
}

export interface MatchOptions {
  /** Extra ignore rules (for example the patterns written to a .gamegridignore). */
  isIgnored?: IgnorePredicate
  /** Paths the index may or may not hold (not required, not an error). */
  tolerate?: (rel: string) => boolean
  /** Accept `status: 'error'` for files that exist on disk (odd names, unreadable files). */
  allowError?: boolean
}

/**
 * Diffs the `files` collection against the real disk. Returns human-readable problems; an empty
 * list means "index == disk". Rules:
 *  - every disk file has exactly one live record with the same relPath, size and status present;
 *  - no live (present/error) record points at a path that is not on disk;
 *  - a `missing` record must not point at a path that exists on disk;
 *  - no two live records share an identityKey.
 */
export async function indexMatchesDisk(
  payload: Payload,
  sourceId: string,
  root: string,
  opts: MatchOptions = {},
): Promise<string[]> {
  const disk = listDisk(root, opts.isIgnored)
  const records = await fetchFiles(payload, sourceId)
  const problems: string[] = []
  const tolerate = opts.tolerate ?? (() => false)

  const live = records.filter((r) => r.status === 'present' || r.status === 'error')
  const byRel = new Map<string, FileRec[]>()
  for (const r of live) byRel.set(r.relPath, [...(byRel.get(r.relPath) ?? []), r])

  for (const [rel, d] of disk) {
    if (tolerate(rel) && !byRel.has(rel)) continue
    const recs = byRel.get(rel) ?? []
    if (recs.length === 0) {
      problems.push(`on disk but not indexed: ${rel}`)
      continue
    }
    if (recs.length > 1) problems.push(`indexed ${recs.length} times: ${rel}`)
    const r = recs[0]!
    if (r.status === 'error' && !opts.allowError) problems.push(`status error: ${rel} (${r.errorCode ?? 'no code'})`)
    if (r.status === 'present' && r.size !== d.size) problems.push(`size ${r.size} != disk ${d.size}: ${rel}`)
  }
  for (const r of live) {
    if (!disk.has(r.relPath) && !tolerate(r.relPath)) problems.push(`indexed (${r.status}) but not on disk: ${r.relPath}`)
  }
  for (const r of records) {
    if (r.status === 'missing' && disk.has(r.relPath)) problems.push(`marked missing but on disk: ${r.relPath}`)
  }
  const seen = new Map<string, string>()
  for (const r of live) {
    const prev = seen.get(r.identityKey)
    if (prev !== undefined) problems.push(`duplicate identityKey ${r.identityKey}: ${prev} and ${r.relPath}`)
    seen.set(r.identityKey, r.relPath)
  }
  return problems
}

export async function expectIndexMatchesDisk(
  payload: Payload,
  sourceId: string,
  root: string,
  opts: MatchOptions = {},
): Promise<void> {
  expect(await indexMatchesDisk(payload, sourceId, root, opts)).toEqual([])
}

/** For watcher tests: waits until the index equals the disk, reporting the last diff on timeout. */
export async function waitForIndexMatchesDisk(
  payload: Payload,
  sourceId: string,
  root: string,
  opts: MatchOptions & { timeoutMs?: number } = {},
): Promise<void> {
  await waitFor(
    async () => {
      const problems = await indexMatchesDisk(payload, sourceId, root, opts)
      if (problems.length > 0) throw new Error(problems.slice(0, 5).join('; '))
      return true
    },
    { timeoutMs: opts.timeoutMs ?? 60_000, intervalMs: 100, description: 'index == disk' },
  )
}

// ---------------------------------------------------------------- fixtures

export const sha256 = (data: Buffer | string): string => `sha256:${createHash('sha256').update(data).digest('hex')}`

/** Same length, different bytes per seed. */
export const bytes = (seed: number, len = 64): Buffer => Buffer.alloc(len, seed)

export const abs = (root: string, rel: string): string => path.join(root, ...rel.split('/'))

export function write(root: string, rel: string, content: Buffer | string = bytes(1)): void {
  const file = abs(root, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

export function mv(root: string, from: string, to: string): void {
  fs.mkdirSync(path.dirname(abs(root, to)), { recursive: true })
  fs.renameSync(abs(root, from), abs(root, to))
}

export const rm = (root: string, rel: string): void => fs.rmSync(abs(root, rel), { recursive: true, force: true })

/** Changes content without changing size, and moves mtime forward so the change is visible. */
export function rewriteSameSize(root: string, rel: string, content: Buffer): void {
  const file = abs(root, rel)
  const before = fs.statSync(file)
  expect(content.length).toBe(before.size)
  fs.writeFileSync(file, content)
  const t = new Date(before.mtimeMs + 5_000)
  fs.utimesSync(file, t, t)
}

/** A small tree with a mix of classes. Ten files, so one delete never trips the mass-delete guard. */
export function seedTree(root: string): Record<string, Buffer> {
  const files: Record<string, Buffer> = {
    'chars/hero/hero.glb': bytes(10, 200),
    'chars/hero/hero.png': bytes(11, 120),
    'chars/hero/hero.tscn': Buffer.from('[gd_scene format=3]\n'),
    'chars/villain.fbx': bytes(12, 300),
    'props/Barrel.png': bytes(13, 90),
    'props/crate.obj': Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'),
    'maps/level1.umap': bytes(14, 150),
    'maps/hero.uasset': bytes(15, 170),
    'docs/notes.xyz': bytes(16, 40),
    'sprites/spr_player.yy': Buffer.from('{"name":"spr_player"}'),
  }
  for (const [rel, content] of Object.entries(files)) write(root, rel, content)
  return files
}

// ---------------------------------------------------------------- environment

export interface Env {
  base: string
  root: string
  sourceId: string
  source: FolderSource
  cleanup(): void
}

let counter = 0

/** A fresh temp root plus a FolderSource with a unique id (files are unique per source). */
export function makeEnv(label = 'idx'): Env {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `gg-${label}-`))
  const root = path.join(base, 'Root')
  fs.mkdirSync(root)
  const sourceId = `src-${label}-${process.pid}-${++counter}-${Math.random().toString(36).slice(2, 8)}`
  const source = {
    id: sourceId,
    name: `Fixture ${label}`,
    caseSensitive: 'auto',
    mappings: { [currentOs()]: root },
    ignore: [],
    watchMode: 'off',
  } as FolderSource
  return {
    base,
    root,
    sourceId,
    source,
    cleanup: () => {
      try {
        fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        /* temp dir, best effort */
      }
    },
  }
}

/** True when the filesystem under `dir` folds case (NTFS, APFS default). */
export function isCaseInsensitiveFs(dir: string): boolean {
  const probe = path.join(dir, `CaseProbe-${Date.now()}`)
  fs.writeFileSync(probe, '')
  try {
    return fs.existsSync(path.join(dir, path.basename(probe).toLowerCase()))
  } finally {
    fs.rmSync(probe, { force: true })
  }
}

/**
 * Boots Payload on a temp SQLite file. DATABASE_URL must be set before the config is imported,
 * exactly as in tests/int/api.int.spec.ts.
 */
export async function bootPayload(): Promise<{ payload: Payload; close(): Promise<void> }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-idx-db-'))
  process.env.DATABASE_URL = `file:${path.join(dir, 'test.db').replace(/\\/g, '/')}`
  process.env.PAYLOAD_SECRET ||= 'test-secret'
  const { getPayload } = await import('payload')
  const { default: config } = await import('@/payload.config')
  const payload = await getPayload({ config: await config })
  return {
    payload,
    close: async () => {
      await payload?.destroy?.()
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        /* Windows keeps the SQLite file locked a moment; it is a temp dir */
      }
    },
  }
}

// ---------------------------------------------------------------- adapter spy

export interface AdapterHooks {
  /** Runs just before the adapter hashes `rel` (use it to delete the file mid-scan). */
  beforeHash?(rel: string): void | Promise<void>
  /** Return an error to make hashing `rel` fail (an unreadable file). */
  hashError?(rel: string): Error | undefined
}

export interface AdapterSpy {
  adapter: StorageAdapter
  hooks: AdapterHooks
  /** Every stat/hash/openRead/readBytes call that reached the real adapter. */
  calls: { method: 'stat' | 'hash' | 'openRead' | 'readBytes'; rel: string }[]
}

/** Wraps the real local adapter. Behaviour is unchanged unless a hook says otherwise. */
export function spyAdapter(real: StorageAdapter = localAdapter): AdapterSpy {
  const calls: AdapterSpy['calls'] = []
  const hooks: AdapterHooks = {}
  const wrapRoot = (root: MountedRoot): MountedRoot =>
    new Proxy(root, {
      get(target, prop) {
        const v = Reflect.get(target, prop, target) as unknown
        if (typeof v !== 'function') return v
        const fn = (v as (...a: unknown[]) => unknown).bind(target)
        if (prop === 'hash') {
          return async (rel: RelPath, signal?: AbortSignal) => {
            calls.push({ method: 'hash', rel })
            await hooks.beforeHash?.(rel)
            const err = hooks.hashError?.(rel)
            if (err) throw err
            return fn(rel, signal)
          }
        }
        if (prop === 'stat' || prop === 'openRead' || prop === 'readBytes') {
          return (rel: RelPath, ...rest: unknown[]) => {
            calls.push({ method: prop, rel })
            return fn(rel, ...rest)
          }
        }
        return fn
      },
    })
  const adapter = new Proxy(real, {
    get(target, prop) {
      if (prop === 'mount') return async (source: FolderSource) => wrapRoot(await target.mount(source))
      return Reflect.get(target, prop, target) as unknown
    },
  })
  return { adapter, hooks, calls }
}

/**
 * Waits until a started watcher really delivers events, by writing probe files until one is
 * indexed. Avoids a fixed "give the watcher a moment" sleep. Probe files stay on disk and in the
 * index, so index == disk still holds afterwards.
 */
export async function probeWatcher(payload: Payload, env: Env, timeoutMs = 30_000): Promise<void> {
  let i = 0
  await waitFor(
    async () => {
      write(env.root, `probe/probe-${i}.png`, bytes(200 + (i % 50), 8 + i))
      i++
      await new Promise((r) => setTimeout(r, 150))
      return (await fetchFiles(payload, env.sourceId)).some((r) => r.relPath.startsWith('probe/'))
    },
    { timeoutMs, intervalMs: 50, description: 'the watcher to deliver its first event' },
  )
  // Earlier probes can still be in flight: wait until every probe written is indexed, so a snapshot
  // taken right after this returns is stable (a late probe landing after it caused 12 != 11 under load).
  await waitFor(async () => (await fetchFiles(payload, env.sourceId)).filter((r) => r.relPath.startsWith('probe/')).length >= i, {
    timeoutMs,
    intervalMs: 50,
    description: 'all probe files to be indexed',
  })
}
