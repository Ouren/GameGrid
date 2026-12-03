/**
 * The naming check over one folder source (docs/contracts/naming-and-audits.md §3). It works on the
 * index: only .gamegrid/naming.json is ever read from disk.
 *
 * Results are derived metadata (`file-metadata`, analyzer 'naming', data `NamingData`) for files a
 * rule covers; no row means "not covered". Derived tags 'naming-error' and 'naming-warning' follow
 * them; user tag overrides are stored apart and are never touched. A row remembers what it was
 * computed from, so a pass over unchanged files writes nothing. Server only.
 */
import { sql } from '@payloadcms/db-sqlite'
import { createHash } from 'node:crypto'
import type { Payload } from 'payload'

import { getJobQueue } from '../jobs'
import { pagedRows, pause, rowReader } from '../lib/pagedRows'
import { chunked, inTransaction } from '../model/tx'
import { publishRuntimeEvent } from '../runtime/events'
import { debugLog } from '../runtime/logs'
import type { StorageAdapter } from '../storage'
import { getActiveSchema, projectSources } from './active'
import { evaluateName, type NamingProblem } from './evaluate'
import { emptySchema, type NamingSchema, type Severity } from './schema'

export const NAMING_ANALYZER = 'naming'
/**
 * Part of every stored result's key: bump it when a file's verdict can change without its schema,
 * class or path changing. 2: 1.1.1 moved wave, opus, aif, aiff, aifc and m4a into the audio class.
 */
export const NAMING_VERSION = 2
export const NAMING_TAGS = { error: 'naming-error', warning: 'naming-warning' } as const
/**
 * Files written in one transaction. Each costs a result row, a column update and sometimes a tag,
 * so this is about 500 rows: few enough that no commit holds the server up.
 */
const WRITE_BATCH = 200

export interface NamingData {
  rule: string
  status: 'pass' | 'fail'
  severity: Severity
  problems: NamingProblem[]
  parsed: Record<string, string>
  suggestion?: string
}

export interface NamingReport {
  /** Identifies the schema this pass used. */
  schemaHash: string
  /** True when every file of the source was looked at. */
  full: boolean
  checked: number
  /** Files whose stored result or tag changed. */
  updated: number
}

export const schemaHash = (schema: NamingSchema): string => createHash('sha256').update(`${NAMING_VERSION}:${JSON.stringify(schema)}`).digest('hex')

export interface PassOptions {
  signal?: AbortSignal
  /** Look at these files only, provided the schema is still `ifSchemaHash`; otherwise look at all. */
  fileIds?: readonly (string | number)[]
  ifSchemaHash?: string
  adapter?: StorageAdapter
}

/** One pass at a time per source: two at once could both create the same tag assignment. */
const G = globalThis as unknown as { __ggNamingPasses?: Map<string, Promise<unknown>> }

export function namingPass(payload: Payload, sourceId: string, opts: PassOptions = {}): Promise<NamingReport> {
  const running = (G.__ggNamingPasses ??= new Map())
  const run = (running.get(sourceId) ?? Promise.resolve()).catch(() => undefined).then(() => pass(payload, sourceId, opts))
  running.set(sourceId, run)
  return run.finally(() => {
    if (running.get(sourceId) === run) running.delete(sourceId)
  })
}

async function schemaFor(payload: Payload, sourceId: string, adapter?: StorageAdapter): Promise<NamingSchema> {
  if (!/^\d{1,15}$/.test(sourceId)) return emptySchema()
  const source = await payload.findByID({ collection: 'folder-sources', id: Number(sourceId), depth: 0, disableErrors: true })
  const project = source?.project
  if (!project) return emptySchema()
  return (await getActiveSchema(payload, typeof project === 'object' ? project.id : project, adapter)).active
}

/*
 * Everything is read as plain rows, a page at a time, with a pause between pages. The database
 * driver is synchronous: one read of 50k documents through Payload blocked every request for
 * seconds.
 */
/** Names checked between two pauses: matching, unlike reading, grows with the number of rules. */
const CHECK_SLICE = 500

