/**
 * Which Godot scenes were built from a FuncGodot map (docs/engines/quake.md §2.9), the live part.
 * The other direction, from a scene to its maps, is in quakeFuncGodotReverse.ts.
 * The only bytes read are the map's `.map.import`, through FileAccess; everything else comes from
 * the file index and the stored `godot` rows. No code file is ever read. There is no default
 * settings folder and no look at project.godot's settings: a node without settings says so.
 */
import type { Payload, Where } from 'payload'

import { FUNC_GODOT_ROW_VERSION, literalRef, MAP_IMPORT_MAX_BYTES, matchSceneRow, parseMapImport, type FuncGodotMatchedNode } from '@/engine/quake/funcgodot'
import { isCodeFile } from '@/lib/codeFiles'
import { CodeFileExcludedError, FileNotFoundError, OffLimitsRefError, type FileAccess } from '@/storage/fileAccess'

import { extOf, withoutPaths } from './quakeRead'
import type { FileDoc } from './types'

const MAP_SUFFIX = '.map'
const SCENE_EXT = 'tscn'
export const MAX_PROJECT_CLIMB = 32 // as in the godot analyzer
/** Scene records, and then their rows, held at once. A stored row can be large. */
const PAGE_SIZE = 50

export type FuncGodotSettings =
  /** The settings file is still there, in the map's folder source. */
  | { state: 'resolved'; fileRecordId: string | number }
  /** The node names settings that cannot be had. No other settings may stand in. */
  | { state: 'unresolved' }
  | { state: 'not-named' }

export interface FuncGodotSceneNode {
  name: string
  matchedBy: FuncGodotMatchedNode['matchedBy']
  settings: FuncGodotSettings
  settingsPath?: string
}

export interface FuncGodotScene {
  fileRecordId: string | number
  relPath: string
  nodes: FuncGodotSceneNode[]
}

export type FuncGodotJoin =
  | { kind: 'not-func-godot' }
  /** There is a `.map.import`, but the last scan could not read it: whether this is one is unknown. */
  | { kind: 'import-unreadable' }
  | {
      kind: 'func-godot'
      uid: string | null
      /** False when no project.godot is above the map: then no scene can be linked. */
      inProject: boolean
      resPath: string | null
      /** Every scene of the map's Godot project known to build it. */
      scenes: FuncGodotScene[]
      /** Scenes of the project whose stored result cannot answer: missing, failed, old or out of date. */
      unknownScenes: number
      /** There may be more links than `scenes` holds. */
      incomplete: boolean
    }

export interface FuncGodotDeps {
  payload: Payload
  access: FileAccess
}

export interface FuncGodotOptions {
  signal?: AbortSignal
  /** Scene records per query; only tests change it. */
  pageSize?: number
  /**
   * Awaited before each page, each page's rows and each settings check. A caller with a time limit
   * throws from it. A chain of database queries can settle without a timer ever running, so a signal
   * fed by a timer is not enough there.
   */
  checkpoint?: () => void | Promise<void>
  /** Told once the map's import file says it is a FuncGodot map. */
  onFuncGodot?: () => void
  /** Told of each linked scene as it is found: what a caller keeps when it has to stop early. */
  onScene?: (scene: FuncGodotScene) => void
}

const NOT_FUNC_GODOT: FuncGodotJoin = { kind: 'not-func-godot' }

/** Records a scan could not read: FileAccess does not hand them out, so the index is asked. */
const UNREADABLE = ['error', 'offline']

/** The map's import file as it is on disk now, null when there is none to use. */
export async function readImport({ payload, access }: FuncGodotDeps, map: FileDoc): Promise<string | null | { unreadable: true }> {
  let sibling: FileDoc | null
  try {
    sibling = await access.resolveSibling(map.id, literalRef(`${map.name}.import`))
  } catch (e) {
    if (e instanceof OffLimitsRefError || e instanceof CodeFileExcludedError) return null
    throw e
  }
  if (!sibling) {
    const hidden = await payload.find({
      collection: 'files',
      where: { and: [{ sourceId: { equals: map.sourceId } }, { relPath: { equals: `${map.relPath}.import` } }, { status: { in: UNREADABLE } }] },
      limit: 1,
      depth: 0,
    })
    return hidden.docs.length ? { unreadable: true } : null
  }
  return readImportRecord(access, sibling.id)
}

/** The text of an import file's record; null when it is longer than one can be. */
export async function readImportRecord(access: FileAccess, id: string | number): Promise<string | null> {
  const bytes = await withoutPaths(async () => {
    try {
      return await access.readBytes(id, MAP_IMPORT_MAX_BYTES)
    } catch (e) {
      if (e instanceof Error && e.name === 'FileTooLargeError') return null
      throw e
    }
  })
  return bytes && new TextDecoder('utf-8').decode(bytes)
}

