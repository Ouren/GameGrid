/**
 * The preview sources of a Quake `.map` and of a `.wad` (docs/engines/quake.md §2.8): where a map's
 * WADs and palette are (§2.5 steps 1 and 2, quakeWads.ts) and its loose-image textures (§2.9, then
 * §2.5 step 3). Everything comes from the file index and stored analysis rows; the only bytes read
 * are the map's `.map.import`, by findFuncGodotScenes. No WAD is opened here: the browser reads it by
 * ranges. Texture names and Godot settings are untrusted: they reach the disk only as FileAccess
 * references, encoded so that '%', '?' and '#' are literal.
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

import { deadline, within, YIELD_MS } from './quakeDeadline'
import { chosenPalette, QUAKE_PALETTE_CHOICE_MS, type ChosenPalette } from './quakePaletteChoice'
import { findQuakePalette, findQuakeTextureFiles, QUAKE_WAD_LOOKUP, type QuakePaletteFile, type QuakeTextureFiles } from './quakeWads'
import type { PreviewSource } from './types'

export { deadline, within } from './quakeDeadline'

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
  yieldMs: YIELD_MS,
  /** Settings resources looked at when no scene names one. More than this is "not exactly one". */
  settingsRows: 200,
} as const

export interface QuakeLookupLimits {
  /** References for loose images. The WAD search has a cap of its own (QUAKE_WAD_LOOKUP.refs). */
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
  /** `first`: found in the first of the folders. */
  found: { name: string; id: Id; first: boolean }[]
  /** The lookup stopped before it had tried every folder for every name. */
  incomplete: boolean
}

/**
 * Each name in each folder, one folder at a time, so that names found early are not asked for again.
 * `folders` are references ending in '/' or empty, best first.
 */
async function lookUp(access: FileAccess, mapId: Id, names: string[], folders: string[], refLimit: number, signal: AbortSignal, check: () => Promise<void>): Promise<Lookup> {
  const { extensions, refsPerCall } = QUAKE_TEXTURE_LOOKUP
  const found = new Map<string, { id: Id; first: boolean }>()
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
          if (doc && !found.has(name)) found.set(name, { id: doc.id, first: folder === folders[0] })
        })
      }
      unresolved = unresolved.filter((name) => !found.has(name))
      if (incomplete) break
    }
  } catch {
    incomplete = true
  }
  return { found: names.flatMap((name) => (found.has(name) ? [{ name, ...found.get(name)! }] : [])), incomplete }
}

async function textures(payload: Payload, access: FileAccess, map: MapFile, names: string[], limits: QuakeLookupLimits, total: AbortSignal, totalCheck: () => Promise<void>, found: (join: FuncGodotJoin) => void): Promise<Lookup & { hasConfigured: boolean }> {
  if (names.length === 0) return { found: [], incomplete: false, hasConfigured: false }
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
  return { found: result.found, incomplete: gaveUp || result.incomplete, hasConfigured: configured !== null }
}

// ------------------------------------------------------------------ the WADs and the palette

const rawUrl = (id: Id) => `/files/${id}/raw`

type MapSource = Extract<PreviewSource, { kind: 'quake-map' }>
type PaletteFields = Pick<MapSource, 'paletteUrl' | 'paletteUnsearched' | 'paletteWrongSize' | 'paletteProject' | 'paletteChoice'>
type WadFields = Pick<MapSource, 'wads' | 'missingWads' | 'unsearchedWads' | 'wadSearchStopped'> & PaletteFields

/** What the source says of the palette: the project's chosen one, or else what the search found. */
function paletteFields(chosen: ChosenPalette, found: QuakePaletteFile): PaletteFields {
  const out: PaletteFields = { ...chosen.fields }
  if (chosen.fileRecordId !== undefined) return { ...out, paletteUrl: rawUrl(chosen.fileRecordId) }
  if (found.state === 'found') return { ...out, paletteUrl: rawUrl(found.fileRecordId) }
  if (found.state === 'unsearched') out.paletteUnsearched = true
  if (found.wrongSize) out.paletteWrongSize = found.wrongSize
  return out
}

const NO_WADS: QuakeTextureFiles = { wads: [], missing: [], unsearched: [], refused: [], stoppedEarly: false, palette: { state: 'none' } }

