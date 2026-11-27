/**
 * Where the WADs and the palette file of a Quake `.map` are (docs/engines/quake.md §2.5 steps 1 and
 * 2, §2.6). Only the file index is asked, through FileAccess: no byte is read and nothing is opened
 * here. The WAD names come from the stored `quake-map` row, which holds file names only; they are
 * untrusted and reach the disk only as references, encoded to be taken literally.
 *
 * Runs inside a page request, so the work is bounded in references and in time, and no failure is
 * thrown: what could not be looked for is reported as unsearched.
 */
import { literalRef } from '@/engine/quake/funcgodot'
import { PALETTE_LMP_BYTES } from '@/engine/quake/palette'
import type { FileAccess, FileDoc } from '@/storage/fileAccess'

import { deadline, within } from './quakeDeadline'
import { underAddons } from './quakePaletteChoice'

export const QUAKE_WAD_LOOKUP = {
  /** Entries of the stored `wad` list that are read. */
  wads: 64,
  /** References asked for per map, the palette's included. */
  refs: 2000,
  /** Folders above the map's own that are searched. */
  parents: 4,
  /** In each of those folders, best first. */
  wadFolders: ['', 'wads/', 'textures/'],
  paletteFiles: ['gfx/palette.lmp', 'palette.lmp'],
  /** Longest WAD file name looked up (the analyzer keeps no longer one). */
  nameChars: 255,
  totalMs: 3000,
} as const

type Id = string | number

export interface QuakeWadFile {
  /** As stored in the row. */
  name: string
  /** Later spellings of the row that reached this same file, as on a folder that ignores case. */
  aliases?: string[]
  /** Its place in the row's list. A gap before it is a WAD that is not in `wads`, or an alias. */
  position: number
  fileRecordId: Id
  /** The size on the file record, or null when it has none. */
  size: number | null
}

/** The first candidate, nearest first, that was passed over only for its size. */
export interface WrongSizePalette {
  relPath: string
  size: number
}

export type QuakePaletteFile =
  | { state: 'found'; fileRecordId: Id }
  /** Every candidate was asked for and none will do. */
  | { state: 'none'; wrongSize?: WrongSizePalette }
  /** The search failed or stopped early: there may be one. */
  | { state: 'unsearched'; wrongSize?: WrongSizePalette }

/**
 * Each different name of the row's first 64 entries is in one of the four lists, in list order; a
 * second spelling of a file already listed is among that entry's aliases.
 */
export interface QuakeTextureFiles {
  /** The WADs that were found, in list order: the first that holds a texture is to win. */
  wads: QuakeWadFile[]
  /** Looked for in every folder, and not there. */
  missing: string[]
  /** Not looked for in every folder: they may exist. */
  unsearched: string[]
  /** Not the file name of a .wad, so never looked for. */
  refused: string[]
  /** A limit or a failure cut the WAD search, or the row lists more entries than are read. */
  stoppedEarly: boolean
  /** A palette file for WAD2 textures. Its size is from the record; its bytes are not checked here. */
  palette: QuakePaletteFile
}

export interface QuakeWadLookupLimits {
  /** Both can only lower the caps. */
  refs?: number
  totalMs?: number
}

export interface QuakeWadLookupOptions {
  /** A palette is already known (the project's chosen one): none is looked for, and it says 'none'. */
  skipPalette?: boolean
}

/** A stored WAD name that may be looked up, or null: a plain file name that ends in `.wad`. */
export function wadRefName(name: unknown): string | null {
  if (typeof name !== 'string' || name.length > QUAKE_WAD_LOOKUP.nameChars) return null
  return !/[/\\:]|\p{Cc}/u.test(name) && /\.wad$/i.test(name) ? name : null
}

const lowered = (value: number | undefined, cap: number): number => (value === undefined ? cap : value >= 0 ? Math.min(value, cap) : 0)

/** The map's folder and the parents inside the source root, nearest first, as reference prefixes. */
function levels(mapRelPath: string): string[] {
  const depth = mapRelPath.split('/').length - 1
  return Array.from({ length: Math.min(depth, QUAKE_WAD_LOOKUP.parents) + 1 }, (_, k) => '../'.repeat(k))
}

interface Search {
  /** How many more references may be asked for. */
  room: number
  /** One batch. Rejects when the time is spent or the lookup fails. */
  ask(refs: string[]): Promise<(FileDoc | null)[]>
}

function searchOf(access: FileAccess, mapId: Id, limits: QuakeWadLookupLimits): Search {
  // A whole number: AbortSignal.timeout takes no fraction, and a remaining time is often one.
  const totalMs = Math.floor(lowered(limits.totalMs, QUAKE_WAD_LOOKUP.totalMs))
  // The timer ends a wait on something that never answers; the check ends a chain that never waits.
  const signal = AbortSignal.timeout(totalMs)
  const check = deadline(totalMs)
  const search: Search = {
    room: lowered(limits.refs, QUAKE_WAD_LOOKUP.refs),
    async ask(refs) {
      await check()
      signal.throwIfAborted()
      search.room -= refs.length
      return within(access.resolveSiblings(mapId, refs), signal)
    },
  }
  return search
}

