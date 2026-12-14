/**
 * Quake-family `.map` analyzer (docs/engines/quake.md §1.0, §5). The extension is shared with source
 * maps and linker maps, so a file is first judged by its name and a bounded head; anything else is
 * "not applicable" and leaves no row, tag or error. Only the map itself is ever opened: no WAD,
 * shader script or texture it names. Parsing, geometry and the thumbnail's pixels run through
 * offloadQuakeMap; the pixels are encoded here (§2.10).
 */
import { EngineParseError } from '@/engine/errors'
import { QUAKE_LIMITS, sniffMap } from '@/engine/quake'
import { literalRef } from '@/engine/quake/funcgodot'
import { SURFACE } from '@/engine/quake/geometryTypes'
import { TEXTURE_OVERFLOW_NAME } from '@/engine/quake/limits'
import { textureSurface } from '@/engine/quake/surface'
import { offloadQuakeMap, QuakeMemoryError, type QuakeMapOutcome, type QuakeOffloadOptions } from '@/jobs/offload'
import { WorkerTimeoutError } from '@/jobs/workerPool'
import { isCodeFile } from '@/lib/codeFiles'
import { registerReferenceKind } from '@/model/references'
import type { FileAccess } from '@/storage/fileAccess'

import './3dKinds'
import { extOf, notApplicable, readHeadToJudge, withoutPaths } from './quakeRead'
import { encodeQuakeThumbnail } from './quakeThumbnail'
import type { AnalysisResult, Analyzer, FileDoc, ReferenceOut } from './types'

const SUFFIX = '.map'
/** 2: the thumbnail. 3: a path behind an unseen character is hidden too. 4: `wad` and `texture` references to the files found beside the map. */
const VERSION = 4

registerReferenceKind('wad', { uses: 'WAD files', usedBy: 'Used by maps' })

// ------------------------------------------------------------------ references
// Only the file index is asked (never a byte of a WAD or texture), by the places the map preview looks in
// (src/preview/quakeWads.ts, quake.ts). Only files that exist are reported: a WAD or texture that is not
// in this folder source is usually in the game's own folder, so a guessed path would be a false "missing".

const WAD_FOLDERS = ['', 'wads/', 'textures/']
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'bmp']
/** Folders above the map's own that are searched. */
const PARENTS = 4
const MAX_WADS = 64
const MAX_TEXTURES = 256
/** Most names read from the stored texture list before the unusable ones are dropped. */
const MAX_LISTED_TEXTURES = 2048
const NAME_CHARS = 255
/** References per resolveSiblings call. */
const LOOKUP_REFS = 2000

/** A stored WAD name worth looking up: a plain file name ending in `.wad`. */
function wadName(name: unknown): string | null {
  if (typeof name !== 'string' || name.length > NAME_CHARS) return null
  return !/[/\\:]|\p{Cc}/u.test(name) && /\.wad$/i.test(name) ? name : null
}

/** A stored texture name that may be a loose image: not climbing or absolute, not a tool or sky surface. */
function textureName(name: unknown): string | null {
  if (typeof name !== 'string' || name === '' || name.length > 1024) return null
  if (/\p{Cc}|\\/u.test(name) || name.startsWith('/') || /^[a-z]:/i.test(name)) return null
  if (name.split('/').some((s) => s === '' || s === '.' || s === '..')) return null
  const lower = name.toLowerCase()
  if (lower === '__tb_empty' || lower === TEXTURE_OVERFLOW_NAME) return null
  const surface = textureSurface(name)
  return surface === SURFACE.tool || surface === SURFACE.sky ? null : name
}

/**
 * The root-relative path of the first file found for each name. `groups` are tried in order (one query
 * batch each); inside a group the earlier folder wins, and inside a folder the earlier suffix.
 */
async function findFiles(access: FileAccess, mapId: FileDoc['id'], names: string[], groups: string[][], suffixes: string[], signal?: AbortSignal): Promise<Map<string, string>> {
  const found = new Map<string, string>()
  let pending = names
  for (const folders of groups) {
    if (pending.length === 0) break
    const per = folders.length * suffixes.length
    const step = Math.max(1, Math.floor(LOOKUP_REFS / per))
    for (let at = 0; at < pending.length; at += step) {
      signal?.throwIfAborted()
      const part = pending.slice(at, at + step)
      const refs = part.flatMap((name) => folders.flatMap((folder) => suffixes.map((suffix) => `${folder}${literalRef(name)}${suffix}`)))
      const docs = await access.resolveSiblings(mapId, refs)
      part.forEach((name, i) => {
        const hit = docs.slice(i * per, (i + 1) * per).find((doc) => doc !== null)
        if (hit) found.set(name, hit.relPath)
      })
    }
    pending = pending.filter((name) => !found.has(name))
  }
  return found
}

/**
 * `wad` and `texture` references for the files the stored result names. Undefined when the index could not
 * be asked: the references the file had stay, and the map's own result is not lost over it.
 */
