/**
 * From a Godot scene to the FuncGodot maps it was built from (docs/engines/quake.md §2.9): the other
 * direction of quakeFuncGodot.ts. What the scene names comes from its stored `godot` row; whether it
 * names a map is decided by the same matchSceneRow, so that both directions say the same. The only
 * bytes read are `.map.import` files of the scene's own Godot project, through FileAccess, bounded in
 * number and size; the caller bounds the time. No code file is ever read.
 */
import type { Where } from 'payload'

import { FUNC_GODOT_ROW_VERSION, isGodotUid, isResPath, MAX_MAP_NODES, matchSceneRow, parseMapImport, resSegments, type FuncGodotSceneRow } from '@/engine/quake/funcgodot'
import { isCodeFile } from '@/lib/codeFiles'

import { folderOf, MAX_PROJECT_CLIMB, projectMarkers, projectOf, readImport, readImportRecord, type FuncGodotDeps } from './quakeFuncGodot'
import { extOf } from './quakeRead'
import type { FileDoc } from './types'

export const REVERSE_LIMITS = {
  /** `.map.import` files read for one scene; each costs about one query. */
  imports: 500,
  /** `.map` and `.map.import` records of the scene's source looked at. */
  maps: 5000,
  /** Records per query. */
  pageSize: 500,
} as const

/** Why something a scene names is not linked. */
export type UnlinkedReason =
  /** A map setting of a node could not be kept, so what the node builds cannot be told. */
  | 'untrusted'
  /** No map file of the project has that path. */
  | 'not-found'
  /** Every map's import was read, and none has that uid. */
  | 'uid-not-found'
  /** The map is there and has no FuncGodot import file. */
  | 'not-func-godot'
  /** The map, or an import that could be the one, could not be read. Unknown, not "no". */
  | 'unreadable'
  /** Not every map that could be the one was checked, or one has no uid to compare. */
  | 'not-checked'

export interface FuncGodotLinkedMap {
  fileRecordId: string | number
  relPath: string
  nodes: { name: string; matchedBy: 'global_map_file' | 'local_map_file' }[]
}

export type FuncGodotMaps =
  /** Not a text scene, or one that names no map: there is nothing to say. */
  | { kind: 'no-map-node' }
  /** Whether it names a map, or which, cannot be told. This is not "no link". */
  | { kind: 'unknown'; reason: 'scene-not-analyzed' | 'project-unreadable' }
  | {
      kind: 'scene'
      /** False when no project.godot is above the scene: then no map can be linked. */
      inProject: boolean
      maps: FuncGodotLinkedMap[]
      unresolved: { reason: UnlinkedReason; count: number }[]
      /** There may be more links than `maps` holds. */
      incomplete: boolean
    }

export interface FuncGodotMapsOptions {
  signal?: AbortSignal
  /** As in findFuncGodotScenes: awaited before each query page and each import; may throw. */
  checkpoint?: () => void | Promise<void>
  /** Told once the scene is known to name a map. */
  onMapNode?: () => void
  onMap?: (map: FuncGodotLinkedMap) => void
  /** These three are only changed by tests. None can be raised. */
  importLimit?: number
  mapLimit?: number
  pageSize?: number
}

const NO_MAP_NODE: FuncGodotMaps = { kind: 'no-map-node' }
const SCENE_EXT = 'tscn'
const IMPORT_SUFFIX = '.map.import'
/** What an import file adds to the path of its map. */
const IMPORT_END = '.import'

const record = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const resKey = (path: string): string => resSegments(path).join('/').normalize('NFC')
const folded = (relPath: string): string => relPath.normalize('NFC').toLowerCase()

/** What the nodes of a scene row name, by the rules of matchSceneRow. */
function named(list: unknown[]): { uids: Set<string>; paths: Set<string>; untrusted: number; nodes: number } {
  const uids = new Set<string>()
  const paths = new Set<string>()
  let untrusted = 0
  let nodes = 0
  const take = (ref: unknown): void => {
    if (typeof ref !== 'string') return
    if (isGodotUid(ref)) uids.add(ref)
    else if (isResPath(ref)) paths.add(resKey(ref))
    else untrusted++
  }
  for (const item of list.slice(0, MAX_MAP_NODES)) {
    const node = record(item)
    if (!node) continue
    const local = typeof node.localMapFile === 'string'
    const global = typeof node.globalMapFile === 'string'
    const overridden = node.globalOverride === true || node.unusable === true
    if (!local && !global && !overridden) continue
    nodes++
    if (global) take(node.globalMapFile)
    else if (overridden) untrusted++
    else take(node.localMapFile)
  }
  return { uids, paths, untrusted, nodes }
}