/** Only the name is logged: messages can hold paths. */
const warn = (what: string, e: unknown) => console.warn(`[preview] the search for ${what} stopped:`, e instanceof Error ? e.name : 'unknown')

async function findPalette(search: Search, mapRelPath: string): Promise<QuakePaletteFile> {
  const all = levels(mapRelPath).flatMap((up) => QUAKE_WAD_LOOKUP.paletteFiles.map((file) => `${up}${file}`))
  const refs = all.slice(0, Math.floor(search.room))
  try {
    if (refs.length === 0) return { state: 'unsearched' }
    const docs = await search.ask(refs)
    const candidates = docs.filter((doc): doc is FileDoc => doc !== null && !underAddons(doc.relPath))
    const found = candidates.find((doc) => doc.size === PALETTE_LMP_BYTES)
    if (found) return { state: 'found', fileRecordId: found.id }
    // Every one left has another size.
    const wrong = candidates[0]
    return { state: refs.length < all.length ? 'unsearched' : 'none', ...(wrong ? { wrongSize: { relPath: wrong.relPath, size: wrong.size } } : {}) }
  } catch (e) {
    warn('a palette', e)
    return { state: 'unsearched' }
  }
}

interface WadSearch {
  found: Map<string, FileDoc>
  /** Names that were not asked for in every folder and were not found. */
  open: Set<string>
}

/**
 * One level at a time, the three folders of a level in one batch, so that a name that is found has
 * been looked for in every better place, and is not asked for again.
 */
async function findWads(search: Search, mapRelPath: string, names: string[]): Promise<WadSearch> {
  const { wadFolders } = QUAKE_WAD_LOOKUP
  const found = new Map<string, FileDoc>()
  let unresolved = names
  try {
    for (const up of levels(mapRelPath)) {
      if (unresolved.length === 0) break
      const asked = unresolved.slice(0, Math.floor(search.room / wadFolders.length))
      if (asked.length > 0) {
        const docs = await search.ask(asked.flatMap((name) => wadFolders.map((folder) => `${up}${folder}${literalRef(name)}`)))
        docs.forEach((doc, i) => {
          const name = asked[Math.floor(i / wadFolders.length)]!
          if (doc && !found.has(name)) found.set(name, doc)
        })
      }
      // A name left out of this level must not be looked for higher up, where a worse file could win.
      if (asked.length < unresolved.length) return { found, open: new Set(unresolved.filter((name) => !found.has(name))) }
      unresolved = unresolved.filter((name) => !found.has(name))
    }
  } catch (e) {
    warn('WADs', e)
    return { found, open: new Set(unresolved.filter((name) => !found.has(name))) }
  }
  return { found, open: new Set() }
}

const record = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

/**
 * `map` is the map's file record (id and root-relative path as indexed); `rowData` the data of its
 * `quake-map` row, read as untrusted JSON. Never rejects.
 */
export async function findQuakeTextureFiles(access: FileAccess, map: { id: Id; relPath: string }, rowData: unknown, limits: QuakeWadLookupLimits = {}, options: QuakeWadLookupOptions = {}): Promise<QuakeTextureFiles> {
  const data = record(rowData)
  const stored: unknown[] = data?.kind === 'quake-map' && Array.isArray(data.wads) ? data.wads : []
  const listed = [...new Set(stored.slice(0, QUAKE_WAD_LOOKUP.wads).filter((s): s is string => typeof s === 'string'))]
  const usable = listed.filter((name) => wadRefName(name) !== null)

  const search = searchOf(access, map.id, limits)
  // First: it is at most ten references, and a long WAD list must not starve it.
  const palette: QuakePaletteFile = options.skipPalette ? { state: 'none' } : await findPalette(search, map.relPath)
  const { found, open } = await findWads(search, map.relPath, usable)

  const out: QuakeTextureFiles = { wads: [], missing: [], unsearched: [], refused: [], stoppedEarly: stored.length > QUAKE_WAD_LOOKUP.wads || open.size > 0, palette }
  const files = new Map<Id, QuakeWadFile>()
  for (const name of listed) {
    const doc = found.get(name)
    if (doc) {
      // Two spellings of one file on a folder that ignores case: the first stands for both.
      const known = files.get(doc.id)
      if (known) (known.aliases ??= []).push(name)
      else {
        const entry: QuakeWadFile = { name, position: stored.indexOf(name), fileRecordId: doc.id, size: doc.size ?? null }
        files.set(doc.id, entry)
        out.wads.push(entry)
      }
    } else if (wadRefName(name) === null) out.refused.push(name)
    else if (open.has(name)) out.unsearched.push(name)
    else out.missing.push(name)
  }
  return out
}

/** The palette file for a `.wad`: from its own folder, with the same names and parents. Never rejects. */
export function findQuakePalette(access: FileAccess, file: { id: Id; relPath: string }, limits: QuakeWadLookupLimits = {}): Promise<QuakePaletteFile> {
  return findPalette(searchOf(access, file.id, limits), file.relPath)
}
