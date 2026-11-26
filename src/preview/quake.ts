/**
 * The preview source of a Quake `.map` (docs/engines/quake.md §2.8) and where its loose-image
 * textures are (§2.9, then §2.5 step 3). Everything comes from the file index and stored analysis
 * rows; the only bytes read are the map's `.map.import`, by findFuncGodotScenes. Texture names and
 * Godot settings are untrusted: they reach the disk only as FileAccess references, encoded so that
 * '%', '?' and '#' are literal. WAD textures are not looked up yet.
 *
 * This runs inside a page request, so the work is bounded in references and in time. A lookup that
 * fails or is too slow costs textures, never the preview.
 */
import type { Payload } from 'payload'

import { findFuncGodotScenes, type FuncGodotJoin } from '@/analysis/quakeFuncGodot'
import { FUNC_GODOT_ROW_VERSION, isResPath, literalRef, resSegments } from '@/engine/quake/funcgodot'
import { QUAKE_LIMITS, TEXTURE_OVERFLOW_NAME } from '@/engine/quake/limits'
import { textureSurface } from '@/engine/quake/surface'
import { SURFACE } from '@/engine/quake/geometryTypes'
import { isCodeFile } from '@/lib/codeFiles'
import type { FileAccess, FileDoc } from '@/storage/fileAccess'

import type { PreviewSource } from './types'

export const QUAKE_TEXTURE_LOOKUP = {
  /** Texture names taken from the stored row. */
  names: 2048,
  extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'],
  /** `textures/` folders tried above the map's own. */
  parents: 4,
  /** References asked for in one preview: names x extensions x (the configured folder and 5 `textures/`). */
  refs: 2048 * 5 * 6,
  /** References per resolveSiblings call; the clock is looked at between calls. A multiple of 5. */
  refsPerCall: 2000,
  /** Time for finding the FuncGodot texture folder. After it, only `textures/` folders are tried. */
  joinMs: 2500,
  /** Time for everything, the FuncGodot folder included. */
  totalMs: 6000,
  /** After this long the search lets the server's other work run before going on. */
  yieldMs: 15,
  /** Settings resources looked at when no scene names one. More than this is "not exactly one". */
  settingsRows: 200,
} as const

export interface QuakeLookupLimits {
  refs?: number
  joinMs?: number
  totalMs?: number
}

export interface QuakePreviewDeps {
  access?: FileAccess
  /** Compare has no map viewer yet. */
  inCompare?: boolean
  /**
   * Told, before the source is returned, what the search for the map's Godot scenes found, so that
   * the same request need not search again. Not told when no search was run, or when it failed or
   * stopped at a limit.
   */
  onSceneJoin?: (join: FuncGodotJoin) => void
}

type Id = string | number
interface MapFile {
  id: Id
  name: string
  relPath: string
  sourceId: string
  size?: number | null
}
interface Row {
  analyzer: string
  analyzerVersion?: number
  checksum?: string
  data?: unknown
  error?: string | null
}

const TOO_LARGE = 'too large to preview (over 64 MB)'
const SETTINGS_CLASS = 'FuncGodotMapSettings'
const MAX_WADS = 64
const none = (reason: string): PreviewSource => ({ kind: 'none', reason })
const record = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

async function rowsOf(payload: Payload, id: Id): Promise<Row[]> {
  const res = await payload.find({ collection: 'file-metadata', where: { fileRecordId: { equals: String(id) } }, depth: 0, limit: 0, pagination: false, overrideAccess: true })
  return res.docs as unknown as Row[]
}

/**
 * A stored texture name that may be looked up, or null. Refused: climbing or absolute names,
 * backslashes, control characters, TrenchBroom's no-texture placeholder, and names of surfaces that
 * are never drawn with a picture (tool textures and sky).
 */
export function textureRefName(name: unknown): string | null {
  if (typeof name !== 'string' || name === '' || name.length > 1024) return null
  if (/\p{Cc}|\\/u.test(name) || name.startsWith('/') || /^[a-z]:/i.test(name)) return null
  if (name.split('/').some((s) => s === '' || s === '.' || s === '..')) return null
  const lower = name.toLowerCase()
  if (lower === '__tb_empty' || lower === TEXTURE_OVERFLOW_NAME) return null
  const surface = textureSurface(name)
  return surface === SURFACE.tool || surface === SURFACE.sky ? null : name
}

