/**
 * The textures of WAD2 and WAD3 files, read by ranges and decoded (docs/engines/quake.md §1.2, §2.5,
 * §2.6, §6): those a map uses, or all of one WAD for its texture sheet. Browser-safe, run in the
 * viewer's worker. Header, then directory, then only the lumps needed: first each 40-byte miptex
 * header, and from the checked header the exact pixel bytes. Nothing is ever sized by a directory
 * entry's size. Every byte and name is untrusted. A WAD that is bad, or that changes while it is
 * read, costs its own textures and nothing else: these functions do not reject.
 *
 * All reads of a WAD are done before any of its textures is decoded, so none is kept from a file
 * that turns out to have changed.
 */
import { bleedCutout } from './bleed'
import { SURFACE } from './geometryTypes'
import { TEXTURE_OVERFLOW_NAME } from './limits'
import { parseWad3Palette, type QuakePalette } from './palette'
import { decodeMiptex, MIPTEX_HEADER_BYTES, planMiptex, TextureBudget, textureName, type ByteRange, type DecodedTexture, type MiptexPlan } from './pixels'
import { storedName } from './storedText'
import { textureSurface } from './surface'
import type { WadEntry, WadHeader, WadKind } from './types'
import { parseWadDirectory, parseWadHeader } from './wad'
import { fetchPalette, loweredLimit, rangedFile, WAD_READ_LIMITS, WadReadBudget, WadReadError, type FetchContext, type RangedFile, type WadLimits } from './wadFetch'

/** Longest name a WAD can hold, in characters: its field is 16 bytes. */
const NAME_CHARS = 16
const HEADER_BYTES = 12
/** Names of duplicates that are listed. */
const LISTED_DUPLICATES = 20

export interface WadRef {
  /** For display. */
  name: string
  url: string
}

export interface WadRequest {
  /** In list order: the first that holds a name wins. */
  wads: WadRef[]
  /** The user's palette file, for WAD2 textures. */
  paletteUrl?: string
  /** Texture names, as stored, that no WAD is to give: something else comes first for them. */
  skip?: string[]
}

export interface WadReadOptions {
  fetchImpl?: typeof fetch
  /** The preview going away. The time limit is added to it. */
  signal?: AbortSignal
  totalMs?: number
  /** The decoded bytes of the preview. */
  budget?: TextureBudget
  /** Each can only lower its cap. */
  limits?: WadLimits
}

export type WadPixels = Omit<Extract<DecodedTexture, { ok: true }>, 'ok'>

/**
 * 'read': everything needed of it was read. 'not-needed': never opened, nothing was left to find.
 * 'failed' and 'changed': given up, none of its textures is used. 'limit' and 'time': a cap or the
 * time stopped it, so some of its textures may be missing.
 */
export type WadState = 'read' | 'not-needed' | 'failed' | 'changed' | 'limit' | 'time'

export interface WadOutcome {
  name: string
  state: WadState
  /** Directory names held more than once, ignoring ASCII case: the first is used. */
  duplicates: number
  duplicateNames: string[]
  /** Textures this WAD holds under a wanted name that could not be decoded. */
  unusable: number
}

/**
 * 'none': a WAD2 texture needed a palette file and there is none. 'unusable': there is one, and it
 * could not be fetched or is not exactly 768 bytes. In both, placeholder colours are used.
 */
export type PaletteUse = 'not-needed' | 'used' | 'none' | 'unusable'

export interface MapWadTextures {
  /** `names` are the map's spellings that this picture serves; `wad` is its place in the list. */
  textures: (WadPixels & { names: string[]; wad: number })[]
  /** One per WAD given, in list order. */
  wads: WadOutcome[]
  palette: PaletteUse
  decodedBytes: number
  /** Names that a WAD holds and that did not fit the decoded budget. */
  overBudget: string[]
}

export interface WadSheetEntry {
  /** The name a map would use: the directory's, else the header's. May be empty. Untrusted. */
  name: string
  width: number | null
  height: number | null
  /** An earlier texture of this WAD has the same name, ignoring ASCII case. */
  duplicate: boolean
  pixels: WadPixels | null
  problem: 'bad' | 'over-budget' | 'not-read' | null
}

