/**
 * The links a file page shows between a FuncGodot map and the Godot scenes built from it
 * (docs/engines/quake.md §2.9): "Built into scene" on a map's page, "Built from map" on a scene's.
 * An answer that is incomplete or cannot be had is said to be so; "no link" is only ever said when
 * every scene could answer. A map that is not a FuncGodot map and a scene with no map node get
 * nothing at all.
 *
 * The page never waits for a lookup: a map's page shows what the preview's own search found, and
 * otherwise the browser asks GET /files/:id/quake-links once it has the page. A lookup's time is
 * limited, by a timer and by a clock looked at between queries (a chain of database queries can
 * settle without any timer firing), what was found before the limit is kept, and nothing here fails
 * the page. There is no hint that a scene may be out of date: what is stored does not count the
 * nodes FuncGodot generated, so nothing would justify one.
 */
import type { Payload } from 'payload'

import { findFuncGodotScenes, type FuncGodotJoin, type FuncGodotScene } from '@/analysis/quakeFuncGodot'
import { findFuncGodotMaps, mayNameMap, type FuncGodotLinkedMap, type FuncGodotMaps, type UnlinkedReason } from '@/analysis/quakeFuncGodotReverse'
import { isCodeFile } from '@/lib/codeFiles'
import { createFileAccess, localAdapter } from '@/storage'
import type { FileAccess } from '@/storage/fileAccess'

import { deadline, within } from './quake'

export const QUAKE_LINKS = {
  /** Time for the whole lookup. */
  totalMs: 3000,
  /** Links listed; the rest are counted. */
  listed: 50,
} as const

export interface QuakeLinksView {
  /** "Built …" only above a link; otherwise what the section is about. */
  heading: 'Built into scene' | 'Built from map' | 'Godot scenes' | 'Godot maps'
  links: { id: string; relPath: string }[]
  /** Links beyond the ones listed. */
  more: number
  /** What the reader should know about the answer: unknown, incomplete, or why there is no link. */
  notes: string[]
}

interface Linked {
  fileRecordId: string | number
  relPath: string
}

function viewOf(map: boolean, found: Linked[], notes: string[]): QuakeLinksView {
  const sorted = [...found].sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
  const built = map ? 'Built into scene' : 'Built from map'
  return {
    heading: sorted.length ? built : map ? 'Godot scenes' : 'Godot maps',
    links: sorted.slice(0, QUAKE_LINKS.listed).map((each) => ({ id: String(each.fileRecordId), relPath: each.relPath })),
    more: Math.max(0, sorted.length - QUAKE_LINKS.listed),
    notes,
  }
}

/** A map's page. */
export function mapLinksView(join: FuncGodotJoin): QuakeLinksView | null {
  if (join.kind === 'not-func-godot') return null
  if (join.kind === 'import-unreadable') {
    return viewOf(true, [], ['Unknown: the last scan could not read this map’s .map.import file, so which scenes are built from it cannot be told.'])
  }
  if (!join.inProject) {
    return viewOf(true, [], [join.incomplete ? 'Unknown: the project.godot above this map could not be read.' : 'No project.godot is above this map, so no scene can be linked to it.'])
  }
  const notes: string[] = []
  if (join.incomplete) {
    const why = join.unknownScenes
      ? `${join.unknownScenes} ${join.unknownScenes === 1 ? 'scene' : 'scenes'} of this Godot project could not be checked (not analyzed yet, out of date or unreadable).`
      : 'What a map node of some scene names could not be kept or compared.'
    notes.push(join.scenes.length ? `There may be more: ${why}` : `Unknown whether a scene is built from this map: ${why}`)
  } else if (join.scenes.length === 0) {
    notes.push('No text scene (.tscn) of this Godot project names this map. Binary scenes are not read.')
  }
  return viewOf(true, join.scenes, notes)
}