/** What the browser needs to read the map's WADs: app routes and file names, nothing else. */
async function wadFields(access: FileAccess, map: MapFile, data: Record<string, unknown>, chosen: ChosenPalette | null, totalMs: number, leftMs: number): Promise<WadFields> {
  const listed = listedWads(data)
  // At most half of the request's time, so that loose images always have theirs, and never more than
  // is left of it: the search has a clock of its own, which must not outlast the request's.
  const found = listed.length === 0 ? NO_WADS : await findQuakeTextureFiles(access, map, data, { totalMs: Math.min(QUAKE_WAD_LOOKUP.totalMs, totalMs / 2, leftMs) }, { skipPalette: chosen?.fileRecordId !== undefined })
  // A name that is not a .wad file name is never looked for, so it was not searched either.
  const notSearched = new Set([...found.unsearched, ...found.refused])
  // The first place in the list where a WAD may be that nobody looked at.
  const gap = Math.min(Infinity, ...[...notSearched].map((name) => listed.indexOf(name)))
  const out: WadFields = {
    wads: found.wads.map((w) => ({ name: w.name, url: rawUrl(w.fileRecordId), ...(w.position > gap ? { afterUnsearched: true } : {}) })),
    missingWads: found.missing,
    unsearchedWads: listed.filter((name): name is string => typeof name === 'string' && notSearched.delete(name)),
  }
  if (found.stoppedEarly) out.wadSearchStopped = true
  return chosen ? { ...out, ...paletteFields(chosen, found.palette) } : out
}

/** A map that lists no WAD has no use for a palette either, so nothing about one is looked at. */
const listedWads = (data: Record<string, unknown>): unknown[] => (Array.isArray(data.wads) ? data.wads : [])

// ------------------------------------------------------------------ the sources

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
  const started = performance.now()
  const total = AbortSignal.timeout(totalMs)
  const totalCheck = deadline(totalMs)
  try {
    // No references: this only opens the map's record and its folder.
    await within(access.resolveSiblings(file.id, []), total)
  } catch {
    // A folder that cannot be opened. A slow one is left to the lookup, which will report itself incomplete.
    if (!total.aborted) return none('preview unavailable')
  }

  // A small part of the request's time: the searches after it keep theirs.
  const chosen = listedWads(data).length === 0 ? null : await chosenPalette(payload, file.sourceId, Math.min(QUAKE_PALETTE_CHOICE_MS, totalMs / 4), total)

  // First: WAD textures come before loose images, and this search is small.
  const wads = await wadFields(access, file, data, chosen, totalMs, total.aborted ? 0 : Math.max(0, totalMs - (performance.now() - started)))

  const listed = Array.isArray(data.textures) ? data.textures.slice(0, QUAKE_TEXTURE_LOOKUP.names) : []
  const names = [...new Set(listed.flatMap((t) => textureRefName(record(t)?.name) ?? []))]
  let join: FuncGodotJoin | null = null
  const result = await textures(payload, access, file, names, limits, total, totalCheck, (found) => void (join = found))
  // Once, here: a search that was given up on and ends after this is nobody's.
  if (join) deps.onSceneJoin?.(join)

  const out: Extract<PreviewSource, { kind: 'quake-map' }> = {
    kind: 'quake-map',
    name: file.name,
    url: rawUrl(file.id),
    fileRecordId: file.id,
    textures: result.found.map((t) => ({ name: t.name, url: rawUrl(t.id), ...(result.hasConfigured && t.first ? { configured: true as const } : {}) })),
    ...wads,
  }
  if (result.incomplete || data.texturesTruncated === true || (Array.isArray(data.textures) && data.textures.length > QUAKE_TEXTURE_LOOKUP.names)) {
    out.texturesIncomplete = true
  }
  return out
}

/**
 * The texture sheet of a `.wad` (a present, non-code record with the extension `wad`). The browser
 * reads the WAD by ranges, so its size needs no cap of its own: what is asked for and what is
 * decoded are capped there. The palette is the one chosen for the project that owns the WAD's folder;
 * without a usable one it is looked for from that folder.
 */
export async function quakeWadSource(payload: Payload, file: MapFile, deps: QuakePreviewDeps = {}): Promise<PreviewSource> {
  if (deps.inCompare) return none('WAD texture sheets are not available in Compare yet')
  const row = (await rowsOf(payload, file.id)).find((r) => r.analyzer === 'quake-wad')
  // A .wad with another magic, such as Doom's, gets no row.
  const unknown = 'not analyzed yet, or not a Quake or Half-Life WAD'
  if (!row) return none(unknown)
  if (row.error) return none(`could not analyse this file: ${String(row.error).slice(0, 200)}`)
  if (record(row.data)?.kind !== 'quake-wad') return none(unknown)

  const { access } = deps
  if (!access) return none('preview unavailable')
  const chosen = await chosenPalette(payload, file.sourceId, QUAKE_PALETTE_CHOICE_MS)
  const searched: QuakePaletteFile = chosen.fileRecordId === undefined ? await findQuakePalette(access, file) : { state: 'none' }
  return { kind: 'quake-wad', name: file.name, url: rawUrl(file.id), fileRecordId: file.id, ...paletteFields(chosen, searched) }
}
