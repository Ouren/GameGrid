/**
 * GET and PUT /quake/palette (docs/contracts/step-7-preview.md, Amendment Quake 1b-4). The route
 * under src/app/(frontend)/quake is a thin wrapper around these. Server only.
 *
 * The client names a file by its record id and nothing else. Replies are built from named fields: a
 * folder-source document holds the folders of this machine and never goes out, and neither does the
 * message of an error, which may hold a path.
 */
import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'

import { PALETTE_LMP_BYTES } from '@/engine/quake/palette'
import { rowReader } from '@/lib/pagedRows'
import { findProject, projectSources } from '@/naming/active'
import { assertSameOrigin } from '@/runtime/http'
import { HttpError, json, queryError, readBody } from '@/runtime/jsonRoute'
import { createFileAccess, localAdapter } from '@/storage'
import type { FileAccess } from '@/storage/fileAccess'

import { checkPaletteRecord, PALETTE_CHECKSUM_CHARS, parseStoredPalette, underAddons, writeQuakePalette } from './quakePaletteChoice'
import { within } from './quakeDeadline'
import type { QuakePaletteProblem } from './types'

/** Most files the list holds; `more` says that there are others. */
export const PALETTE_CANDIDATES = 200
/** Time for reading the chosen file's bytes: a folder on a dead share may never answer. */
const READ_MS = 10_000

export type PaletteChoiceView =
  | null
  | { state: 'ok'; fileRecordId: number; sourceName: string; relPath: string; addon?: true }
  | { state: 'unusable'; reason: QuakePaletteProblem; sourceName?: string; relPath?: string }

export interface PaletteCandidate {
  fileRecordId: number
  sourceName: string
  relPath: string
  size: number
  selectable: boolean
  addon?: true
}

export interface PaletteView {
  project: { id: number; name: string }
  choice: PaletteChoiceView
  candidates: PaletteCandidate[]
  more: boolean
}

const addonMark = (relPath: string): { addon?: true } => (underAddons(relPath) ? { addon: true } : {})

async function choiceView(payload: Payload, projectId: number, settings: unknown): Promise<PaletteChoiceView> {
  const parsed = parseStoredPalette(settings)
  if (parsed.state === 'none') return null
  if (parsed.state === 'invalid') return { state: 'unusable', reason: 'invalid' }
  try {
    const found = await checkPaletteRecord(payload, projectId, parsed.value.fileRecordId, parsed.value)
    if (found.ok) return { state: 'ok', fileRecordId: found.doc.id, sourceName: found.sourceName, relPath: found.relPath, ...addonMark(found.relPath) }
    const { reason, sourceName, relPath } = found
    return { state: 'unusable', reason, ...(sourceName !== undefined && relPath !== undefined ? { sourceName, relPath } : {}) }
  } catch (e) {
    console.warn('[quake] the chosen palette could not be checked:', e instanceof Error ? e.name : 'unknown')
    return { state: 'unusable', reason: 'unknown' }
  }
}

/**
 * One statement over the project's folder sources. `files` has no index on ext or name: SQLite walks
 * the present rows of those sources by the (source, status) index and sorts only the matches, and no
 * other row is turned into an object.
 */
async function candidatesOf(payload: Payload, projectId: number): Promise<{ candidates: PaletteCandidate[]; more: boolean }> {
  const names = new Map((await projectSources(payload, projectId)).map((s) => [String(s.id), s.name]))
  if (names.size === 0) return { candidates: [], more: false }
  const wanted = sql.join([...names.keys()].map((s) => sql`${s}`), sql`, `)
  const rows = await rowReader(payload).all<{ id: number; source_id: string; rel_path: string; size: number }>(
    sql`SELECT id, source_id, rel_path, size FROM files
      WHERE source_id IN (${wanted}) AND status = 'present' AND kind = 'file' AND class != 'code' AND ext = 'lmp'
        AND (size = ${PALETTE_LMP_BYTES} OR lower(name) = 'palette.lmp')
      ORDER BY (size = ${PALETTE_LMP_BYTES}) DESC, (lower(name) = 'palette.lmp') DESC, CAST(source_id AS INTEGER), rel_path, id
      LIMIT ${PALETTE_CANDIDATES + 1}`,
  )
  return {
    candidates: rows.slice(0, PALETTE_CANDIDATES).map((row) => ({
      fileRecordId: row.id,
      sourceName: names.get(row.source_id)!,
      relPath: row.rel_path,
      size: row.size,
      selectable: row.size === PALETTE_LMP_BYTES,
      ...addonMark(row.rel_path),
    })),
    more: rows.length > PALETTE_CANDIDATES,
  }
}