type Db = { all<T>(q: unknown): Promise<T[]>; run(q: unknown): Promise<unknown> }
const reader = (payload: Payload) => rowReader(payload) as unknown as Db
const list = (values: readonly (string | number)[]) => sql.join(values.map((v) => sql`${v}`), sql`, `)

interface FileRow {
  id: number
  rel_path: string
  class: string
  status: string
  naming_status: string | null
  naming_severity: string | null
}
type Tagged = { id: number; tag: number }
type Verdict = { status: NamingData['status']; severity: Severity }

/** The source's files in id order: all of them, or only the wanted ones. */
async function* filePages(payload: Payload, sourceId: string, wanted: number[] | null): AsyncGenerator<FileRow[]> {
  const db = reader(payload)
  if (wanted) {
    for (const ids of chunked(wanted)) {
      yield await db.all<FileRow>(sql`SELECT id, rel_path, class, status, naming_status, naming_severity FROM files WHERE source_id = ${sourceId} AND id IN (${list(ids)})`)
    }
    return
  }
  // "+source_id" keeps SQLite walking the table in id order, so no page needs sorting.
  yield* pagedRows<FileRow>(
    payload,
    (after, limit) => sql`SELECT id, rel_path, class, status, naming_status, naming_severity FROM files WHERE id > ${after} AND +source_id = ${sourceId} ORDER BY id LIMIT ${limit}`,
  )
}

async function pass(payload: Payload, sourceId: string, opts: PassOptions): Promise<NamingReport> {
  const { signal } = opts
  signal?.throwIfAborted()
  const startedAt = Date.now()
  const schema = await schemaFor(payload, sourceId, opts.adapter)
  const hash = schemaHash(schema)
  const full = !opts.fileIds || opts.ifSchemaHash !== hash
  const wanted = full ? null : [...new Set((opts.fileIds ?? []).map(String))].filter((x) => /^\d{1,15}$/.test(x)).map(Number)

  const db = reader(payload)
  const tagged = new Map<string, Tagged[]>()
  const removals: string[] = []
  const writes: { id: string; key: string; data: NamingData }[] = []
  /** file id -> the one tag it should carry, or null */
  const tagFor = new Map<string, keyof typeof NAMING_TAGS | null>()
  /** file id -> what its two naming columns should now say */
  const columns = new Map<string, Verdict | null>()
  let checked = 0
  for await (const files of filePages(payload, sourceId, wanted)) {
    signal?.throwIfAborted()
    checked += files.length
    // This page's stored results and tags only; both lookups are indexed.
    const stored = await db.all<{ file_record_id: string; checksum: string; data: string | null }>(
      sql`SELECT file_record_id, checksum, data FROM file_metadata WHERE file_record_id IN (${list(files.map((f) => String(f.id)))}) AND analyzer = ${NAMING_ANALYZER}`,
    )
    const rows = new Map(stored.map((r) => [r.file_record_id, r]))
    const assigned = await db.all<{ id: number; tag_id: number; target_key: string }>(
      sql`SELECT id, tag_id, target_key FROM tag_assignments WHERE target_key IN (${list(files.map((f) => `files:${f.id}`))}) AND analyzer = ${NAMING_ANALYZER}`,
    )
    for (const a of assigned) {
      const key = a.target_key.slice('files:'.length)
      const entry = { id: a.id, tag: a.tag_id }
      const have = tagged.get(key)
      if (have) have.push(entry)
      else tagged.set(key, [entry])
    }
    await pause()
    for (const [index, file] of files.entries()) {
      if (index && index % CHECK_SLICE === 0) {
        await pause()
        signal?.throwIfAborted()
      }
      const id = String(file.id)
      const row = rows.get(id)
      let data: NamingData | null = null
      if (file.status !== 'missing' && schema.rules.length) {
        const key = createHash('sha1').update(`${hash}\0${file.class}\0${file.rel_path}`).digest('hex')
        if (row && row.checksum === key && row.data) data = JSON.parse(row.data) as NamingData
        else {
          const r = evaluateName(file.rel_path, file.class, schema)
          if (r.status !== 'not-covered') {
            data = {
              rule: r.ruleId!,
              status: r.status,
              severity: r.severity!,
              problems: r.problems,
              parsed: r.parsed,
              ...(r.suggestion ? { suggestion: r.suggestion } : {}),
            }
            writes.push({ id, key, data })
          }
        }
      }
      if (!data && row) removals.push(id)
      // Compared with the file itself, so columns that have drifted from the result are repaired.
      if (file.naming_status !== (data?.status ?? null) || file.naming_severity !== (data?.severity ?? null)) {
        columns.set(id, data ? { status: data.status, severity: data.severity } : null)
      }
      tagFor.set(id, data?.status === 'fail' && data.severity !== 'info' ? data.severity : null)
    }
    await pause()
  }
  // Results whose file record no longer belongs to this source's index are left to their own source.

  await pause()
  const updated = await writeAll(payload, removals, writes, columns, await tagChanges(payload, tagFor, tagged), signal)

  debugLog('naming', `source ${sourceId}: ${full ? 'full' : 'changed-files'} pass over ${checked} files, ${updated.size} updated, ${Date.now() - startedAt} ms`)
  return { schemaHash: hash, full, checked, updated: updated.size }
}