/** A scene's stored `godot` row, when it speaks for the bytes the file has now and can be used. */
function currentRow(
  scene: { checksum?: string | null },
  stored: { checksum?: string | null; analyzerVersion?: number | null; error?: string | null; data?: unknown } | undefined,
): { row: FuncGodotSceneRow | null; data: Record<string, unknown> | null } {
  // As in the other direction: a row of other bytes than the file has now says nothing about it.
  const current = stored && scene.checksum && stored.checksum === scene.checksum
  const row: FuncGodotSceneRow | null = current ? { analyzerVersion: stored.analyzerVersion ?? FUNC_GODOT_ROW_VERSION - 1, error: stored.error, data: stored.data } : null
  const data = record(row?.data)
  return row && !row.error && row.analyzerVersion >= FUNC_GODOT_ROW_VERSION && data ? { row, data } : { row: null, data: null }
}

const mapNodesOf = (data: Record<string, unknown>): unknown[] => (Array.isArray(data.mapNodes) ? data.mapNodes : [])

const godotRowOf = async (payload: FuncGodotDeps['payload'], sceneId: string | number) =>
  (
    await payload.find({
      collection: 'file-metadata',
      where: { and: [{ analyzer: { equals: 'godot' } }, { fileRecordId: { equals: String(sceneId) } }] },
      limit: 1,
      depth: 0,
    })
  ).docs[0]

/**
 * One query: false only when the scene's current stored result has no node that names a map, so that
 * findFuncGodotMaps would say 'no-map-node'.
 */
export async function mayNameMap(payload: FuncGodotDeps['payload'], scene: { id: string | number; checksum?: string | null }): Promise<boolean> {
  const { data } = currentRow(scene, await godotRowOf(payload, scene.id))
  return !data || named(mapNodesOf(data)).nodes > 0
}

/** The records of a source that `keep` accepts, read in pages by id, up to `limit` of those. */
async function recordsOf(
  deps: FuncGodotDeps,
  where: Where[],
  { pageSize, limit }: { pageSize: number; limit: number },
  pause: () => Promise<void>,
  keep: (doc: FileDoc) => boolean,
): Promise<{ docs: FileDoc[]; cut: boolean }> {
  const docs: FileDoc[] = []
  let after: string | number | undefined
  for (;;) {
    await pause()
    const found = await deps.payload.find({
      collection: 'files',
      where: { and: after === undefined ? where : [...where, { id: { greater_than: after } }] },
      sort: 'id',
      limit: pageSize,
      depth: 0,
    })
    const page = found.docs as FileDoc[]
    after = page.at(-1)?.id ?? after
    const kept = page.filter(keep)
    const room = limit - docs.length
    docs.push(...kept.slice(0, room))
    // Also when the limit falls inside the last page.
    if (kept.length > room) return { docs, cut: true }
    if (page.length < pageSize) return { docs, cut: false }
    if (docs.length >= limit) return { docs, cut: found.hasNextPage }
  }
}

const importsOf = (sourceId: string): Where[] => [
  { sourceId: { equals: sourceId } },
  { ext: { equals: 'import' } },
  { name: { like: IMPORT_SUFFIX } },
  { status: { in: ['present', 'error', 'offline'] } },
]

interface Candidate {
  doc: FileDoc
  /** resKey of its res:// path. */
  key: string
  state: 'unread' | 'func-godot' | 'not-func-godot' | 'unreadable'
  hasUid?: boolean
}

/**
 * The maps that the scene of this file record was built from. Throws FileAccess's errors for a record
 * that is code or not present, and database errors.
 */
