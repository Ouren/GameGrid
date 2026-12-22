/**
 * "Accepted" findings. A waiver names an audit, a code and a file, and remembers what the file
 * contained: it hides that finding until the file changes.
 */
import type { Payload, Where } from 'payload'

import { chunked } from '../model/tx'
import { findProject, projectSources } from '../naming/active'
import { findAuditMeta } from './meta'

export const MAX_REASON = 200

export class WaiverError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
    this.name = 'WaiverError'
  }
}

/** What "unchanged" means: the checksum, or size and time for a file that has none. */
export const fingerprint = (f: { checksum?: string | null; size: number; mtimeMs: number }): string => f.checksum || `${f.size}:${f.mtimeMs}`

export interface WaiverKey {
  auditId: string
  code: string
  fileId: string | number
}

function parseKey(input: unknown): { auditId: string; code: string; fileId: string } {
  const i = (input ?? {}) as Record<string, unknown>
  if (typeof i.auditId !== 'string' || !findAuditMeta(i.auditId)) throw new WaiverError('unknown audit')
  if (typeof i.code !== 'string' || !/^[a-z0-9-]{1,64}$/.test(i.code)) throw new WaiverError('a finding code is required')
  if (!/^\d{1,15}$/.test(String(i.fileId))) throw new WaiverError('only a finding about a file can be waived')
  return { auditId: i.auditId, code: i.code, fileId: String(i.fileId) }
}

const whereKey = (k: { auditId: string; code: string; fileId: string }): Where => ({
  and: [{ auditId: { equals: k.auditId } }, { code: { equals: k.code } }, { fileId: { equals: k.fileId } }],
})

export async function addWaiver(payload: Payload, input: unknown): Promise<{ id: number }> {
  const key = parseKey(input)
  const reason = (input as { reason?: unknown }).reason
  const text = typeof reason === 'string' ? reason.trim() : ''
  if (!text || text.length > MAX_REASON) throw new WaiverError(`give a reason of 1 to ${MAX_REASON} characters`)
  const file = await payload.findByID({ collection: 'files', id: Number(key.fileId), depth: 0, disableErrors: true })
  if (!file) throw new WaiverError('no such file', 404)
  const data = { ...key, checksum: fingerprint(file), reason: text, at: new Date().toISOString() }
  const existing = (await payload.find({ collection: 'audit-waivers', where: whereKey(key), limit: 1, depth: 0 })).docs[0]
  const doc = existing
    ? await payload.update({ collection: 'audit-waivers', id: existing.id, data, depth: 0 })
    : await payload.create({ collection: 'audit-waivers', data, depth: 0 })
  return { id: Number(doc.id) }
}

export async function removeWaiver(payload: Payload, input: unknown): Promise<{ removed: number }> {
  const key = parseKey(input)
  const gone = await payload.delete({ collection: 'audit-waivers', where: whereKey(key), depth: 0 })
  return { removed: gone.docs.length }
}

export const WAIVER_PAGE_SIZE = 100

export interface WaiverEntry {
  id: number
  auditId: string
  code: string
  fileId: number
  sourceId: string
  /** Where the file is now, relative to its source root. */
  path: string
  reason: string
  /** ISO time, UTC. */
  at: string
  /** False once the file has changed: the finding shows again, though the waiver is still stored. */
  active: boolean
}
export interface WaiverPage {
  waivers: WaiverEntry[]
  nextCursor: string | null
}

/**
 * A project's waivers, newest first. A waiver belongs to the project its file is in. The cursor
 * names a place in the order, not a row, so removing waivers between pages skips nothing.
 */
export async function listWaivers(payload: Payload, projectId: string | number, opts: { auditId?: string | null; cursor?: string | null } = {}): Promise<WaiverPage> {
  await findProject(payload, projectId)
  if (opts.auditId && !findAuditMeta(opts.auditId)) throw new WaiverError('unknown audit')
  let after: { at: string; id: number } | null = null
  if (opts.cursor) {
    const m = /^([0-9TZ:.+-]{10,40})_(\d{1,15})$/.exec(opts.cursor)
    if (!m) throw new WaiverError('cursor is not valid')
    after = { at: m[1], id: Number(m[2]) }
  }

  const sources = new Set((await projectSources(payload, projectId)).map((s) => String(s.id)))
  const stored = (
    await payload.find({
      collection: 'audit-waivers',
      ...(opts.auditId ? { where: { auditId: { equals: opts.auditId } } } : {}),
      limit: 0,
      pagination: false,
      depth: 0,
    })
  ).docs
  const ordered = stored
    .map((w) => ({ ...w, id: Number(w.id) }))
    .sort((a, b) => (a.at !== b.at ? (a.at < b.at ? 1 : -1) : b.id - a.id))
    .filter((w) => !after || w.at < after.at || (w.at === after.at && w.id < after.id))

  const out: WaiverEntry[] = []
  let more = false
  for (const batch of chunked(ordered)) {
    const files = await payload.find({
      collection: 'files',
      where: { id: { in: batch.map((w) => Number(w.fileId)) } },
      select: { sourceId: true, relPath: true, checksum: true, size: true, mtimeMs: true },
      limit: 0,
      pagination: false,
      depth: 0,
    })
    const byId = new Map(files.docs.map((f) => [String(f.id), f]))
    for (const w of batch) {
      const file = byId.get(w.fileId)
      if (!file || !sources.has(file.sourceId!)) continue
      if (out.length === WAIVER_PAGE_SIZE) {
        more = true
        break
      }
      out.push({
        id: w.id,
        auditId: w.auditId,
        code: w.code,
        fileId: Number(w.fileId),
        sourceId: file.sourceId!,
        path: file.relPath!,
        reason: w.reason,
        at: w.at,
        active: fingerprint({ checksum: file.checksum, size: file.size!, mtimeMs: file.mtimeMs! }) === w.checksum,
      })
    }
    if (more) break
  }
  const last = out[out.length - 1]
  return { waivers: out, nextCursor: more ? `${last.at}_${last.id}` : null }
}

export async function removeWaiverById(payload: Payload, id: string): Promise<{ removed: number }> {
  if (!/^\d{1,15}$/.test(id)) throw new WaiverError('no such waiver', 404)
  const gone = await payload.delete({ collection: 'audit-waivers', where: { id: { equals: Number(id) } }, depth: 0 })
  if (!gone.docs.length) throw new WaiverError('no such waiver', 404)
  return { removed: gone.docs.length }
}

/** `code\0fileId` -> the fingerprint that was waived. */
export async function waiversFor(payload: Payload, auditId: string): Promise<Map<string, string>> {
  const found = await payload.find({ collection: 'audit-waivers', where: { auditId: { equals: auditId } }, limit: 0, pagination: false, depth: 0 })
  return new Map(found.docs.map((w) => [`${w.code}\0${w.fileId}`, w.checksum]))
}