/** The nearest project.godot above a file: its record, and how many folders up it is. */
export async function projectOf(access: FileAccess, file: FileDoc): Promise<{ id: string; up: number } | null> {
  const folders = file.relPath.split('/').length - 1
  const refs = Array.from({ length: Math.min(folders, MAX_PROJECT_CLIMB) + 1 }, (_, k) => '../'.repeat(k) + 'project.godot')
  const found = await access.resolveSiblings(file.id, refs)
  const up = found.findIndex((f) => f !== null)
  return up < 0 ? null : { id: String(found[up]!.id), up }
}

/** A res:// path as the file it names under a project folder (prefix ends in '/' or is empty). */
export const underProject = (prefix: string, resFile: string): string =>
  (prefix + resFile.slice('res://'.length).split('/').filter((s) => s !== '' && s !== '.').join('/')).normalize('NFC')

/** The folder of a record, ending in '/' or empty. */
export const folderOf = (d: Pick<FileDoc, 'relPath'>): string => d.relPath.slice(0, d.relPath.lastIndexOf('/') + 1)

export interface ProjectMarkers {
  /** Folders of the readable project.godot files of a source. */
  open: string[]
  /** Folders of those that could not be read: they still mark a project. */
  closed: string[]
}

/** Every project.godot of a source, in one query. */
export async function projectMarkers(payload: Payload, sourceId: string): Promise<ProjectMarkers> {
  const marked = await payload.find({
    collection: 'files',
    where: { and: [{ sourceId: { equals: sourceId } }, { name: { like: 'project.godot' } }, { status: { in: ['present', ...UNREADABLE] } }] },
    pagination: false,
    depth: 0,
  })
  const markers = (marked.docs as FileDoc[]).filter((d) => d.name.toLowerCase() === 'project.godot' && d.kind === 'file' && d.class !== 'code')
  return { open: markers.filter((d) => d.status === 'present').map(folderOf), closed: markers.filter((d) => d.status !== 'present').map(folderOf) }
}

/**
 * A stored settings id is a snapshot. The record must still be there, present, in the same source,
 * AND still be the file the node names: a moved file keeps its record id, and the scene that named it
 * is not analysed again.
 */
function settingsChecker(access: FileAccess, sourceId: string, prefix: string) {
  const seen = new Map<string, FuncGodotSettings>()
  const check = async (id: string | number, relPath: string): Promise<FuncGodotSettings> => {
    try {
      const doc = await access.get(id)
      return doc && doc.sourceId === sourceId && doc.relPath.normalize('NFC') === relPath ? { state: 'resolved', fileRecordId: doc.id } : { state: 'unresolved' }
    } catch (e) {
      if (e instanceof FileNotFoundError || e instanceof CodeFileExcludedError) return { state: 'unresolved' }
      throw e
    }
  }
  return async (node: FuncGodotMatchedNode): Promise<FuncGodotSceneNode> => {
    let settings: FuncGodotSettings = { state: node.settingsNamed ? 'unresolved' : 'not-named' }
    const id = node.settingsFileRecordId
    if (id !== undefined && node.settingsPath !== undefined) {
      const relPath = underProject(prefix, node.settingsPath)
      const key = JSON.stringify([String(id), relPath])
      const known = seen.get(key)
      settings = known ?? (await check(id, relPath))
      if (!known) seen.set(key, settings)
    }
    return { name: node.name, matchedBy: node.matchedBy, settings, ...(node.settingsPath === undefined ? {} : { settingsPath: node.settingsPath }) }
  }
}

/**
 * The scenes that build the map of this file record. Throws FileAccess's errors for a record that is
 * code or not present, and database errors; a file read error comes without its path.
 */