/** One transaction, with its connection for plain SQL. */
const sqlTransaction = (payload: Payload, fn: (db: Db) => Promise<void>) =>
  inTransaction(payload, async (req) => {
    const sessions = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions
    await fn(sessions[String(await req.transactionID)].db)
  })

type TagChange = { add: number | null; remove: number[] }
type ResultWrite = { id: string; key: string; data: NamingData }

/**
 * Writes everything that changed, a batch of files at a time. Each batch is one transaction, so a
 * file's stored result, its two naming columns and its tag never disagree. Plain SQL: rows and
 * tags one by one through Payload took most of a first pass. Returns the ids of the files written.
 */
async function writeAll(
  payload: Payload,
  removals: string[],
  writes: ResultWrite[],
  columns: Map<string, Verdict | null>,
  tags: Map<string, TagChange>,
  signal?: AbortSignal,
): Promise<Set<string>> {
  await pause()
  const results = new Map<string, ResultWrite | null>(removals.map((id) => [id, null]))
  for (const w of writes) results.set(w.id, w)
  await pause()
  const files = new Set([...results.keys(), ...columns.keys(), ...tags.keys()])
  const now = new Date().toISOString()
  await pause()
  for (const batch of chunked([...files], WRITE_BATCH)) {
    signal?.throwIfAborted()
    await pause()
    await sqlTransaction(payload, async (db) => {
      await writeResults(db, batch.filter((id) => results.has(id)), results, now)
      await writeColumns(db, batch.filter((id) => columns.has(id)), columns)
      await writeTags(db, batch.flatMap((id) => (tags.has(id) ? [{ file: id, ...tags.get(id)! }] : [])), now)
    })
  }
  return files
}

async function writeResults(db: Db, ids: string[], results: Map<string, ResultWrite | null>, now: string): Promise<void> {
  if (!ids.length) return
  await db.run(sql`DELETE FROM file_metadata WHERE analyzer = ${NAMING_ANALYZER} AND file_record_id IN (${list(ids)})`)
  const inserts = ids.flatMap((id) => results.get(id) ?? [])
  if (!inserts.length) return
  const values = sql.join(
    inserts.map((w) => sql`(${w.id}, ${NAMING_ANALYZER}, ${NAMING_VERSION}, ${w.key}, ${JSON.stringify(w.data)}, ${now})`),
    sql`, `,
  )
  await db.run(sql`INSERT INTO file_metadata (file_record_id, analyzer, analyzer_version, checksum, data, analyzed_at) VALUES ${values}`)
}