export async function findFuncGodotMaps(deps: FuncGodotDeps, sceneFileRecordId: string | number, options: FuncGodotMapsOptions = {}): Promise<FuncGodotMaps> {
  const { payload, access } = deps
  const { signal } = options
  const pause = async () => {
    signal?.throwIfAborted()
    await options.checkpoint?.()
  }
  const bounded = (asked: number | undefined, max: number) => Math.max(1, Math.min(asked ?? max, max))
  const pageSize = bounded(options.pageSize, REVERSE_LIMITS.pageSize)
  const mapLimit = bounded(options.mapLimit, REVERSE_LIMITS.maps)
  const importLimit = bounded(options.importLimit, REVERSE_LIMITS.imports)

  signal?.throwIfAborted()
  const scene = await access.get(sceneFileRecordId)
  if (!scene || extOf(scene) !== SCENE_EXT) return NO_MAP_NODE
  const { row, data } = currentRow(scene, await godotRowOf(payload, scene.id))
  if (!row || !data) {
    // Without a single FuncGodot import in the folder there is nothing it could be linked to.
    await pause()
    const any = await payload.find({ collection: 'files', where: { and: importsOf(scene.sourceId) }, limit: 1, depth: 0 })
    return any.docs.length ? { kind: 'unknown', reason: 'scene-not-analyzed' } : NO_MAP_NODE
  }
  const list = mapNodesOf(data)
  const refs = named(list)
  if (refs.nodes === 0) return NO_MAP_NODE
  options.onMapNode?.()

  await pause()
  const project = await projectOf(access, scene)
  const markers = await projectMarkers(payload, scene.sourceId)
  const parts = scene.relPath.split('/')
  const prefix = project ? parts.slice(0, parts.length - 1 - project.up).map((p) => `${p}/`).join('') : null
  // An unreadable project.godot between the scene and its project, or with no project above it.
  const below = (folder: string) => prefix === null || (folder.length > prefix.length && folder.startsWith(prefix))
  const boundaries = markers.closed.filter(below)
  if (boundaries.some((folder) => scene.relPath.startsWith(folder))) return { kind: 'unknown', reason: 'project-unreadable' }
  if (prefix === null) return { kind: 'scene', inProject: false, maps: [], unresolved: [], incomplete: false }

  const unresolved = new Map<UnlinkedReason, number>()
  const leave = (reason: UnlinkedReason, count = 1) => {
    if (count > 0) unresolved.set(reason, (unresolved.get(reason) ?? 0) + count)
  }
  // A full list in a cut row: there may have been more map nodes.
  let incomplete = refs.untrusted > 0 || (data.truncated === true && list.length >= MAX_MAP_NODES)
  leave('untrusted', refs.untrusted)

  const candidates: Candidate[] = []
  let listCut = false
  /** Import records that can be read, by their path as indexed. */
  const exact = new Map<string, string | number>()
  if (refs.uids.size > 0 || refs.paths.size > 0) {
    const nested = markers.open.filter(below)
    /** A map of the scene's project: its nearest project.godot is the scene's. */
    const possible = (doc: FileDoc): boolean => {
      if (!doc.relPath.startsWith(prefix) || boundaries.some((folder) => doc.relPath.startsWith(folder))) return false
      const folder = folderOf(doc)
      if (nested.some((other) => folder.startsWith(other)) || folder.split('/').length - prefix.split('/').length > MAX_PROJECT_CLIMB) return false
      // The source map of a code file: nothing about it is looked at.
      return !isCodeFile(doc.name.replace(/\.map$/i, ''))
    }
    const mapWhere: Where[] = [
      { sourceId: { equals: scene.sourceId } },
      { ext: { equals: 'map' } },
      { status: { in: ['present', 'error', 'offline'] } },
      { kind: { equals: 'file' } },
      { class: { not_equals: 'code' } },
    ]
    const maps = new Map<string | number, FileDoc>()
    const imports = new Map<string | number, FileDoc>()
    // A map named by its path is asked for by that path, so that no number of other files hides it.
    // Both Unicode forms: paths are compared normalised, and the index keeps them as on disk.
    const asked = [...refs.paths].flatMap((key) => [...new Set([key.normalize('NFC'), key.normalize('NFD')])].map((form) => prefix + form))
    if (asked.length) {
      await pause()
      const byName = await payload.find({ collection: 'files', where: { and: [...mapWhere, { relPath: { in: asked } }] }, pagination: false, depth: 0 })
      for (const doc of byName.docs as FileDoc[]) if (possible(doc)) maps.set(doc.id, doc)
    }
    const keyOf = (doc: FileDoc): string => resKey(`res://${doc.relPath.slice(prefix.length)}`)
    // A path can still be missed: its folder and file names may each be in another Unicode form. Only
    // a name outside ASCII has forms, and then the maps are looked through, as the map's own page does.
    const named = new Set([...maps.values()].map(keyOf))
    const missed = new Set([...refs.paths].filter((key) => !named.has(key) && /[^\x00-\x7f]/.test(key)))
    if (missed.size) {
      const rest = await recordsOf(deps, mapWhere, { pageSize, limit: mapLimit }, pause, (doc) => possible(doc) && missed.has(keyOf(doc)))
      for (const doc of rest.docs) maps.set(doc.id, doc)
    }
    // By uid, any map of the project may be the one.
    let importsCut = false
    if (refs.uids.size > 0) {
      const paging = { pageSize, limit: mapLimit }
      const allMaps = await recordsOf(deps, mapWhere, paging, pause, possible)
      // Only the import of a map that could be the one counts, as for the maps themselves.
      const allImports = await recordsOf(deps, importsOf(scene.sourceId), paging, pause, (doc) => possible({ ...doc, relPath: doc.relPath.slice(0, -IMPORT_END.length), name: doc.name.slice(0, -IMPORT_END.length) }))
      for (const doc of allMaps.docs) maps.set(doc.id, doc)
      for (const doc of allImports.docs) imports.set(doc.id, doc)
      importsCut = allImports.cut
      listCut = allMaps.cut || allImports.cut
    }
    const imported = new Set([...imports.values()].map((d) => folded(d.relPath)))
    for (const d of imports.values()) if (d.status === 'present' && d.kind === 'file') exact.set(d.relPath.normalize('NFC'), d.id)
    for (const doc of maps.values()) {
      const key = keyOf(doc)
      // The import of a map named by path is always looked up, by the same rule as on the map's page:
      // which record that is depends on whether the folder tells upper from lower case.
      const maybe = refs.paths.has(key) || imported.has(folded(`${doc.relPath}.import`)) || importsCut
      candidates.push({ doc, key, state: maybe ? 'unread' : 'not-func-godot' })
    }
  }

  // Maps named by path first. By uid, any map of the project may be the one, and more than one may.
  const wanted = candidates.filter((c) => c.state === 'unread' && (refs.uids.size > 0 || refs.paths.has(c.key)))
  wanted.sort((a, b) => Number(refs.paths.has(b.key)) - Number(refs.paths.has(a.key)))

  const links: FuncGodotLinkedMap[] = []
  const linkedKeys = new Set<string>()
  const linkedUids = new Set<string>()
  let reads = 0
  for (const candidate of wanted) {
    if (reads === importLimit) break
    if (candidate.doc.status !== 'present') {
      candidate.state = 'unreadable'
      continue
    }
    await pause()
    reads++
    let text: Awaited<ReturnType<typeof readImport>>
    try {
      // The record of exactly the map's path and `.import` is the one the other direction reads.
      // Any other (a name that differs in case, a record that is not present) is looked up as there.
      const at = exact.get(`${candidate.doc.relPath}.import`.normalize('NFC'))
      text = at === undefined ? await readImport(deps, candidate.doc) : await readImportRecord(access, at)
    } catch {
      candidate.state = 'unreadable'
      continue
    }
    if (text !== null && typeof text !== 'string') {
      candidate.state = 'unreadable'
      continue
    }
    const parsed = text === null ? null : parseMapImport(text)
    if (parsed?.kind !== 'func-godot') {
      candidate.state = 'not-func-godot'
      continue
    }
    candidate.state = 'func-godot'
    candidate.hasUid = parsed.uid !== null
    // The one rule of both directions.
    const match = matchSceneRow({ uid: parsed.uid, resPath: `res://${candidate.doc.relPath.slice(prefix.length)}` }, row)
    if (match.state !== 'known' || match.nodes.length === 0) continue
    const link: FuncGodotLinkedMap = { fileRecordId: candidate.doc.id, relPath: candidate.doc.relPath, nodes: match.nodes.map(({ name, matchedBy }) => ({ name, matchedBy })) }
    links.push(link)
    options.onMap?.(link)
    linkedKeys.add(candidate.key)
    if (parsed.uid !== null) linkedUids.add(parsed.uid)
  }

  const unreadable = wanted.some((c) => c.state === 'unreadable')
  const unchecked = listCut || wanted.some((c) => c.state === 'unread')
  // By uid, a map that was not read might have it too.
  if (refs.uids.size > 0 && (unreadable || unchecked)) incomplete = true

  for (const path of refs.paths) {
    if (linkedKeys.has(path)) continue
    const at = candidates.filter((c) => c.key === path)
    if (at.some((c) => c.state === 'unreadable')) leave('unreadable')
    else if (at.some((c) => c.state === 'unread')) leave('not-checked')
    else if (at.length === 0) leave('not-found')
    else leave('not-func-godot')
    if (at.some((c) => c.state === 'unreadable' || c.state === 'unread')) incomplete = true
  }
  const withoutUid = wanted.some((c) => c.state === 'func-godot' && c.hasUid === false)
  for (const uid of refs.uids) {
    if (linkedUids.has(uid)) continue
    if (unreadable) leave('unreadable')
    else if (unchecked || withoutUid) leave('not-checked')
    else leave('uid-not-found')
    if (unreadable || unchecked || withoutUid) incomplete = true
  }

  return { kind: 'scene', inProject: true, maps: links, unresolved: [...unresolved].map(([reason, count]) => ({ reason, count })), incomplete }
}