/** For one, and for several: how many is said. */
const UNLINKED: Record<UnlinkedReason, (count: number) => string> = {
  untrusted: (n) =>
    n === 1
      ? 'Unknown: a map setting of a node could not be kept, so which map that node builds cannot be told.'
      : `Unknown: ${n} map settings of nodes could not be kept, so which maps they name cannot be told.`,
  'not-found': (n) =>
    n === 1 ? 'A map node names a map by a path that no file of this Godot project has.' : `Map nodes name ${n} paths that no file of this Godot project has.`,
  'uid-not-found': (n) =>
    n === 1
      ? 'A map node names a map by an id that no map of this Godot project has in its .map.import file.'
      : `Map nodes name ${n} ids that no map of this Godot project has in its .map.import file.`,
  'not-func-godot': (n) =>
    n === 1
      ? 'A map node names a map that has no FuncGodot import file (.map.import), so it is not linked.'
      : `Map nodes name ${n} maps that have no FuncGodot import file (.map.import), so they are not linked.`,
  unreadable: (n) =>
    n === 1
      ? 'Unknown: a map that a node names, or a .map.import file that could be it, could not be read.'
      : `Unknown: ${n} maps that nodes name, or .map.import files that could be them, could not be read.`,
  'not-checked': (n) =>
    n === 1
      ? 'Unknown: a map that a node names could not be told apart, because not every map could be checked or a .map.import has no id.'
      : `Unknown: ${n} maps that nodes name could not be told apart, because not every map could be checked or a .map.import has no id.`,
}

/** A scene's page. */
export function sceneLinksView(result: FuncGodotMaps): QuakeLinksView | null {
  if (result.kind === 'no-map-node') return null
  if (result.kind === 'unknown') {
    return viewOf(false, [], [
      result.reason === 'scene-not-analyzed'
        ? 'Unknown: this scene has no current analysis, so whether it is built from a map cannot be told yet.'
        : 'Unknown: a project.godot above this scene could not be read.',
    ])
  }
  if (!result.inProject) return viewOf(false, [], ['A node of this scene names a map, but no project.godot is above the scene, so the map cannot be found.'])
  const notes = result.unresolved.map((each) => UNLINKED[each.reason](each.count))
  if (result.incomplete && result.maps.length) notes.push('There may be more maps than the ones listed.')
  return viewOf(false, result.maps, notes)
}

export interface QuakeLinksLimits {
  totalMs?: number
  /** These two are only changed by tests. */
  pageSize?: number
  clock?: (limitMs: number) => () => Promise<void>
}

export interface LinkedFile {
  id: string | number
  name: string
  ext?: string | null
  class: string
  status: string
}

const extOf = (file: LinkedFile): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

/** The lookup did not finish. `found` is what it had; `known`, that there is something to link. */
function stopped(map: boolean, known: boolean, found: Linked[], late: boolean): QuakeLinksView {
  const why = late ? 'it took too long' : 'it could not be completed'
  if (!known) return viewOf(map, [], [map ? `Could not check whether Godot scenes are built from this map: ${why}.` : `Could not check which map this scene is built from: ${why}.`])
  const what = map ? 'scenes' : 'maps'
  return viewOf(map, found, [
    found.length ? `The search stopped early because ${why}, so there may be more ${what}.` : `Unknown: the search stopped because ${why}, so which ${what} belong here cannot be told.`,
  ])
}

/**
 * The links of a file's page, or null when there is nothing to show. Never rejects. `access` is the
 * caller's, for this one request.
 */
export async function quakeLinks(payload: Payload, file: LinkedFile, access: FileAccess, limits: QuakeLinksLimits = {}): Promise<QuakeLinksView | null> {
  const ext = extOf(file)
  if ((ext !== 'map' && ext !== 'tscn') || file.class === 'code' || file.status !== 'present') return null
  const map = ext === 'map'
  const totalMs = limits.totalMs ?? QUAKE_LINKS.totalMs
  let known = false
  const found: Linked[] = []
  const signal = AbortSignal.timeout(totalMs)
  const checkpoint = (limits.clock ?? deadline)(totalMs)
  const options = { signal, checkpoint, ...(limits.pageSize === undefined ? {} : { pageSize: limits.pageSize }) }
  try {
    const work = map
      ? findFuncGodotScenes({ payload, access }, file.id, {
          ...options,
          onFuncGodot: () => void (known = true),
          onScene: (scene: FuncGodotScene) => void found.push(scene),
        }).then(mapLinksView)
      : findFuncGodotMaps({ payload, access }, file.id, {
          ...options,
          onMapNode: () => void (known = true),
          onMap: (linked: FuncGodotLinkedMap) => void found.push(linked),
        }).then(sceneLinksView)
    return await within(work, signal)
  } catch (e) {
    const name = e instanceof Error ? e.name : 'unknown'
    // Only the name is logged: messages can hold paths.
    console.warn('[files] the Godot links could not be found:', name)
    return stopped(map, known, [...found], signal.aborted || name === 'LookupTimeoutError')
  }
}