const segments = (relPath: string): string[] => (relPath === '' ? [] : relPath.split('/'))

/**
 * The reference from a map's folder to a folder of the same source, ending in '/' or empty. Both
 * paths are root-relative and as indexed; their names are encoded to be taken literally.
 */
export function relativeFolderRef(mapRelPath: string, folderRelPath: string): string {
  const from = segments(mapRelPath).slice(0, -1)
  const to = segments(folderRelPath)
  let common = 0
  while (common < from.length && common < to.length && from[common]!.normalize('NFC') === to[common]!.normalize('NFC')) common++
  return '../'.repeat(from.length - common) + to.slice(common).map((s) => `${literalRef(s)}/`).join('')
}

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
    if (performance.now() - yielded >= QUAKE_TEXTURE_LOOKUP.yieldMs) {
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

// ------------------------------------------------------------------ the FuncGodot texture folder

/** The godot row of a file, when it is current and free of errors. */
async function godotData(payload: Payload, access: FileAccess, id: Id): Promise<Record<string, unknown> | null> {
  const [file, rows] = await Promise.all([access.get(id), rowsOf(payload, id)])
  const row = rows.find((r) => r.analyzer === 'godot')
  if (!file || !row || row.error || !((row.analyzerVersion ?? 0) >= FUNC_GODOT_ROW_VERSION) || row.checksum !== file.checksum) return null
  return record(row.data)
}

/**
 * The only project-owned FuncGodotMapSettings resource of the Godot project in `prefix`, or null when
 * there is none or more than one. The plugin's own under addons/ and nested projects do not count.
 */
async function onlyProjectSettings(payload: Payload, access: FileAccess, map: MapFile, prefix: string, check: () => Promise<void>): Promise<Id | null> {
  const found = await payload.find({
    collection: 'file-metadata',
    where: { and: [{ analyzer: { equals: 'godot' } }, { 'data.scriptClass': { equals: SETTINGS_CLASS } }] },
    limit: QUAKE_TEXTURE_LOOKUP.settingsRows,
    depth: 0,
    overrideAccess: true,
  })
  // Rows of every project and source: with more than fit, "exactly one" cannot be told.
  if (found.hasNextPage) return null
  const rows = new Map((found.docs as unknown as (Row & { fileRecordId: string })[]).map((r) => [r.fileRecordId, r]))
  const ids = [...rows.keys()].map(Number).filter(Number.isSafeInteger)
  if (ids.length === 0) return null
  await check()
  const files = await payload.find({
    collection: 'files',
    where: { and: [{ id: { in: ids } }, { sourceId: { equals: map.sourceId } }, { status: { equals: 'present' } }, { class: { not_equals: 'code' } }] },
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  const owned: Id[] = []
  for (const file of files.docs as unknown as (FileDoc & { checksum?: string | null })[]) {
    if (!file.relPath.startsWith(prefix) || !file.relPath.toLowerCase().endsWith('.tres')) continue
    const inside = file.relPath.slice(prefix.length)
    if (inside.toLowerCase().startsWith('addons/')) continue
    const row = rows.get(String(file.id))!
    if (row.error || !((row.analyzerVersion ?? 0) >= FUNC_GODOT_ROW_VERSION) || row.checksum !== file.checksum) continue
    await check()
    // Its nearest project.godot must be the map's.
    const depth = inside.split('/').length - 1
    const above = await access.resolveSiblings(file.id, Array.from({ length: depth + 1 }, (_, k) => `${'../'.repeat(k)}project.godot`))
    if (above.findIndex((f) => f !== null) !== depth) continue
    owned.push(file.id)
    if (owned.length > 1) return null
  }
  return owned[0] ?? null
}

/** The root-relative texture folder that the map's FuncGodot settings configure, or null. */
async function configuredFolder(payload: Payload, access: FileAccess, map: MapFile, signal: AbortSignal, check: () => Promise<void>, found: (join: FuncGodotJoin) => void): Promise<string | null> {
  const join = await findFuncGodotScenes({ payload, access }, map.id, { signal, checkpoint: check })
  // Returned, so it ran to its end: what follows may still run out of time without undoing that.
  found(join)
  if (join.kind !== 'func-godot' || !join.inProject || join.resPath === null) return null
  // The project folder: the map's path without the part that res:// stands for.
  const prefix = map.relPath.slice(0, map.relPath.length - (join.resPath.length - 'res://'.length))
  const named = join.scenes.flatMap((s) => s.nodes.map((n) => n.settings))
  // Settings that a node names but that cannot be had, or two different ones: nothing may stand in.
  if (named.some((s) => s.state === 'unresolved')) return null
  const ids = new Map(named.flatMap((s) => (s.state === 'resolved' ? [[String(s.fileRecordId), s.fileRecordId] as const] : [])))
  if (ids.size > 1) return null
  await check()
  const settings = ids.size === 1 ? [...ids.values()][0]! : await onlyProjectSettings(payload, access, map, prefix, check)
  if (settings === null) return null
  await check()
  const folders = record((await godotData(payload, access, settings))?.funcGodot)
  const dir = folders?.baseTextureDir
  if (Array.isArray(folders?.rejected) && folders.rejected.includes('baseTextureDir')) return null
  // No default folder: unset stays unset.
  if (typeof dir !== 'string' || !isResPath(dir, { directory: true })) return null
  // The prefix ends in '/' or is empty; the folder itself must not end in one.
  return `${prefix}${resSegments(dir).join('/')}`.replace(/\/$/, '')
}

// ------------------------------------------------------------------ loose images

interface Lookup {
  found: { name: string; id: Id }[]
  /** The lookup stopped before it had tried every folder for every name. */
  incomplete: boolean
}

/**
 * Each name in each folder, one folder at a time, so that names found early are not asked for again.
 * `folders` are references ending in '/' or empty, best first.
 */
async function lookUp(access: FileAccess, mapId: Id, names: string[], folders: string[], refLimit: number, signal: AbortSignal, check: () => Promise<void>): Promise<Lookup> {
  const { extensions, refsPerCall } = QUAKE_TEXTURE_LOOKUP
  const found = new Map<string, Id>()
  let unresolved = names
  let room = refLimit
  let incomplete = false
  try {
    for (const folder of folders) {
      if (unresolved.length === 0) break
      const refs: string[] = []
      for (const name of unresolved) for (const ext of extensions) refs.push(`${folder}${literalRef(name)}.${ext}`)
      if (refs.length > room) {
        refs.length = room - (room % extensions.length)
        incomplete = true
      }
      room -= refs.length
      for (let at = 0; at < refs.length; at += refsPerCall) {
        signal.throwIfAborted()
        await check()
        const docs = await within(access.resolveSiblings(mapId, refs.slice(at, at + refsPerCall)), signal)
        docs.forEach((doc, i) => {
          const name = unresolved[Math.floor((at + i) / extensions.length)]!
          // The first extension in the list wins.
          if (doc && !found.has(name)) found.set(name, doc.id)
        })
      }
      unresolved = unresolved.filter((name) => !found.has(name))
      if (incomplete) break
    }
  } catch {
    incomplete = true
  }
  return { found: names.flatMap((name) => (found.has(name) ? [{ name, id: found.get(name)! }] : [])), incomplete }
}

async function textures(payload: Payload, access: FileAccess, map: MapFile, names: string[], limits: QuakeLookupLimits, total: AbortSignal, totalCheck: () => Promise<void>, found: (join: FuncGodotJoin) => void): Promise<Lookup> {
  if (names.length === 0) return { found: [], incomplete: false }
  let configured: string | null = null
  // The configured folder was not searched because finding it failed or took too long.
  let gaveUp = false
  try {
    const joinMs = limits.joinMs ?? QUAKE_TEXTURE_LOOKUP.joinMs
    // The timer ends a wait on something that never answers; the checks end a chain that never waits.
    const join = AbortSignal.any([total, AbortSignal.timeout(joinMs)])
    const joinCheck = deadline(joinMs)
    const check = async () => {
      await joinCheck()
      await totalCheck()
    }
    configured = await within(configuredFolder(payload, access, map, join, check, found), join)
  } catch (e) {
    gaveUp = true
    // Too slow, or an error: the textures/ folders are still tried. Only the name is logged: messages can hold paths.
    console.warn('[preview] the FuncGodot texture folder could not be found:', e instanceof Error ? e.name : 'unknown')
  }
  const depth = segments(map.relPath).length - 1
  const folders = Array.from({ length: Math.min(depth, QUAKE_TEXTURE_LOOKUP.parents) + 1 }, (_, k) => `${'../'.repeat(k)}textures/`)
  if (configured !== null) folders.unshift(relativeFolderRef(map.relPath, configured))
  const refs = Math.min(limits.refs ?? QUAKE_TEXTURE_LOOKUP.refs, QUAKE_TEXTURE_LOOKUP.refs)
  const result = await lookUp(access, map.id, names, [...new Set(folders)], refs, total, totalCheck)
  return { found: result.found, incomplete: gaveUp || result.incomplete }
}

// ------------------------------------------------------------------ the source

const strings = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.slice(0, max).filter((s): s is string => typeof s === 'string') : [])

/** `file` is a present, non-code record with the extension `map`. `limits` are only changed by tests. */
export async function quakeMapSource(payload: Payload, file: MapFile, deps: QuakePreviewDeps = {}, limits: QuakeLookupLimits = {}): Promise<PreviewSource> {
  // Decided before anything is looked up.
  if (deps.inCompare) return none('maps are not available in Compare yet')
  // The map of a script file is a web source map, which the analyzer never opens: no row will come.
  if (isCodeFile(file.name.replace(/\.map$/i, ''))) return none('not a Quake map')
  const row = (await rowsOf(payload, file.id)).find((r) => r.analyzer === 'quake-map')
  if (!row) return none('not analyzed yet')
  if (row.error) return none(`could not analyse this file: ${String(row.error).slice(0, 200)}`)
  const data = record(row.data)
  if (data?.kind !== 'quake-map') return none('not analyzed yet')
  if (data.tooComplex === true) return none('this map is too complex to preview')
  if (data.tooLarge === true || (file.size ?? 0) > QUAKE_LIMITS.mapBytes) return none(TOO_LARGE)

  const { access } = deps
  if (!access) return none('preview unavailable')
  const totalMs = limits.totalMs ?? QUAKE_TEXTURE_LOOKUP.totalMs
  const total = AbortSignal.timeout(totalMs)
  const totalCheck = deadline(totalMs)
  try {
    // No references: this only opens the map's record and its folder.
    await within(access.resolveSiblings(file.id, []), total)
  } catch {
    // A folder that cannot be opened. A slow one is left to the lookup, which will report itself incomplete.
    if (!total.aborted) return none('preview unavailable')
  }

  const listed = Array.isArray(data.textures) ? data.textures.slice(0, QUAKE_TEXTURE_LOOKUP.names) : []
  const names = [...new Set(listed.flatMap((t) => textureRefName(record(t)?.name) ?? []))]
  let join: FuncGodotJoin | null = null
  const result = await textures(payload, access, file, names, limits, total, totalCheck, (found) => void (join = found))
  // Once, here: a search that was given up on and ends after this is nobody's.
  if (join) deps.onSceneJoin?.(join)

  const out: Extract<PreviewSource, { kind: 'quake-map' }> = {
    kind: 'quake-map',
    name: file.name,
    url: `/files/${file.id}/raw`,
    fileRecordId: file.id,
    textures: result.found.map((t) => ({ name: t.name, url: `/files/${t.id}/raw` })),
    wads: strings(data.wads, MAX_WADS),
  }
  if (result.incomplete || data.texturesTruncated === true || (Array.isArray(data.textures) && data.textures.length > QUAKE_TEXTURE_LOOKUP.names)) {
    out.texturesIncomplete = true
  }
  return out
}