async function paletteView(payload: Payload, projectId: string): Promise<PaletteView> {
  const project = await findProject(payload, projectId)
  return {
    project: { id: project.id, name: project.name },
    choice: await choiceView(payload, project.id, project.settings),
    ...(await candidatesOf(payload, project.id)),
  }
}

const projectParam = (req: Request) => new URL(req.url).searchParams.get('project') ?? ''

export function handleGetPalette(payload: Payload, req: Request): Promise<Response> {
  return queryError('quake', async () => json(await paletteView(payload, projectParam(req))))
}

/** The body is `{ fileRecordId: number | null }` and nothing more: only an explicit null clears. */
function chosenId(body: unknown): number | null {
  if (typeof body === 'object' && body !== null && !Array.isArray(body) && Object.keys(body).length === 1 && Object.hasOwn(body, 'fileRecordId')) {
    const id = (body as { fileRecordId: unknown }).fileRecordId
    if (id === null || (typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) return id
  }
  throw new HttpError('the body must be { "fileRecordId": a file’s record id, or null }')
}

const NOT_A_PALETTE = 'that file cannot be used as a palette'
const WRONG_SIZE = 'a palette must be exactly 768 bytes'
const GONE = 'that file is no longer there; rescan its folder'
const NOT_AVAILABLE = 'the folder is not available'
const UNREADABLE = 'the file could not be read'

/** Why a record is refused. */
const REFUSED: Record<QuakePaletteProblem, [string, number]> = {
  invalid: [NOT_A_PALETTE, 400],
  missing: [GONE, 404],
  offline: ['that file’s folder is offline', 503],
  changed: ['that file has changed; rescan its folder', 409],
  'wrong-size': [WRONG_SIZE, 409],
  'not-in-project': ['that file is not in one of this project’s folders', 409],
  unknown: ['that file could not be checked; rescan its folder', 503],
}

/** What a failed read is answered with, by the error's name alone: its class may be another bundle's. */
const READ_FAILED: Record<string, [string, number]> = {
  FileNotFoundError: [GONE, 404],
  CodeFileExcludedError: [NOT_A_PALETTE, 400],
  CodeFileRefusedError: [NOT_A_PALETTE, 400],
  NotAFileError: [NOT_A_PALETTE, 400],
  FileTooLargeError: [WRONG_SIZE, 409],
  RootUnavailableError: [NOT_AVAILABLE, 503],
  NoMappingError: [NOT_AVAILABLE, 503],
}

export interface PutPaletteDeps {
  /** Replaced in tests. The handler closes what it creates. */
  createAccess?: () => FileAccess
  readMs?: number
}

/** The length of the file's bytes as they are now, read through FileAccess. */
async function bytesNow(payload: Payload, fileRecordId: number, deps: PutPaletteDeps): Promise<number> {
  const access = deps.createAccess ? deps.createAccess() : createFileAccess({ payload, adapter: localAdapter })
  try {
    return (await within(access.readBytes(fileRecordId, PALETTE_LMP_BYTES), AbortSignal.timeout(deps.readMs ?? READ_MS))).length
  } catch (e) {
    const name = e instanceof Error ? e.name : 'unknown'
    if (!Object.hasOwn(READ_FAILED, name)) console.warn('[quake] a palette file could not be read:', name)
    const [message, status] = Object.hasOwn(READ_FAILED, name) ? READ_FAILED[name]! : [UNREADABLE, 503]
    throw new HttpError(message, status)
  } finally {
    // Not awaited: closing waits for the folder being opened, and one on a dead share never is (filePage.ts).
    void access.close().catch(() => undefined)
  }
}

export function handlePutPalette(payload: Payload, req: Request, deps: PutPaletteDeps = {}): Promise<Response> {
  return queryError('quake', async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const projectId = projectParam(req)
    const project = await findProject(payload, projectId)
    const id = chosenId(await readBody(req))
    if (id === null) {
      await writeQuakePalette(payload, project.id, null)
    } else {
      const found = await checkPaletteRecord(payload, project.id, id)
      if (!found.ok) throw new HttpError(...REFUSED[found.reason])
      const { sourceId, checksum } = found.doc
      if (!checksum || checksum.length > PALETTE_CHECKSUM_CHARS) throw new HttpError('that file has not been hashed yet; try again once its folder has been scanned', 409)
      // The read ends before the settings are read and written.
      if ((await bytesNow(payload, found.doc.id, deps)) !== PALETTE_LMP_BYTES) throw new HttpError(WRONG_SIZE, 409)
      await writeQuakePalette(payload, project.id, { fileRecordId: found.doc.id, sourceId, checksum })
    }
    return json(await paletteView(payload, projectId))
  })
}