export async function findFuncGodotScenes({ payload, access }: FuncGodotDeps, mapFileRecordId: string | number, options: FuncGodotOptions = {}): Promise<FuncGodotJoin> {
  const { signal } = options
  const pause = async () => {
    signal?.throwIfAborted()
    await options.checkpoint?.()
  }
  signal?.throwIfAborted()
  const map = await access.get(mapFileRecordId)
  if (!map || extOf(map) !== 'map') return NOT_FUNC_GODOT
  // The source map of a code file: nothing about it is looked at, as in the map analyzer.
  const stem = map.name.toLowerCase().endsWith(MAP_SUFFIX) ? map.name.slice(0, -MAP_SUFFIX.length) : map.name
  if (isCodeFile(stem)) return NOT_FUNC_GODOT
  const text = await readImport({ payload, access }, map)
  if (text === null) return NOT_FUNC_GODOT
  if (typeof text !== 'string') return { kind: 'import-unreadable' }
  const imported = parseMapImport(text)
  if (imported.kind !== 'func-godot') return NOT_FUNC_GODOT
  options.onFuncGodot?.()

  signal?.throwIfAborted()
  const project = await projectOf(access, map)
  const empty = { kind: 'func-godot' as const, uid: imported.uid, scenes: [] as FuncGodotScene[], unknownScenes: 0 }
  // One that could not be read still marks a project: what lies below it is not ours to link.
  const { open: openFolders, closed: closedFolders } = await projectMarkers(payload, map.sourceId)
  // With no readable project above the map, an unreadable one there means the answer is unknown.
  if (!project) return { ...empty, inProject: false, resPath: null, incomplete: closedFolders.some((folder) => map.relPath.startsWith(folder)) }

  // res:// is relative to the project folder: only scenes whose nearest project.godot is this one.
  const parts = map.relPath.split('/')
  const rootLength = parts.length - 1 - project.up
  const prefix = parts.slice(0, rootLength).map((p) => `${p}/`).join('')
  const resPath = `res://${parts.slice(rootLength).join('/')}`
  const identity = { uid: imported.uid, resPath }

  const below = (folder: string) => folder.length > prefix.length && folder.startsWith(prefix)
  const boundaries = closedFolders.filter(below)
  // Projects of their own inside this one: their scenes are theirs.
  const nested = openFolders.filter(below)
  if (boundaries.some((folder) => map.relPath.startsWith(folder))) return { ...empty, inProject: false, resPath: null, incomplete: true }

  // Scenes whose record is not present are counted as unknown, never left out in silence.
  const where: Where[] = [
    { sourceId: { equals: map.sourceId } },
    { ext: { equals: SCENE_EXT } },
    { status: { in: ['present', 'error', 'offline'] } },
    { kind: { equals: 'file' } },
    { class: { not_equals: 'code' } },
  ]
  const limit = Math.max(1, Math.min(options.pageSize ?? PAGE_SIZE, PAGE_SIZE))
  const checkSettings = settingsChecker(access, map.sourceId, prefix)
  const scenes: FuncGodotScene[] = []
  let unknownScenes = 0
  let incomplete = false

  // By the last id seen, not by page number: a record that leaves the set must not shift the rest.
  let after: string | number | undefined
  for (;;) {
    await pause()
    const found = await payload.find({
      collection: 'files',
      where: { and: after === undefined ? where : [...where, { id: { greater_than: after } }] },
      sort: 'id',
      limit,
      depth: 0,
    })
    after = (found.docs as FileDoc[]).at(-1)?.id ?? after
    const candidates: FileDoc[] = []
    for (const scene of found.docs as FileDoc[]) {
      if (!scene.relPath.startsWith(prefix)) continue
      if (scene.status !== 'present' || boundaries.some((folder) => scene.relPath.startsWith(folder))) {
        unknownScenes++
        continue
      }
      // Its nearest project.godot: a nested project's, else this one's, as far up as the climb goes.
      const folder = folderOf(scene)
      let nearest = prefix
      for (const other of nested) if (other.length > nearest.length && folder.startsWith(other)) nearest = other
      const up = folder.split('/').length - nearest.split('/').length
      if (up > MAX_PROJECT_CLIMB) unknownScenes++
      else if (nearest === prefix) candidates.push(scene)
    }
    if (candidates.length) {
      await pause()
      const rows = await payload.find({
        collection: 'file-metadata',
        where: { and: [{ analyzer: { equals: 'godot' } }, { fileRecordId: { in: candidates.map((c) => String(c.id)) } }] },
        pagination: false,
        depth: 0,
      })
      const rowOf = new Map(rows.docs.map((r) => [r.fileRecordId, r]))
      for (const scene of candidates) {
        const row = rowOf.get(String(scene.id))
        // A row of other bytes than the file has now says nothing about the file.
        const current = row && scene.checksum && row.checksum === scene.checksum
        const match = current ? matchSceneRow(identity, { analyzerVersion: row.analyzerVersion ?? FUNC_GODOT_ROW_VERSION - 1, error: row.error, data: row.data }) : { state: 'unknown' as const }
        if (match.state === 'unknown') {
          unknownScenes++
          continue
        }
        incomplete ||= match.incomplete
        if (!match.nodes.length) continue
        const nodes: FuncGodotSceneNode[] = []
        for (const node of match.nodes) {
          await pause()
          nodes.push(await checkSettings(node))
        }
        const linked = { fileRecordId: scene.id, relPath: scene.relPath, nodes }
        scenes.push(linked)
        options.onScene?.(linked)
      }
    }
    if (found.docs.length < limit) break
  }
  return { ...empty, inProject: true, resPath, scenes, unknownScenes, incomplete: incomplete || unknownScenes > 0 }
}