export interface WadSheet {
  flavour: WadKind | null
  state: Exclude<WadState, 'not-needed'>
  /** The textures, in directory order. */
  entries: WadSheetEntry[]
  /** Textures past the cap on miptex headers of one WAD. */
  omitted: number
  /** Lumps that are not textures that can be read. */
  otherLumps: number
  palette: PaletteUse
  decodedBytes: number
}

/** ASCII letters in lower case. Other letters are left as they are. */
export const foldName = (name: string): string => name.replace(/[A-Z]+/g, (run) => run.toLowerCase())

/** The names of a map that are worth looking for in WADs: those drawn with a picture. */
export function wadWantedNames(textureNames: readonly string[]): string[] {
  return textureNames.filter((name) => {
    if (name === '' || name.length > NAME_CHARS || name === TEXTURE_OVERFLOW_NAME || foldName(name) === '__tb_empty') return false
    const surface = textureSurface(name)
    return surface !== SURFACE.tool && surface !== SURFACE.sky
  })
}

interface Session {
  context: FetchContext
  budget: TextureBudget
  headersPerWad: number
  palette: { use: PaletteUse; value: QuakePalette | null; asked: boolean }
  paletteUrl: string | undefined
}

function sessionOf(paletteUrl: string | undefined, options: WadReadOptions): Session {
  const limits = options.limits ?? {}
  // A whole number: AbortSignal.timeout takes no fraction.
  const time = AbortSignal.timeout(Math.floor(loweredLimit(options.totalMs, WAD_READ_LIMITS.totalMs)))
  return {
    context: {
      // Called as a plain function: a browser's fetch refuses another `this`.
      fetchImpl: options.fetchImpl ?? ((input, init) => fetch(input, init)),
      signal: options.signal ? AbortSignal.any([options.signal, time]) : time,
      budget: new WadReadBudget(limits),
      limits,
    },
    budget: options.budget ?? new TextureBudget(),
    headersPerWad: loweredLimit(limits.headersPerWad, WAD_READ_LIMITS.headersPerWad),
    palette: { use: 'not-needed', value: null, asked: false },
    paletteUrl,
  }
}

/** Asked for once, when the first WAD2 texture turns up. */
async function needPalette(session: Session): Promise<void> {
  const { palette, paletteUrl } = session
  if (palette.asked) return
  palette.asked = true
  palette.value = paletteUrl ? await fetchPalette(paletteUrl, session.context) : null
  palette.use = palette.value ? 'used' : paletteUrl ? 'unusable' : 'none'
}

type Stopped = 'limit' | 'time'
type Opened = { header: WadHeader; entries: WadEntry[] } | { stopped: Stopped }

async function openWad(file: RangedFile): Promise<Opened> {
  const head = await file.read([{ offset: 0, length: HEADER_BYTES }])
  if (!head.data[0]) return { stopped: head.stopped ?? 'limit' }
  const header = parseWadHeader(head.data[0], file.size())
  let directory: Uint8Array = new Uint8Array(0)
  if (header.directoryBytes > 0) {
    const read = await file.read([{ offset: header.directoryOffset, length: header.directoryBytes }])
    if (!read.data[0]) return { stopped: read.stopped ?? 'limit' }
    directory = read.data[0]
  }
  return { header, entries: parseWadDirectory(directory, header, file.size()) }
}

interface Lump {
  entry: WadEntry
  plan: MiptexPlan | null
  indices: Uint8Array | null
  paletteBytes: Uint8Array | null
  problem: WadSheetEntry['problem']
}

/**
 * The bytes of the given miptex entries, a batch at a time: each header, then exactly what its checked
 * header asks for. Nothing is decoded here, so that a WAD that changes part way through can still be
 * given up whole.
 */
async function readLumps(session: Session, file: RangedFile, kind: WadKind, entries: readonly WadEntry[]): Promise<{ lumps: Lump[]; stopped: Stopped | null }> {
  const lumps = entries.map((entry): Lump => ({ entry, plan: null, indices: null, paletteBytes: null, problem: entry.diskSize < MIPTEX_HEADER_BYTES ? 'bad' : null }))
  const size = Math.max(1, Math.floor(loweredLimit(session.context.limits.batch, WAD_READ_LIMITS.batch)))
  /** Room spoken for, so that no pixels are asked for that could not be kept. */
  const room = { reserved: 0 }
  let stopped: Stopped | null = null
  for (let at = 0; at < lumps.length; at += size) {
    const headed = lumps.slice(at, at + size).filter((lump) => lump.problem === null)
    if (headed.length === 0) continue
    // Also after a cap has stopped an earlier batch: the reader answers null, and the lumps say so.
    const headers = await file.read(headed.map((lump) => ({ offset: lump.entry.offset, length: MIPTEX_HEADER_BYTES })))
    stopped ??= headers.stopped
    const planned: Lump[] = []
    headed.forEach((lump, i) => {
      const header = headers.data[i]
      if (!header) {
        lump.problem = 'not-read'
        return
      }
      try {
        lump.plan = planMiptex(header, lump.entry, file.size(), kind)
        planned.push(lump)
      } catch {
        lump.problem = 'bad'
      }
    })
    stopped = (await readPixels(session, file, kind, planned, room)) ?? stopped
  }
  return { lumps, stopped }
}

