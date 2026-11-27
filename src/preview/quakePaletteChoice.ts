/**
 * The palette a user chose for a project (docs/engines/quake.md "As built (1b-4)"): the stored
 * value, the one predicate that the GET and PUT routes and the previews share, and the one writer.
 * Server only. `projects.settings.quakePalette` names a file record; it holds no path and no copy.
 * It is untrusted (Payload's REST can write any JSON there), so it is parsed and checked at every use.
 * No byte of any file is read here.
 */
import type { Payload } from 'payload'

import { PALETTE_LMP_BYTES } from '@/engine/quake/palette'
import { findProject } from '@/naming/active'

import { deadline, within } from './quakeDeadline'
import type { QuakePaletteFields, QuakePaletteProblem } from './types'

export interface StoredQuakePalette {
  fileRecordId: number
  /** The record's folder source and checksum when it was chosen: both must still match. */
  sourceId: string
  checksum: string
}

/** Longest checksum kept or believed; ours are 'sha256:' and 64 digits. */
export const PALETTE_CHECKSUM_CHARS = 256
/** Time for looking at a project's choice inside a preview request. */
export const QUAKE_PALETTE_CHOICE_MS = 750

const SOURCE_ID = /^\d{1,15}$/

const plainObject = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

export type ParsedPalette = { state: 'none' } | { state: 'invalid' } | { state: 'stored'; value: StoredQuakePalette }

/** `settings` is a project's settings, whatever they hold. */
export function parseStoredPalette(settings: unknown): ParsedPalette {
  const all = plainObject(settings)
  const raw: unknown = all && Object.hasOwn(all, 'quakePalette') ? all.quakePalette : null
  if (raw === null || raw === undefined) return { state: 'none' }
  const value = plainObject(raw)
  if (!value || Object.keys(value).length !== 3) return { state: 'invalid' }
  const { fileRecordId, sourceId, checksum } = value
  if (typeof fileRecordId !== 'number' || !Number.isSafeInteger(fileRecordId) || fileRecordId <= 0) return { state: 'invalid' }
  if (typeof sourceId !== 'string' || !SOURCE_ID.test(sourceId)) return { state: 'invalid' }
  if (typeof checksum !== 'string' || checksum === '' || checksum.length > PALETTE_CHECKSUM_CHARS) return { state: 'invalid' }
  return { state: 'stored', value: { fileRecordId, sourceId, checksum } }
}

/** True when a folder above the file is called addons, in any case. FuncGodot ships a palette there. */
export const underAddons = (relPath: string): boolean => relPath.split('/').slice(0, -1).some((s) => s.toLowerCase() === 'addons')

/** What of a `files` record the predicate looks at. */
export interface PaletteRecord {
  id: number
  sourceId: string
  relPath: string
  ext?: string | null
  kind: string
  class: string
  status: string
  size: number
  checksum?: string | null
}

export type PaletteCheck =
  | { ok: true; doc: PaletteRecord; sourceName: string; relPath: string }
  /** `sourceName` and `relPath` only once the record is known to be in the project; `size` for 'wrong-size'. */
  | { ok: false; reason: QuakePaletteProblem; sourceName?: string; relPath?: string; size?: number }

async function findOne<T>(payload: Payload, collection: 'files' | 'folder-sources', id: number): Promise<T | null> {
  const res = await payload.find({ collection, where: { id: { equals: id } }, depth: 0, limit: 1, pagination: false, overrideAccess: true })
  return (res.docs[0] as unknown as T | undefined) ?? null
}

interface SourceRow {
  name: string
  project?: unknown
}

/** The id of the project a folder-source document is filed under, or null. */
function projectOf(source: SourceRow | null): number | null {
  const value = plainObject(source?.project)?.id ?? source?.project
  return typeof value === 'number' ? value : null
}

/**
 * May this record be the palette of this project? With `stored`, it must also be the very file that
 * was chosen: the same folder source and the same checksum.
 */