/** One update per distinct verdict, of which there are only a handful. */
async function writeColumns(db: Db, ids: string[], columns: Map<string, Verdict | null>): Promise<void> {
  const groups = new Map<string, { verdict: Verdict | null; ids: number[] }>()
  for (const id of ids) {
    const verdict = columns.get(id)!
    const key = verdict ? `${verdict.status} ${verdict.severity}` : ''
    const group = groups.get(key) ?? groups.set(key, { verdict, ids: [] }).get(key)!
    group.ids.push(Number(id))
  }
  for (const { verdict, ids: same } of groups.values()) {
    await db.run(sql`UPDATE files SET naming_status = ${verdict?.status ?? null}, naming_severity = ${verdict?.severity ?? null} WHERE id IN (${list(same)})`)
  }
}

/** What it takes to bring the derived tags in step. Overrides live elsewhere and are left alone. */
async function tagChanges(payload: Payload, tagFor: Map<string, keyof typeof NAMING_TAGS | null>, tagged: Map<string, Tagged[]>): Promise<Map<string, TagChange>> {
  const changes = new Map<string, TagChange>()
  if (![...tagFor.values()].some(Boolean) && !tagged.size) return changes
  const tagIds = new Map<string, number>()
  for (const [severity, name] of Object.entries(NAMING_TAGS)) {
    const found = await payload.find({ collection: 'tags', where: { name: { equals: name } }, limit: 1, depth: 0 })
    const doc = found.docs[0] ?? (await payload.create({ collection: 'tags', data: { name, scope: 'global' }, depth: 0 }))
    tagIds.set(severity, Number(doc.id))
  }
  await pause()
  for (const [file, severity] of tagFor) {
    const want = severity ? tagIds.get(severity)! : null
    const have = tagged.get(file) ?? []
    const keep = have.find((h) => h.tag === want)
    const remove = have.filter((h) => h !== keep).map((h) => h.id)
    if (remove.length || (want !== null && !keep)) changes.set(file, { add: keep ? null : want, remove })
  }
  return changes
}

/**
 * The tag rows are the ones src/model/tags.ts would create through Payload: an assignment, and a
 * relationship row naming the file.
 */
async function writeTags(db: Db, changes: ({ file: string } & TagChange)[], now: string): Promise<void> {
  const remove = changes.flatMap((c) => c.remove)
  if (remove.length) {
    await db.run(sql`DELETE FROM tag_assignments_rels WHERE parent_id IN (${list(remove)})`)
    await db.run(sql`DELETE FROM tag_assignments WHERE id IN (${list(remove)})`)
  }
  const adds = changes.filter((c) => c.add !== null)
  if (!adds.length) return
  const values = sql.join(
    adds.map((c) => sql`(${c.add}, ${`files:${c.file}`}, ${NAMING_ANALYZER}, ${now})`),
    sql`, `,
  )
  const made = await db.all<{ id: number; target_key: string }>(
    sql`INSERT INTO tag_assignments (tag_id, target_key, analyzer, analyzed_at) VALUES ${values} RETURNING id, target_key`,
  )
  const links = sql.join(
    made.map((m) => sql`(${m.id}, 'target', ${Number(m.target_key.slice('files:'.length))})`),
    sql`, `,
  )
  await db.run(sql`INSERT INTO tag_assignments_rels (parent_id, path, files_id) VALUES ${links}`)
}

/** Announces changed results so open pages and the naming filter refetch. */
export function announceNaming(sourceId: string, report: NamingReport): void {
  if (report.updated) publishRuntimeEvent({ name: 'fileChanged', data: { sourceId, overflow: true, count: report.updated } })
}

/**
 * After a schema change: re-checks every file of the project's sources as background jobs. They wait
 * while the user is busy. Resolves once they are queued; `done` settles when they have run.
 * (An object, because an async function cannot return a promise without waiting for it.)
 */
export async function requestNamingPass(payload: Payload, projectId: string | number): Promise<{ done: Promise<unknown> }> {
  const sources = await projectSources(payload, projectId)
  const stamp = Date.now()
  const handles = sources.map((s) => {
    const id = String(s.id)
    // A key of its own: a pass already running may have read the old schema.
    return getJobQueue().enqueue('audit', { key: `naming:${id}:${stamp}`, priority: 2 }, async ({ signal }) => announceNaming(id, await namingPass(payload, id, { signal })))
  })
  return { done: Promise.allSettled(handles.map((h) => h.promise)) }
}
