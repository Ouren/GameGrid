/**
 * Other files' animation for a model: the server side. It reads the skeleton and clip index the glTF analyzer
 * stored (file-metadata `gltf`, `data.rig`), matches by joint names (src/preview/clipLibrary.ts) and adds the
 * user's choices (clip-links) and the project's switch (`settings.autoClips`, on unless set to false).
 * No file is opened here, and nothing is written into a user's folder. Server only.
 */
import type { Payload, Where } from 'payload'

import type { RigIndex } from '@/analysis/gltfRig'
import { updateProjectSetting } from '@/storage'

import { clipFileLabel, commonTag, isUsed, matchClips, type LinkState, type RigFile } from './clipLibrary'

const ID = /^\d{1,15}$/
const CHUNK = 400
/** Files looked at for one model: a project's glTF files with a rig. */
const MAX_FILES = 5000

export interface ClipMatchInfo {
  fileId: string
  /** The name shown: the file name without the project's shared tag and extension. */
  label: string
  relPath: string
  kind: 'exact' | 'suggested'
  /** It plays now. */
  used: boolean
  choice: LinkState | null
  clips: { name: string; length: number }[]
  /** Names the project's Godot import gave the clips (clip name to name). */
  godotNames: Record<string, string>
  /** The route that serves the file's bytes. */
  url: string
}

export interface ClipMatchesResult {
  autoUse: boolean
  /** The project the model's folder belongs to; null when none (nothing can be saved then). */
  projectId: number | null
  /** The model's own clips, by the name Godot gave them. */
  ownNames: Record<string, string>
  matches: ClipMatchInfo[]
  /** Clip files a choice points at that are no longer in the index. */
  missing: { fileId: string; name: string; relPath: string; choice: LinkState }[]
}

const plain = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

function asRig(data: unknown): RigIndex | null {
  const rig = plain(data).rig
  if (!rig || typeof rig !== 'object') return null
  const r = rig as Partial<RigIndex>
  if (!Array.isArray(r.joints) || !Array.isArray(r.animated) || !Array.isArray(r.clips)) return null
  const names: Record<string, string> = {}
  for (const [k, v] of Object.entries(plain(r.godotNames)).slice(0, 64)) if (typeof v === 'string') names[k] = v
  return { joints: r.joints.filter((s) => typeof s === 'string'), animated: r.animated.filter((s) => typeof s === 'string'), clips: r.clips, hasMesh: r.hasMesh === true, godotNames: names }
}

const folderOf = (relPath: string): string => relPath.slice(0, Math.max(0, relPath.lastIndexOf('/')))

interface FileRow {
  id: number
  sourceId: string
  relPath: string
  name: string
  ext?: string | null
  status: string
}

async function rigRows(payload: Payload, files: FileRow[]): Promise<RigFile[]> {
  const byId = new Map(files.map((f) => [String(f.id), f]))
  const ids = [...byId.keys()]
  const out: RigFile[] = []
  for (let i = 0; i < ids.length; i += CHUNK) {
    const rows = await payload.find({ collection: 'file-metadata', where: { analyzer: { equals: 'gltf' }, fileRecordId: { in: ids.slice(i, i + CHUNK) } }, depth: 0, limit: CHUNK, pagination: false, overrideAccess: true })
    for (const row of rows.docs) {
      const f = byId.get(row.fileRecordId)
      const rig = asRig(row.data)
      if (f && rig) out.push({ id: String(f.id), sourceId: f.sourceId, folder: folderOf(f.relPath), name: f.name, rig })
    }
  }
  return out
}

async function projectOf(payload: Payload, sourceId: string): Promise<number | null> {
  if (!ID.test(sourceId)) return null
  const source = (await payload.findByID({ collection: 'folder-sources', id: Number(sourceId), depth: 0, disableErrors: true, overrideAccess: true })) as unknown as { project?: unknown } | null
  const p = source?.project
  return typeof p === 'number' ? p : typeof p === 'object' && p !== null ? ((p as { id?: number }).id ?? null) : null
}