async function referencesOf(file: FileDoc, access: FileAccess, stored: Record<string, unknown>, signal?: AbortSignal): Promise<ReferenceOut[] | undefined> {
  try {
    const depth = file.relPath.split('/').length - 1
    const ups = Array.from({ length: Math.min(depth, PARENTS) + 1 }, (_, k) => '../'.repeat(k))
    const listedWads = Array.isArray(stored.wads) ? (stored.wads as unknown[]) : []
    const wads = [...new Set(listedWads.slice(0, MAX_WADS).flatMap((name) => wadName(name) ?? []))]
    const listedTextures = Array.isArray(stored.textures) ? (stored.textures as unknown[]) : []
    const textures = [...new Set(listedTextures.slice(0, MAX_LISTED_TEXTURES).flatMap((t) => textureName((t as { name?: unknown } | null)?.name) ?? []))].slice(0, MAX_TEXTURES)

    const wadFiles = await findFiles(access, file.id, wads, ups.map((up) => WAD_FOLDERS.map((folder) => `${up}${folder}`)), [''], signal)
    const textureFiles = await findFiles(access, file.id, textures, ups.map((up) => [`${up}textures/`]), IMAGE_EXTENSIONS.map((ext) => `.${ext}`), signal)
    const references: ReferenceOut[] = []
    const seen = new Set<string>()
    for (const [kind, files, names] of [['wad', wadFiles, wads], ['texture', textureFiles, textures]] as const) {
      for (const name of names) {
        const targetPath = files.get(name)
        if (targetPath === undefined || seen.has(`${kind}\0${targetPath}`)) continue
        seen.add(`${kind}\0${targetPath}`)
        references.push({ kind, targetPath })
      }
    }
    return references
  } catch {
    signal?.throwIfAborted()
    return undefined
  }
}

/** The stored result, with the encoded picture. A picture that cannot be encoded only costs itself. */
async function withThumbnail({ tags, metadata, image }: QuakeMapOutcome): Promise<AnalysisResult> {
  const stored: Record<string, unknown> = { ...metadata }
  const failed = (): AnalysisResult => ({ tags, metadata: { ...stored, thumbnail: 'error' }, thumbnailFailed: true })
  if (stored.thumbnail === 'error') return failed()
  if (stored.thumbnail !== 'drawn') return { tags, metadata: stored }
  try {
    return { tags, metadata: stored, thumbnail: await encodeQuakeThumbnail(image) }
  } catch {
    return failed()
  }
}

/** `options` are the worker limits; only tests change them. */
export const createQuakeMapAnalyzer = (options: QuakeOffloadOptions = {}): Analyzer => ({
  id: 'quake-map',
  version: VERSION,
  accepts: (file) => extOf(file) === 'map',

  async analyze({ file, access, signal, previousError }): Promise<AnalysisResult> {
    signal?.throwIfAborted()
    // The map of a code file (a source map) can hold its source: it is never opened.
    const stem = file.name.toLowerCase().endsWith(SUFFIX) ? file.name.slice(0, -SUFFIX.length) : file.name
    if (isCodeFile(stem)) return notApplicable()
    const size = file.size ?? 0
    if (size <= 0) return notApplicable()
    const head = await readHeadToJudge(access, file.id, Math.min(size, QUAKE_LIMITS.sniffBytes))
    signal?.throwIfAborted()
    const kind = sniffMap(head)
    if (kind === 'not-map') return notApplicable()
    // Size limits and errors only from here: the file is a map.
    if (kind === 'doom3-map') throw new EngineParseError('quake', 'unsupported map dialect')
    if (size > QUAKE_LIMITS.mapBytes) return { tags: ['quake', 'quake-map'], metadata: { kind: 'quake-map', tooLarge: true } }

    const bytes = await withoutPaths(() => access.readBytes(file.id, QUAKE_LIMITS.mapBytes))
    signal?.throwIfAborted()
    // A note names the kind of stop, these bytes and this analyzer version, so no other stop counts.
    const note = (what: string): string => `quake: the map worker ${what} (${file.checksum}, version ${VERSION})`
    const notes = { time: note('was stopped at its time limit'), memory: note('ran out of memory') }
    const stoppedBefore = (['time', 'memory'] as const).find((kind) => previousError === notes[kind])
    try {
      const outcome = await offloadQuakeMap(bytes, signal, { ...options, stoppedBefore })
      signal?.throwIfAborted()
      const result = await withThumbnail(outcome)
      signal?.throwIfAborted()
      const references = await referencesOf(file, access, outcome.metadata as unknown as Record<string, unknown>, signal)
      signal?.throwIfAborted()
      return references === undefined ? result : { ...result, references }
    } catch (e) {
      // Stored on the row as the error: if a later run is stopped the same way, it is tooComplex.
      if (e instanceof WorkerTimeoutError) throw new Error(notes.time)
      if (e instanceof QuakeMemoryError) throw new Error(notes.memory)
      throw e
    }
  },
})

export const quakeMapAnalyzer: Analyzer = createQuakeMapAnalyzer()