const costOf = (lump: Lump): number => lump.plan!.width * lump.plan!.height * 4

/**
 * The pixels of planned lumps that fit the decoded budget. A lump that then turns out to be missing or
 * to have a broken palette gives its room back, and the ones that were held back are tried once more.
 */
async function readPixels(session: Session, file: RangedFile, kind: WadKind, planned: readonly Lump[], room: { reserved: number }): Promise<Stopped | null> {
  let waiting = planned
  let stopped: Stopped | null = null
  while (waiting.length > 0) {
    const ranges: ByteRange[] = []
    const owners: { lump: Lump; part: 'indices' | 'paletteBytes' }[] = []
    const taken: Lump[] = []
    const held: Lump[] = []
    for (const lump of waiting) {
      if (costOf(lump) > session.budget.limit - session.budget.used - room.reserved) {
        lump.problem = 'over-budget'
        held.push(lump)
        continue
      }
      room.reserved += costOf(lump)
      taken.push(lump)
      ranges.push(lump.plan!.mip0)
      owners.push({ lump, part: 'indices' })
      if (lump.plan!.wad3Palette) {
        ranges.push(lump.plan!.wad3Palette)
        owners.push({ lump, part: 'paletteBytes' })
      }
    }
    if (taken.length === 0) break
    if (kind === 'WAD2') await needPalette(session)
    const pixels = await file.read(ranges)
    stopped ??= pixels.stopped
    owners.forEach(({ lump, part }, i) => {
      const bytes = pixels.data[i]
      if (bytes) lump[part] = bytes
      else lump.problem = 'not-read'
    })
    let freed = false
    for (const lump of taken) {
      if (lump.problem === null && lump.paletteBytes) {
        try {
          parseWad3Palette(lump.paletteBytes)
        } catch {
          lump.problem = 'bad'
        }
      }
      if (lump.problem !== null) {
        room.reserved -= costOf(lump)
        freed = true
      }
    }
    if (!freed) break
    for (const lump of held) lump.problem = null
    waiting = held
  }
  return stopped
}

/** Decodes one lump that was read; `name` decides cut-out and the placeholder tint. */
function decode(session: Session, lump: Lump, name: string): WadPixels | NonNullable<Lump['problem']> {
  const { plan, indices, problem } = lump
  if (problem) return problem
  if (!plan || !indices) return 'not-read'
  try {
    if (plan.wad3Palette && !lump.paletteBytes) return 'not-read'
    const palette = lump.paletteBytes ? parseWad3Palette(lump.paletteBytes) : session.palette.value
    const got = decodeMiptex(plan, indices, { name, palette, budget: session.budget })
    if (!got.ok) return 'over-budget'
    const { ok: _ok, ...texture } = got
    // Before any mip level is made of it (bleed.ts).
    if (texture.cutout) bleedCutout(texture.rgba, texture.width, texture.height)
    return texture
  } catch {
    return 'bad'
  }
}

const gaveUp = (session: Session, error: unknown): 'failed' | 'changed' | 'time' => {
  if (error instanceof WadReadError) return error.kind
  // A parse error of ours, or anything unexpected: the WAD is not used.
  return session.context.signal.aborted ? 'time' : 'failed'
}

