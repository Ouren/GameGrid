/**
 * The links a file page shows between a FuncGodot map and the Godot scenes built from it
 * (docs/engines/quake.md §2.9): "Built into scene" on a map's page, "Built from map" on a scene's.
 * An answer that is incomplete or cannot be had is said to be so; "no link" is only ever said when
 * every scene could answer. A map that is not a FuncGodot map and a scene with no map node get
 * nothing at all.
 *
 * This runs inside a page request: the time is limited, by a timer and by a clock looked at between
 * queries (a chain of database queries can settle without any timer firing), what was found before
 * the limit is kept, and nothing here fails the page. There is no hint that a scene may be out of
 * date: what is stored does not count the nodes FuncGodot generated, so nothing would justify one.
 */
import type { Payload } from 'payload'

import { findFuncGodotScenes, type FuncGodotJoin, type FuncGodotScene } from '@/analysis/quakeFuncGodot'
import { findFuncGodotMaps, type FuncGodotLinkedMap, type FuncGodotMaps, type UnlinkedReason } from '@/analysis/quakeFuncGodotReverse'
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
  heading: 'Built into scene' | 'Built from map' | 'Godot links'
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

function viewOf(heading: QuakeLinksView['heading'], found: Linked[], notes: string[]): QuakeLinksView {
  const sorted = [...found].sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
  return {
    heading,
    links: sorted.slice(0, QUAKE_LINKS.listed).map((each) => ({ id: String(each.fileRecordId), relPath: each.relPath })),
    more: Math.max(0, sorted.length - QUAKE_LINKS.listed),
    notes,
  }
}

/** A map's page. */
export function mapLinksView(join: FuncGodotJoin): QuakeLinksView | null {
  if (join.kind === 'not-func-godot') return null
  const heading = 'Built into scene'
  if (join.kind === 'import-unreadable') {
    return viewOf(heading, [], ['Unknown: the last scan could not read this map’s .map.import file, so which scenes are built from it cannot be told.'])
  }
  if (!join.inProject) {
    return viewOf(heading, [], [join.incomplete ? 'Unknown: the project.godot above this map could not be read.' : 'No project.godot is above this map, so no scene can be linked to it.'])
  }
  const notes: string[] = []
  if (join.incomplete) {
    const why = join.unknownScenes
      ? `${join.unknownScenes} ${join.unknownScenes === 1 ? 'scene' : 'scenes'} of this Godot project cannot answer (not analyzed yet, out of date or unreadable).`
      : 'What a map node of some scene names could not be kept or compared.'
    notes.push(join.scenes.length ? `There may be more: ${why}` : `Unknown whether a scene is built from this map: ${why}`)
  } else if (join.scenes.length === 0) {
    notes.push('No text scene (.tscn) of this Godot project names this map. Binary scenes are not read.')
  }
  return viewOf(heading, join.scenes, notes)
}

const UNLINKED: Record<UnlinkedReason, string> = {
  untrusted: 'Unknown: a map setting of a node could not be kept, so which map that node builds cannot be told.',
  'not-found': 'A map node names a map by a path that no file of this Godot project has.',
  'uid-not-found': 'A map node names a map by an id that no map of this Godot project has in its .map.import file.',
  'not-func-godot': 'A map node names a map that has no FuncGodot import file (.map.import), so it is not linked.',
  unreadable: 'Unknown: a map that a node names, or a .map.import file that could be it, could not be read.',
  'not-checked': 'Unknown: a map that a node names could not be told apart, because not every map could be checked or a .map.import has no id.',
}

/** A scene's page. */
export function sceneLinksView(result: FuncGodotMaps): QuakeLinksView | null {
  if (result.kind === 'no-map-node') return null
  const heading = 'Built from map'
  if (result.kind === 'unknown') {
    return viewOf(heading, [], [
      result.reason === 'scene-not-analyzed'
        ? 'Unknown: this scene has no current analysis, so whether it is built from a map cannot be told yet.'
        : 'Unknown: a project.godot above this scene could not be read.',
    ])
  }
  if (!result.inProject) return viewOf(heading, [], ['A node of this scene names a map, but no project.godot is above the scene, so the map cannot be found.'])
  const notes = result.unresolved.map((each) => UNLINKED[each.reason])
  if (result.incomplete && result.maps.length) notes.push('There may be more maps than the ones listed.')
  return viewOf(heading, result.maps, notes)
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
  if (!known) return viewOf('Godot links', [], [map ? `Could not check whether Godot scenes are built from this map: ${why}.` : `Could not check which map this scene is built from: ${why}.`])
  const what = map ? 'scenes' : 'maps'
  return viewOf(map ? 'Built into scene' : 'Built from map', found, [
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

/**
 * Runs the links lookup once the preview has its answer. Both search the Godot project on one thread
 * with one database, each against its own clock: side by side, each had about half the time, and a
 * map could open without the textures of its configured folder.
 */
export function previewThenLinks<T>(preview: Promise<unknown>, links: () => Promise<T>): Promise<T> {
  // A preview that fails fails the page by its own promise, not through this one.
  return preview.then(links, links)
}

/** For the file page: file access of its own for this one request (see src/preview/filePage.ts). */
export async function getFilePageQuakeLinks(payload: Payload, file: LinkedFile): Promise<QuakeLinksView | null> {
  const access = createFileAccess({ payload, adapter: localAdapter })
  try {
    return await quakeLinks(payload, file, access)
  } finally {
    // Not awaited: closing waits for every folder still being opened, and one on a dead share never is.
    void access.close().catch(() => undefined)
  }
}