export async function checkPaletteRecord(payload: Payload, projectId: number, fileRecordId: number, stored?: StoredQuakePalette): Promise<PaletteCheck> {
  if (!Number.isSafeInteger(fileRecordId) || fileRecordId <= 0) return { ok: false, reason: 'invalid' }
  const doc = await findOne<PaletteRecord>(payload, 'files', fileRecordId)
  if (!doc) return { ok: false, reason: 'missing' }
  const source = SOURCE_ID.test(doc.sourceId) ? await findOne<SourceRow>(payload, 'folder-sources', Number(doc.sourceId)) : null
  if (!source || projectOf(source) !== projectId) return { ok: false, reason: 'not-in-project' }
  const named = { sourceName: source.name, relPath: doc.relPath }
  const no = (reason: QuakePaletteProblem): PaletteCheck => ({ ok: false, reason, ...named })
  if (stored && doc.sourceId !== stored.sourceId) return no('changed')
  if (doc.kind !== 'file' || doc.class === 'code' || doc.ext !== 'lmp') return no('invalid')
  if (doc.status !== 'present') return no(doc.status === 'missing' || doc.status === 'offline' ? doc.status : 'unknown')
  if (doc.size !== PALETTE_LMP_BYTES) return { ok: false, reason: 'wrong-size', ...named, size: doc.size }
  if (stored && doc.checksum !== stored.checksum) return no('changed')
  return { ok: true, doc, ...named }
}

/**
 * The only writer of `settings.quakePalette`, so that it can be put behind a locked merge of the
 * settings in one place. The project is read again right before the write, and every other key is
 * kept. null removes the choice. Throws ProjectNotFoundError.
 */
export async function writeQuakePalette(payload: Payload, projectId: string | number, value: StoredQuakePalette | null): Promise<void> {
  const project = await findProject(payload, projectId)
  const settings: Record<string, unknown> = { ...(plainObject(project.settings) ?? {}) }
  if (value) settings.quakePalette = { fileRecordId: value.fileRecordId, sourceId: value.sourceId, checksum: value.checksum }
  else delete settings.quakePalette
  await payload.update({ collection: 'projects', id: project.id, data: { settings }, depth: 0 })
}

interface ProjectRow {
  id: number
  name: string
  settings?: unknown
}

/** The project that owns a folder source, or null. */
async function owningProject(payload: Payload, sourceId: string): Promise<ProjectRow | null> {
  if (!SOURCE_ID.test(sourceId)) return null
  const id = projectOf(await findOne<SourceRow>(payload, 'folder-sources', Number(sourceId)))
  if (id === null) return null
  return ((await payload.findByID({ collection: 'projects', id, depth: 0, disableErrors: true, overrideAccess: true })) as unknown as ProjectRow | null) ?? null
}

export interface ChosenPalette {
  /** What the preview source says. */
  fields: Pick<QuakePaletteFields, 'paletteProject' | 'paletteChoice'>
  /** Set when the choice can be used: no other palette is then looked for. */
  fileRecordId?: number
}

/**
 * For a preview of a file in `sourceId`: its project, and that project's chosen palette. Runs inside
 * a page request, within `limitMs` and `outer`, and never rejects. When the project cannot be told,
 * nothing is said; when there is a choice that cannot be checked, it is 'unusable', 'unknown'.
 */
export async function chosenPalette(payload: Payload, sourceId: string, limitMs: number, outer?: AbortSignal): Promise<ChosenPalette> {
  const fields: ChosenPalette['fields'] = {}
  let stored = false
  try {
    const ms = Math.max(0, Math.floor(limitMs))
    const own = AbortSignal.timeout(ms)
    const signal = outer ? AbortSignal.any([outer, own]) : own
    const check = deadline(ms)
    // One step at a time, each waited for here: a step that is given up on can change nothing later.
    await check()
    const project = await within(owningProject(payload, sourceId), signal)
    fields.paletteProject = project ? { id: project.id, name: project.name } : null
    if (!project) return { fields }
    const parsed = parseStoredPalette(project.settings)
    if (parsed.state === 'none') return { fields }
    stored = true
    if (parsed.state === 'invalid') return { fields: { ...fields, paletteChoice: { state: 'unusable', reason: 'invalid' } } }
    await check()
    const found = await within(checkPaletteRecord(payload, project.id, parsed.value.fileRecordId, parsed.value), signal)
    if (!found.ok) return { fields: { ...fields, paletteChoice: { state: 'unusable', reason: found.reason } } }
    return { fields: { ...fields, paletteChoice: { state: 'used', relPath: found.relPath, sourceName: found.sourceName } }, fileRecordId: found.doc.id }
  } catch (e) {
    // Only the name is logged: messages can hold paths.
    console.warn('[preview] the chosen palette could not be checked:', e instanceof Error ? e.name : 'unknown')
    return { fields: stored ? { ...fields, paletteChoice: { state: 'unusable', reason: 'unknown' } } : fields }
  }
}