/** With file access of its own for this one request (see src/preview/filePage.ts). */
export async function getFilePageQuakeLinks(payload: Payload, file: LinkedFile): Promise<QuakeLinksView | null> {
  const access = createFileAccess({ payload, adapter: localAdapter })
  try {
    return await quakeLinks(payload, file, access)
  } finally {
    // Not awaited: closing waits for every folder still being opened, and one on a dead share never is.
    void access.close().catch(() => undefined)
  }
}

// ------------------------------------------------------------------ what the page shows

/** The links ready to show; or that the browser is to ask for them; or nothing at all. */
export type FilePageQuakeLinks = { view: QuakeLinksView } | { finding: 'scenes' | 'maps' } | null

/**
 * Whether a lookup could find anything to say, told by one query: a map needs a `.map.import` beside
 * it, a scene a node that names a map, unless its stored result cannot say. "Yes" may turn out to be
 * nothing; "no" never hides an answer.
 */
async function canHaveLinks(payload: Payload, file: LinkedFile & PageFile, map: boolean): Promise<boolean> {
  if (!map) return mayNameMap(payload, file)
  if (isCodeFile(file.name.replace(/\.map$/i, ''))) return false
  const wanted = `${file.relPath}.import`.normalize('NFC')
  // `like` ignores the case of ASCII letters only, so the others are left out of what is asked for.
  // It finds too much, never too little; the names are compared here.
  const found = await payload.find({
    collection: 'files',
    where: { and: [{ sourceId: { equals: file.sourceId } }, { relPath: { like: wanted.replace(/[^\x21-\x7e]+/g, ' ') } }, { status: { in: ['present', 'error', 'offline'] } }] },
    limit: IMPORT_MATCHES,
    depth: 0,
  })
  // Whether upper and lower case are one name depends on the folder: the lookup decides that.
  const folded = wanted.toLowerCase()
  return found.hasNextPage || found.docs.some((doc) => String(doc.relPath).normalize('NFC').toLowerCase() === folded)
}

const IMPORT_MATCHES = 50

interface PageFile {
  relPath: string
  sourceId: string
  checksum?: string | null
}

/**
 * What a file's page does about links. `join` is what the preview's search found for this request,
 * or null. Never rejects.
 */
export async function filePageQuakeLinks(payload: Payload, file: LinkedFile, join: FuncGodotJoin | null): Promise<FilePageQuakeLinks> {
  const ext = extOf(file)
  if ((ext !== 'map' && ext !== 'tscn') || file.class === 'code' || file.status !== 'present') return null
  const map = ext === 'map'
  if (map && join) {
    const view = mapLinksView(join)
    return view && { view }
  }
  const finding = { finding: map ? ('scenes' as const) : ('maps' as const) }
  try {
    return (await canHaveLinks(payload, file as LinkedFile & PageFile, map)) ? finding : null
  } catch (e) {
    // The lookup will say what is wrong.
    console.warn('[files] could not tell whether there are Godot links:', e instanceof Error ? e.name : 'unknown')
    return finding
  }
}

// ------------------------------------------------------------------ the route

const answer = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' } })

/** GET /files/:id/quake-links: read-only, `{ view }`. Errors are fixed sentences, never a path. */
export async function handleQuakeLinks(payload: Payload, rawId: string): Promise<Response> {
  if (!/^\d{1,15}$/.test(rawId)) return answer({ error: 'not found' }, 404)
  try {
    const found = await payload.find({ collection: 'files', where: { id: { equals: Number(rawId) } }, limit: 1, depth: 0 })
    const file = found.docs[0]
    if (!file) return answer({ error: 'not found' }, 404)
    return answer({ view: await getFilePageQuakeLinks(payload, file as unknown as LinkedFile) })
  } catch (e) {
    console.error('[files] unexpected error while looking for Godot links:', e instanceof Error ? e.name : 'unknown')
    return answer({ error: 'could not look for linked files' }, 500)
  }
}

/** What a file page's links are worked out from, as one string: tags and notes are not in it. */
export function linksRevision(checksum: string | null | undefined, rows: readonly { analyzer?: string | null; updatedAt?: string | null }[]): string {
  const own = rows.filter((r) => r.analyzer === 'godot' || r.analyzer === 'quake-map').map((r) => `${r.analyzer}:${r.updatedAt}`)
  return [checksum ?? '', ...own.sort()].join('|')
}