/** The textures among `names` (see wadWantedNames) that the WADs hold. */
export async function readMapWadTextures(request: WadRequest, names: readonly string[], options: WadReadOptions = {}): Promise<MapWadTextures> {
  const session = sessionOf(request.paletteUrl, options)
  const out: MapWadTextures = { textures: [], wads: [], palette: 'not-needed', decodedBytes: 0, overBudget: [] }
  const skip = new Set(request.skip)
  let open = [...new Set(names)].filter((name) => !skip.has(name) && !skip.has(storedName(name).text))

  for (const [at, ref] of request.wads.entries()) {
    const outcome: WadOutcome = { name: ref.name, state: 'not-needed', duplicates: 0, duplicateNames: [], unusable: 0 }
    out.wads.push(outcome)
    if (open.length === 0) continue
    if (session.context.signal.aborted) {
      outcome.state = 'time'
      continue
    }
    try {
      const file = rangedFile(ref.url, session.context)
      const wad = await openWad(file)
      if ('stopped' in wad) {
        outcome.state = wad.stopped
        continue
      }

      // One entry per name, ignoring ASCII case: the first wins.
      const index = new Map<string, WadEntry>()
      for (const entry of wad.entries) {
        if (entry.kind !== 'miptex' || entry.name === '') continue
        const key = foldName(entry.name)
        if (!index.has(key)) index.set(key, entry)
        else {
          outcome.duplicates++
          if (outcome.duplicateNames.length < LISTED_DUPLICATES) outcome.duplicateNames.push(entry.name)
        }
      }

      // A name this WAD holds is its to give, even when its texture turns out unusable.
      const claimed = new Map<WadEntry, string[]>()
      const rest: string[] = []
      for (const name of open) {
        // Never a long string as a Map key.
        const entry = name.length <= NAME_CHARS ? index.get(foldName(name)) : undefined
        if (!entry) rest.push(name)
        else if (claimed.has(entry)) claimed.get(entry)!.push(name)
        else claimed.set(entry, [name])
      }
      const wanted = [...claimed.keys()]
      const taken = wanted.slice(0, session.headersPerWad)
      const { lumps, stopped } = await readLumps(session, file, wad.header.kind, taken)

      // Every read of this WAD has been checked by now.
      for (const lump of lumps) {
        const spellings = claimed.get(lump.entry)!
        const got = decode(session, lump, lump.entry.name)
        if (typeof got !== 'string') out.textures.push({ ...got, names: spellings, wad: at })
        else if (got === 'over-budget') out.overBudget.push(...spellings)
        else if (got === 'bad') outcome.unusable++
      }
      outcome.state = stopped ?? (taken.length < wanted.length ? 'limit' : 'read')
      open = rest
    } catch (e) {
      // None of its names is claimed: a later WAD may still give them.
      outcome.state = gaveUp(session, e)
    }
  }

  out.palette = session.palette.use
  out.decodedBytes = session.budget.used
  return out
}

/** Every texture of one WAD, up to the caps. */
export async function readWadSheet(request: { wad: WadRef; paletteUrl?: string }, options: WadReadOptions = {}): Promise<WadSheet> {
  const session = sessionOf(request.paletteUrl, options)
  const out: WadSheet = { flavour: null, state: 'read', entries: [], omitted: 0, otherLumps: 0, palette: 'not-needed', decodedBytes: 0 }
  try {
    const file = rangedFile(request.wad.url, session.context)
    const wad = await openWad(file)
    if ('stopped' in wad) return { ...out, state: wad.stopped }
    const textures = wad.entries.filter((entry) => entry.kind === 'miptex')
    const taken = textures.slice(0, session.headersPerWad)
    const { lumps, stopped } = await readLumps(session, file, wad.header.kind, taken)

    const seen = new Set<string>()
    for (const lump of lumps) {
      const name = lump.plan ? textureName(lump.entry, lump.plan) : lump.entry.name
      const got = decode(session, lump, name)
      const key = foldName(name)
      out.entries.push({
        name,
        width: lump.plan?.width ?? null,
        height: lump.plan?.height ?? null,
        duplicate: name !== '' && seen.has(key),
        pixels: typeof got === 'string' ? null : got,
        problem: typeof got === 'string' ? got : null,
      })
      seen.add(key)
    }
    out.flavour = wad.header.kind
    out.state = stopped ?? 'read'
    out.omitted = textures.length - taken.length
    out.otherLumps = wad.entries.length - textures.length
  } catch (e) {
    return { ...out, state: gaveUp(session, e) }
  }
  out.palette = session.palette.use
  out.decodedBytes = session.budget.used
  return out
}

/** The pixel buffers, to move out of a worker. */
export const pixelBuffers = (textures: readonly WadPixels[]): ArrayBuffer[] => [...new Set(textures.map((t) => t.rgba.buffer))]
