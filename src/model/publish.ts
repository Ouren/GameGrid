/**
 * Published outputs (contract §4): which file of which version was published, when and by whom,
 * and the checksum it had then, so the browser can warn when the file has changed since.
 * Publish records are never deleted.
 */
import type { Payload } from 'payload'

import { MAX_NOTE_LENGTH } from '../collections/Review'
import { chunked, inTransaction } from './tx'

export class PublishError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PublishError'
  }
}

export interface PublishInput {
  versionId: string | number
  fileId: string | number
  note?: string | null
  profileId?: string | number | null
}

interface FileIdentity {
  id: number | string
  sourceId: string
  identityKey: string
}

/**
 * Two records are the same file when they are the same record, or sit at the same place in the
 * same folder source (sourceId + identityKey). Never by name: two chair.fbx in different folders
 * are different files and must not replace each other.
 */
const sameIdentity = (a: FileIdentity, b: FileIdentity): boolean =>
  String(a.id) === String(b.id) || (a.sourceId === b.sourceId && a.identityKey === b.identityKey)

const idOf = (v: unknown): string => String(v && typeof v === 'object' ? (v as { id: string | number }).id : v)

/**
 * Publishes one file of one version. The file must belong to the version, be present on disk and
 * have a checksum. A current publish of a file with the same name in the same version is
 * superseded: its row becomes 'superseded' and the new row points at it. One transaction.
 */
export async function publishFile(payload: Payload, input: PublishInput): Promise<{ id: number | string; supersedes?: number | string }> {
  const note = (input.note ?? '').trim()
  if (note.length > MAX_NOTE_LENGTH) throw new PublishError(`a note can be at most ${MAX_NOTE_LENGTH} characters`)

  return inTransaction(payload, async (req) => {
    let version
    try {
      version = await payload.findByID({ collection: 'versions', id: input.versionId, depth: 0, req })
    } catch {
      throw new PublishError('no such version')
    }
    let file
    try {
      file = await payload.findByID({ collection: 'files', id: input.fileId, depth: 0, req })
    } catch {
      throw new PublishError('no such file')
    }
    if (!(version.files ?? []).some((f) => idOf(f) === String(file.id))) throw new PublishError('that file is not part of this version')
    if (file.status !== 'present') throw new PublishError('that file is not present on disk')
    if (!file.checksum) throw new PublishError('that file has not been hashed yet')

    // Current publishes of this version, to find the one this replaces (the same file: the same record, or the same place in the same folder source).
    const current = (
      await payload.find({
        collection: 'publishes',
        where: { and: [{ version: { equals: version.id } }, { status: { equals: 'current' } }] },
        sort: '-id',
        limit: 0,
        pagination: false,
        depth: 1,
        req,
      })
    ).docs
    const replaced = current.filter((p) => typeof p.file === 'object' && p.file && sameIdentity(p.file as FileIdentity, file))

    const created = await payload.create({
      collection: 'publishes',
      data: {
        version: version.id,
        file: file.id,
        note: note || undefined,
        profile: input.profileId != null ? Number(input.profileId) : undefined,
        publishedAt: new Date().toISOString(),
        checksumAtPublish: file.checksum,
        supersedes: replaced[0]?.id,
        status: 'current',
      },
      req,
      depth: 0,
    })
    for (const p of replaced) await payload.update({ collection: 'publishes', id: p.id, data: { status: 'superseded' }, req, depth: 0 })
    return { id: created.id, ...(replaced[0] ? { supersedes: replaced[0].id } : {}) }
  })
}

export interface PublishState {
  published: boolean
  /** Id of the current publish record. */
  current?: number | string
  /** The file's checksum differs from what was published, or the file is missing now. */
  changedSincePublish: boolean
}

/**
 * Publish state for many files at once. Every requested id has an entry (keyed by String(id)).
 * Queries per call: two per chunk of 400 files. A file published in several versions uses its
 * newest current publish.
 */
export async function getPublishState(payload: Payload, fileIds: readonly (string | number)[]): Promise<Map<string, PublishState>> {
  const out = new Map<string, PublishState>(fileIds.map((id) => [String(id), { published: false, changedSincePublish: false }]))
  for (const part of chunked([...out.keys()])) {
    const pubs = (
      await payload.find({
        collection: 'publishes',
        where: { and: [{ file: { in: part } }, { status: { equals: 'current' } }] },
        sort: '-id',
        limit: 0,
        pagination: false,
        depth: 0,
      })
    ).docs
    if (!pubs.length) continue
    const newest = new Map<string, (typeof pubs)[number]>()
    for (const p of pubs) {
      const k = idOf(p.file)
      if (!newest.has(k)) newest.set(k, p) // sorted newest first
    }
    const files = (
      await payload.find({ collection: 'files', where: { id: { in: [...newest.keys()] } }, limit: 0, pagination: false, depth: 0 })
    ).docs
    const byId = new Map(files.map((f) => [String(f.id), f]))
    for (const [k, p] of newest) {
      const f = byId.get(k)
      const changed = !f || f.status !== 'present' || f.checksum !== p.checksumAtPublish
      out.set(k, { published: true, current: p.id, changedSincePublish: changed })
    }
  }
  return out
}

/** Publish history of a version, newest first (all rows, including superseded ones). */
export async function publishHistory(payload: Payload, versionId: string | number) {
  return (
    await payload.find({ collection: 'publishes', where: { version: { equals: versionId } }, sort: '-id', limit: 0, pagination: false, depth: 0 })
  ).docs
}

/**
 * Publish state of every file that has a current publish, without asking about files one by one:
 * one query for the current publishes, then the checksums of just those files. Files that were
 * never published are simply absent (treat them as not published). Same rule as getPublishState.
 */
export async function publishStateAll(payload: Payload): Promise<Map<string, PublishState>> {
  const pubs = (
    await payload.find({
      collection: 'publishes',
      where: { status: { equals: 'current' } },
      select: { file: true, checksumAtPublish: true },
      sort: '-id',
      limit: 0,
      pagination: false,
      depth: 0,
    })
  ).docs
  const newest = new Map<string, (typeof pubs)[number]>()
  for (const p of pubs) {
    const k = idOf(p.file)
    if (!newest.has(k)) newest.set(k, p)
  }
  const out = new Map<string, PublishState>()
  for (const part of chunked([...newest.keys()])) {
    const files = (
      await payload.find({ collection: 'files', where: { id: { in: part } }, select: { checksum: true, status: true }, limit: 0, pagination: false, depth: 0 })
    ).docs
    const byId = new Map(files.map((f) => [String(f.id), f]))
    for (const k of part) {
      const p = newest.get(k)!
      const f = byId.get(k)
      out.set(k, { published: true, current: p.id, changedSincePublish: !f || f.status !== 'present' || f.checksum !== p.checksumAtPublish })
    }
  }
  return out
}