/** Null when the file is not a model with a skeleton (nothing to match). */
export async function clipMatchesFor(payload: Payload, fileId: number): Promise<ClipMatchesResult | null> {
  const file = (await payload.findByID({ collection: 'files', id: fileId, depth: 0, disableErrors: true, overrideAccess: true })) as unknown as FileRow | null
  if (!file) return null
  const model = (await rigRows(payload, [file]))[0]
  if (!model || !model.rig.hasMesh || model.rig.joints.length === 0) return null

  const projectId = await projectOf(payload, file.sourceId)
  const settings = projectId === null ? null : ((await payload.findByID({ collection: 'projects', id: projectId, depth: 0, disableErrors: true, overrideAccess: true })) as unknown as { settings?: unknown } | null)?.settings
  const autoUse = plain(settings).autoClips !== false

  const sources = projectId === null ? [file.sourceId] : (await payload.find({ collection: 'folder-sources', where: { project: { equals: projectId } }, depth: 0, limit: 0, pagination: false, overrideAccess: true })).docs.map((d) => String(d.id))
  const files = (await payload.find({ collection: 'files', where: { sourceId: { in: sources }, ext: { in: ['glb', 'gltf'] }, status: { equals: 'present' } }, depth: 0, limit: MAX_FILES, pagination: false, overrideAccess: true })).docs as unknown as FileRow[]
  const matches = matchClips(model, await rigRows(payload, files))

  const links = await payload.find({ collection: 'clip-links', where: { modelId: { equals: String(fileId) } }, depth: 0, limit: 1000, pagination: false, overrideAccess: true })
  const choice = new Map(links.docs.map((l) => [l.clipFileId, l.state as LinkState]))
  const tag = commonTag(matches.map((m) => m.file.name))
  const pathOf = new Map(files.map((f) => [String(f.id), f.relPath]))

  const out: ClipMatchInfo[] = matches.map((m) => {
    const c = choice.get(m.file.id)
    const clips = m.file.rig.clips.map((x) => ({ name: x.name, length: x.length }))
    return {
      fileId: m.file.id,
      label: clips.length === 1 && m.file.rig.godotNames?.[clips[0].name] ? m.file.rig.godotNames[clips[0].name] : clipFileLabel(m.file.name, tag, clips[0]?.name ?? '', clips.length),
      relPath: pathOf.get(m.file.id) ?? m.file.name,
      kind: m.kind,
      used: isUsed(m, c, autoUse),
      choice: c ?? null,
      clips,
      godotNames: m.file.rig.godotNames ?? {},
      url: `/files/${m.file.id}/raw`,
    }
  })

  const shown = new Set(out.map((m) => m.fileId))
  const missing = links.docs
    .filter((l) => !shown.has(l.clipFileId) && !pathOf.has(l.clipFileId))
    .map((l) => ({ fileId: l.clipFileId, name: l.clipFileName ?? '', relPath: l.clipFilePath ?? '', choice: l.state as LinkState }))
  return { autoUse, projectId, ownNames: model.rig.godotNames ?? {}, matches: out, missing }
}

export type ClipChoiceBody = { clipFileId: string; state: LinkState | 'clear' } | { autoUse: boolean }

export function parseChoiceBody(raw: unknown): ClipChoiceBody | null {
  const b = plain(raw)
  const keys = Object.keys(b).length
  if (typeof b.autoUse === 'boolean' && keys === 1) return { autoUse: b.autoUse }
  if (typeof b.clipFileId === 'string' && ID.test(b.clipFileId) && (b.state === 'use' || b.state === 'reject' || b.state === 'clear') && keys === 2) return { clipFileId: b.clipFileId, state: b.state }
  return null
}

/** Saves a choice (or the project's switch). Returns false when the file or project does not exist. */
export async function saveClipChoice(payload: Payload, modelId: number, body: ClipChoiceBody): Promise<boolean> {
  const model = (await payload.findByID({ collection: 'files', id: modelId, depth: 0, disableErrors: true, overrideAccess: true })) as unknown as FileRow | null
  if (!model) return false
  if ('autoUse' in body) {
    const projectId = await projectOf(payload, model.sourceId)
    if (projectId === null) return false
    // On is the default, so only an off switch is stored.
    await updateProjectSetting(payload, projectId, 'autoClips', body.autoUse ? undefined : false)
    return true
  }
  const where: Where = { and: [{ modelId: { equals: String(modelId) } }, { clipFileId: { equals: body.clipFileId } }] }
  if (body.state === 'clear') {
    await payload.delete({ collection: 'clip-links', where, overrideAccess: true })
    return true
  }
  const clip = (await payload.findByID({ collection: 'files', id: Number(body.clipFileId), depth: 0, disableErrors: true, overrideAccess: true })) as unknown as FileRow | null
  if (!clip) return false
  const data = { modelId: String(modelId), clipFileId: body.clipFileId, state: body.state, clipFileName: clip.name.slice(0, 200), clipFilePath: clip.relPath.slice(0, 500) }
  const have = await payload.find({ collection: 'clip-links', where, depth: 0, limit: 1, pagination: false, overrideAccess: true })
  if (have.docs[0]) await payload.update({ collection: 'clip-links', id: have.docs[0].id, data, overrideAccess: true })
  else await payload.create({ collection: 'clip-links', data, overrideAccess: true })
  return true
}
