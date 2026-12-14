/**
 * Naming on a real index, the repo schema file, and the audit framework with its four first audits
 * (docs/contracts/naming-and-audits.md §3-§7).
 */
import { sql } from '@payloadcms/db-sqlite'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Payload } from 'payload'

import { duplicatesAudit } from '@/audits/duplicates'
import { csvCell, exportRun } from '@/audits/export'
import { handleExport, handleListAudits, handleListWaivers, handleRemoveWaiver, handleRun, handleStartAudit, handleWaiver } from '@/audits/http'
import { DEFAULT_LIMITS, largeFilesAudit } from '@/audits/largeFiles'
import { AUDIT_META } from '@/audits/meta'
import { portabilityAudit } from '@/audits/portability'
import { projectMovesSettled } from '@/audits/projectMove'
import { AUDITS } from '@/audits/registry'
import { KEEP_RUNS, listAudits, runAfterScan, runPage, startAudit } from '@/audits/run'
import type { Audit, AuditContext, AuditFile, Finding } from '@/audits/types'
import { deleteRuns } from '@/audits/store'
import { addWaiver, listWaivers, WAIVER_PAGE_SIZE } from '@/audits/waivers'
import { createIndexer, type Indexer } from '@/indexer'
import { applyDerivedTags, effectiveTags, setTagOverride } from '@/model/tags'
import { getActiveSchema } from '@/naming/active'
import { handleGetSchema, handlePreview, handlePropose, handlePutSchema, previewRule } from '@/naming/http'
import { namingFactsAll, namingFactsFor } from '@/naming/facts'
import { namingPass } from '@/naming/pass'
import { filterFiles, type FilterGroup } from '@/model/filters'
import { localAdapter, currentOs } from '@/storage'
import { MAX_REPO_CONFIG_BYTES, readRepoNaming } from '@/storage/projectConfig'

import { bootPayload, findRec, makeEnv, mv, rm, waitFor, write } from '../helpers/indexMatchesDisk'
import { perfBudget } from '../helpers/perfBudget'

let payload: Payload
let close: () => Promise<void>
beforeAll(async () => {
  ;({ payload, close } = await bootPayload())
})
afterAll(async () => {
  await close?.()
})

const rule = { id: 'textures', scope: { folders: ['Art/**'], extensions: ['png'] }, pattern: 'T_{asset:pascal}.{ext:png}', severity: 'error' }
const appSchema = { schema: 1, rules: [rule] }

const BASE = 'http://127.0.0.1:3000'
const get = (qs = '') => new Request(`${BASE}/x${qs}`)
const send = (method: string, body: unknown, qs = '', origin: string | null = BASE) =>
  new Request(`${BASE}/x${qs}`, { method, body: JSON.stringify(body), headers: { host: '127.0.0.1:3000', ...(origin ? { origin } : {}) } })

interface Fixture {
  env: ReturnType<typeof makeEnv>
  projectId: number
  sourceId: string
  indexer: Indexer
  scan: () => Promise<unknown>
}
const fixtures: Fixture[] = []
afterAll(async () => {
  for (const f of fixtures) {
    await f.indexer.stop()
    f.env.cleanup()
  }
})

async function project(name: string, files: Record<string, Buffer | string>, settings: Record<string, unknown> = { naming: appSchema }): Promise<Fixture> {
  const env = makeEnv(name)
  for (const [rel, content] of Object.entries(files)) write(env.root, rel, Buffer.from(content))
  const p = await payload.create({ collection: 'projects', data: { name: `${name}-${Date.now()}`, settings } })
  const doc = await payload.create({ collection: 'folder-sources', data: { name, project: p.id, mappings: { [currentOs()]: env.root }, caseSensitive: 'auto' } })
  const sourceId = String(doc.id)
  const indexer = createIndexer({ payload, adapter: localAdapter, source: { ...env.source, id: sourceId }, watchMode: 'off' })
  await indexer.reconcile()
  const f = { env, projectId: Number(p.id), sourceId, indexer, scan: () => indexer.reconcile() }
  fixtures.push(f)
  return f
}

const idOf = async (f: Fixture, rel: string) => Number((await findRec(payload, f.sourceId, rel))!.id)
const tagsOf = async (f: Fixture, rel: string) => (await effectiveTags(payload, { relationTo: 'files', value: await idOf(f, rel) })).map((t) => t.name)
const metaOf = async (f: Fixture, rel: string) =>
  (await payload.find({ collection: 'file-metadata', where: { and: [{ fileRecordId: { equals: String(await idOf(f, rel)) } }, { analyzer: { equals: 'naming' } }] }, depth: 0 })).docs[0]?.data

describe('the naming pass', () => {
  it('stores results for covered files, tags failures, and writes nothing the second time', async () => {
    const f = await project('np', { 'Art/T_Rock.png': 'a', 'Art/t_tree.png': 'b', 'Other/readme.txt': 'c' })
    const first = await namingPass(payload, f.sourceId)
    expect(first).toMatchObject({ full: true, checked: 3, updated: 2 })
    expect(await metaOf(f, 'Art/T_Rock.png')).toEqual({ rule: 'textures', status: 'pass', severity: 'error', problems: [], parsed: { asset: 'Rock', ext: 'png' } })
    expect(await metaOf(f, 'Art/t_tree.png')).toMatchObject({ status: 'fail', suggestion: 'T_Tree.png' })
    expect(await metaOf(f, 'Other/readme.txt')).toBeUndefined()
    expect(await tagsOf(f, 'Art/t_tree.png')).toEqual(['naming-error'])
    expect(await tagsOf(f, 'Art/T_Rock.png')).toEqual([])
    const fail = { status: 'fail', severity: 'error' }
    expect((await namingFactsAll(payload)).get(String(await idOf(f, 'Art/t_tree.png')))).toEqual(fail)
    const ids = await Promise.all(['Art/t_tree.png', 'Art/T_Rock.png', 'Other/readme.txt'].map((r) => idOf(f, r)))
    // Many ids, to cross a chunk boundary.
    const some = await namingFactsFor(payload, [...Array.from({ length: 900 }, (_, i) => 10_000_000 + i), ...ids])
    expect([...some].sort()).toEqual([[String(ids[0]), fail], [String(ids[1]), { status: 'pass', severity: 'error' }]].sort())
    expect((await namingFactsFor(payload, [])).size).toBe(0)

    // The filter, with both ways of loading the facts.
    const files = (await payload.find({ collection: 'files', where: { sourceId: { equals: f.sourceId } }, sort: 'relPath', limit: 0, pagination: false, depth: 0 })).docs
    const cases: [FilterGroup['clauses'][number]['op'], string, string[]][] = [
      ['is', 'fail', ['Art/t_tree.png']],
      ['is', 'error', ['Art/t_tree.png']],
      ['is', 'warning', []],
      ['is', 'pass', ['Art/T_Rock.png']],
      ['is', 'not-covered', ['Other/readme.txt']],
      ['is-not', 'fail', ['Art/T_Rock.png', 'Other/readme.txt']],
    ]
    for (const strategy of ['batched', 'bulk'] as const) {
      for (const [op, value, expected] of cases) {
        const got = await filterFiles(payload, files, { mode: 'all', clauses: [{ field: 'naming', op, value }] }, { strategy })
        expect(got.map((x) => x.relPath).sort(), `${strategy} ${op} ${value}`).toEqual([...expected].sort())
      }
    }
    expect((await namingPass(payload, f.sourceId)).updated).toBe(0)

    // The two columns the filters read follow the result, and are repaired if they drift, even
    // through the indexer's own updates of the record.
    const columnsOf = async (rel: string) => {
      const r = (await findRec(payload, f.sourceId, rel)) as unknown as { namingStatus?: string | null; namingSeverity?: string | null }
      return [r.namingStatus ?? null, r.namingSeverity ?? null]
    }
    expect(await columnsOf('Art/t_tree.png')).toEqual(['fail', 'error'])
    expect(await columnsOf('Art/T_Rock.png')).toEqual(['pass', 'error'])
    expect(await columnsOf('Other/readme.txt')).toEqual([null, null])
    const rockId = await idOf(f, 'Art/T_Rock.png')
    await payload.update({ collection: 'files', id: rockId, data: { lastSeenAt: 'touched' } })
    expect(await columnsOf('Art/T_Rock.png')).toEqual(['pass', 'error'])
    await payload.update({ collection: 'files', id: rockId, data: { namingStatus: 'fail', namingSeverity: null } })
    expect((await namingPass(payload, f.sourceId)).updated).toBe(1)
    expect(await columnsOf('Art/T_Rock.png')).toEqual(['pass', 'error'])

    // The user's override wins and survives another pass.
    const target = { relationTo: 'files' as const, value: await idOf(f, 'Art/t_tree.png') }
    await setTagOverride(payload, target, 'naming-error', 'remove')
    await namingPass(payload, f.sourceId)
    expect(await tagsOf(f, 'Art/t_tree.png')).toEqual([])
    await setTagOverride(payload, target, 'naming-error', null)

    // A rename fixes it: only that file is looked at.
    const treeId = await idOf(f, 'Art/t_tree.png')
    mv(f.env.root, 'Art/t_tree.png', 'Art/T_Tree.png')
    await f.scan()
    const next = await namingPass(payload, f.sourceId, { fileIds: [treeId], ifSchemaHash: first.schemaHash })
    expect(next).toMatchObject({ full: false, checked: 1, updated: 1 })
    expect(await metaOf(f, 'Art/T_Tree.png')).toMatchObject({ status: 'pass' })
    expect(await tagsOf(f, 'Art/T_Tree.png')).toEqual([])

    rm(f.env.root, 'Art/T_Rock.png')
    await f.scan()
    await namingPass(payload, f.sourceId)
    expect(await metaOf(f, 'Art/T_Rock.png'), 'a missing file keeps no result').toBeUndefined()
  }, 60_000)

  it('looks at every file again when the repo file appears, which then wins', async () => {
    const f = await project('np-repo', { 'Art/T_Rock.png': 'a' })
    const first = await namingPass(payload, f.sourceId)
    write(f.env.root, '.gamegrid/naming.json', Buffer.from(JSON.stringify({ schema: 1, rules: [{ ...rule, pattern: 'X_{asset:pascal}.{ext:png}', severity: 'warning' }] })))
    await f.scan()
    const next = await namingPass(payload, f.sourceId, { fileIds: [], ifSchemaHash: first.schemaHash })
    expect(next).toMatchObject({ full: true })
    expect(await metaOf(f, 'Art/T_Rock.png')).toMatchObject({ status: 'fail', severity: 'warning' })
    expect(await tagsOf(f, 'Art/T_Rock.png')).toEqual(['naming-warning'])
    expect(await getActiveSchema(payload, f.projectId)).toMatchObject({ source: 'repo', appSchema: { rules: [{ pattern: rule.pattern }] } })
  }, 60_000)
})

describe('the tag rows the naming pass writes', () => {
  it('are the same as the ones the tag model writes through Payload, and are cleared cleanly', async () => {
    const f = await project('tagrows', { 'Art/t_tree.png': 'a', 'Art/T_Rock.png': 'b' })
    await namingPass(payload, f.sourceId)
    const [bad, good] = [await idOf(f, 'Art/t_tree.png'), await idOf(f, 'Art/T_Rock.png')]
    await applyDerivedTags(payload, { relationTo: 'files', value: good }, 'by-model', ['naming-error'])

    const db = (payload.db as unknown as { drizzle: { all(q: unknown): Promise<Record<string, unknown>[]> } }).drizzle
    const rowsFor = async (fileId: number) => {
      const [row] = await db.all(sql`SELECT * FROM tag_assignments WHERE target_key = ${`files:${fileId}`}`)
      const rels = await db.all(sql`SELECT * FROM tag_assignments_rels WHERE parent_id = ${row.id as number}`)
      return { row, rels }
    }
    const [mine, theirs] = [await rowsFor(bad), await rowsFor(good)]
    const shape = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === null ? 'null' : typeof v]))
    expect(shape(mine.row)).toEqual(shape(theirs.row))
    expect(mine.rels).toHaveLength(1)
    expect(shape(mine.rels[0])).toEqual(shape(theirs.rels[0]))
    expect(mine.rels[0]).toMatchObject({ path: 'target', files_id: bad })

    // Payload reads the row like any other, relationship included.
    const read = await payload.find({ collection: 'tag-assignments', where: { targetKey: { equals: `files:${bad}` } }, depth: 1 })
    expect(read.docs[0]).toMatchObject({ analyzer: 'naming', tag: { name: 'naming-error' }, target: { relationTo: 'files', value: { id: bad } } })

    mv(f.env.root, 'Art/t_tree.png', 'Art/T_Tree.png')
    await f.scan()
    await namingPass(payload, f.sourceId)
    expect(await db.all(sql`SELECT id FROM tag_assignments WHERE target_key = ${`files:${bad}`}`)).toEqual([])
    expect(await db.all(sql`SELECT id FROM tag_assignments_rels WHERE parent_id = ${mine.row.id as number}`)).toEqual([])
  }, 60_000)
})

describe('readRepoNaming', () => {
  const read = async (root: string) => {
    const mounted = await localAdapter.mount({ id: 'x', name: 'x', caseSensitive: 'auto', mappings: { [currentOs()]: root } })
    try {
      return await readRepoNaming(mounted)
    } finally {
      await mounted.unmount()
    }
  }

  it('reads only a real, small, valid JSON file', async () => {
    const env = makeEnv('cfg')
    try {
      expect(await read(env.root)).toEqual({ status: 'absent' })
      write(env.root, '.gamegrid/naming.json', Buffer.from('\uFEFF{"schema":1,"rules":[]}'))
      expect(await read(env.root)).toEqual({ status: 'ok', json: { schema: 1, rules: [] } })
      for (const [content, says] of [
        [Buffer.from('{"secret-ish content'), 'not valid JSON'],
        [Buffer.from([0xff, 0xfe, 0x00]), 'not UTF-8'],
        [Buffer.alloc(MAX_REPO_CONFIG_BYTES + 1, 32), 'larger than 256 KiB'],
      ] as const) {
        write(env.root, '.gamegrid/naming.json', content)
        const got = await read(env.root)
        expect(got).toMatchObject({ status: 'invalid', error: expect.stringContaining(says) })
        expect(JSON.stringify(got)).not.toContain('secret-ish')
        expect(JSON.stringify(got)).not.toContain(path.basename(env.root))
      }
    } finally {
      env.cleanup()
    }
  })

  it('does not follow a .gamegrid folder that is a link, even to a folder inside the root', async () => {
    const env = makeEnv('cfg-link')
    try {
      mkdirSync(path.join(env.root, 'real'))
      writeFileSync(path.join(env.root, 'real', 'naming.json'), '{"schema":1,"rules":[]}')
      symlinkSync(path.join(env.root, 'real'), path.join(env.root, '.gamegrid'), 'junction')
      expect(await read(env.root)).toMatchObject({ status: 'invalid', error: expect.stringContaining('link') })
    } finally {
      env.cleanup()
    }
  })

  it('falls back to the app schema and says why when the repo file is not a schema', async () => {
    const f = await project('cfg-bad', { 'Art/T_Rock.png': 'a', '.gamegrid/naming.json': '{"schema":2,"rules":[]}' })
    const got = await getActiveSchema(payload, f.projectId)
    expect(got).toMatchObject({ source: 'app', active: { rules: [{ id: 'textures' }] } })
    expect(got.repoError).toContain('not a valid schema')
  })
})

describe('naming routes', () => {
  it('reads, saves and refuses', async () => {
    const f = await project('routes', { 'Art/T_Rock.png': 'a', 'Art/t_tree.png': 'b' }, { other: 1 })
    const q = `?project=${f.projectId}`
    expect(await (await handleGetSchema(payload, get(q))).json()).toEqual({ active: { schema: 1, rules: [] }, source: 'app', appSchema: { schema: 1, rules: [] } })
    expect((await handleGetSchema(payload, get('?project=999999'))).status).toBe(404)
    expect((await handleGetSchema(payload, get('?project=abc'))).status).toBe(404)

    for (const handler of [handlePutSchema, handlePreview, handlePropose]) {
      expect((await handler(payload, send('POST', {}, q, 'http://evil.example'))).status).toBe(403)
      expect((await handler(payload, send('POST', {}, q, null))).status).toBe(403)
    }
    const bad = await handlePutSchema(payload, send('PUT', { schema: 1, rules: [{ id: 'a', pattern: '{x:nope}' }] }, q))
    expect(bad.status).toBe(400)
    expect((await bad.json()).issues[0]).toMatchObject({ path: 'rules.0.pattern', column: 4 })
    expect((await handlePutSchema(payload, send('PUT', 'x'.repeat(600_000), q))).status).toBe(413)

    const saved = await handlePutSchema(payload, send('PUT', appSchema, q))
    expect(saved.status).toBe(200)
    expect((await payload.findByID({ collection: 'projects', id: f.projectId })).settings).toMatchObject({ other: 1, naming: { rules: [{ id: 'textures' }] } })
    // The re-check runs as a background job.
    await waitFor(async () => (await tagsOf(f, 'Art/t_tree.png')).includes('naming-error'), { timeoutMs: 20_000, description: 'the background naming pass' })

    const preview = await (await handlePreview(payload, send('POST', { project: f.projectId, rule }))).json()
    expect(preview).toEqual({ matched: 2, passed: 1, failed: 1, samples: [{ path: 'Art/t_tree.png', problems: expect.any(Array), suggestion: 'T_Tree.png' }] })
    expect((await handlePreview(payload, send('POST', { project: f.projectId, rule: { id: 'a', pattern: '{' } }))).status).toBe(400)

    const proposed = await (await handlePropose(payload, send('POST', { sourceId: f.sourceId, folder: 'Art' }))).json()
    expect(proposed.proposal).toMatchObject({ sampled: 2, rule: { scope: { folders: ['Art/**'] } } })
    expect((await (await handlePropose(payload, send('POST', { sourceId: f.sourceId, folder: '../..' }))).json()).proposal).toBeNull()

    write(f.env.root, '.gamegrid/naming.json', Buffer.from(JSON.stringify(appSchema)))
    expect((await handlePutSchema(payload, send('PUT', appSchema, q))).status).toBe(409)
  }, 60_000)
})

describe('audit runs', () => {
  const run = async (f: Fixture, auditId: string, params?: unknown) => {
    const started = await startAudit(payload, auditId, f.projectId, params)
    await started.done
    return runPage(payload, started.runId, {})
  }

  it('compares with the last run, applies waivers while the file is unchanged, and exports', async () => {
    const f = await project('runs', { 'Art/t_a.png': 'a', 'Art/t_b.png': 'b', 'Loose/=cmd.txt': 'c', 'Art/code.gd': 'extends Node' })
    const first = await run(f, 'naming')
    expect(first.run).toMatchObject({ status: 'done', counts: { error: 2, warning: 0, info: 2 }, truncated: false })
    expect(first.findings.map((x) => [x.code, x.path, x.state])).toEqual([
      ['naming-fail', 'Art/t_a.png', 'new'],
      ['naming-fail', 'Art/t_b.png', 'new'],
      ['naming-not-covered', 'Art', 'new'],
      ['naming-not-covered', 'Loose', 'new'],
    ])
    expect(JSON.stringify(first)).not.toContain('"fp"')

    mv(f.env.root, 'Art/t_b.png', 'Art/T_B.png')
    write(f.env.root, 'Art/t_c.png', Buffer.from('new one'))
    await f.scan()
    const second = await run(f, 'naming')
    const byPath = new Map(second.findings.map((x) => [x.path, x.state]))
    expect([byPath.get('Art/t_a.png'), byPath.get('Art/t_c.png')]).toEqual(['still', 'new'])
    expect((await runPage(payload, second.run.id, { state: 'fixed' })).findings.map((x) => x.path)).toEqual(['Art/t_b.png'])
    expect((await runPage(payload, second.run.id, { state: 'new' })).findings.map((x) => x.path)).toEqual(['Art/t_c.png'])

    // Waiving hides it at once, and in later runs.
    const fileId = await idOf(f, 'Art/t_a.png')
    await addWaiver(payload, { auditId: 'naming', code: 'naming-fail', fileId, reason: 'kept for the old importer' })
    const hidden = await runPage(payload, second.run.id, {})
    expect(hidden.waived).toBe(1)
    expect(hidden.run.counts.error).toBe(1)
    expect(hidden.findings.map((x) => x.path)).not.toContain('Art/t_a.png')
    const third = await run(f, 'naming')
    expect(third).toMatchObject({ waived: 1, run: { counts: { error: 1 } } })

    const csv = await exportRun(payload, third.run.id, 'csv')
    expect(csv.body).toContain('"Art/t_c.png"')
    expect(csv.body).not.toContain(f.env.root)
    expect(csv.body).not.toContain('t_a.png')
    const absolute = await exportRun(payload, third.run.id, 'csv', true)
    expect(absolute.body).toContain(path.join(f.env.root, 'Art', 't_c.png'))
    const md = await exportRun(payload, third.run.id, 'md')
    expect(md.body).toContain('# Audit: Naming')
    expect(md.body).toContain('Art/t\\_c.png')
    expect(md.body).not.toContain(f.env.root)

    // The file changes: the finding is back.
    write(f.env.root, 'Art/t_a.png', Buffer.from('changed content'))
    await f.scan()
    const fourth = await run(f, 'naming')
    expect(fourth.waived).toBe(0)
    expect(fourth.findings.map((x) => x.path)).toContain('Art/t_a.png')
  }, 90_000)

  it('stores a long run in slices, reads it back whole and in order, and deletes the slices with it', async () => {
    const f = await project('chunks', { 'a.bin': 'a' })
    const client = (payload.db as unknown as { client: { execute(q: string): Promise<unknown> } }).client
    // 1,300 copies of one file: more findings than two slices hold.
    await client.execute(`
      WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1299)
      INSERT INTO files (source_id, rel_path, identity_key, name, ext, kind, class, asset_type, size, mtime_ms, checksum, status, first_seen_at, last_seen_at)
      SELECT '${f.sourceId}', printf('copies/c%04d.bin', i), printf('ck%d', i), printf('c%04d.bin', i), 'bin', 'file', 'asset', 'bin', 7, 1, 'sha256:same', 'present', 'x', 'x' FROM n`)
    const started = await startAudit(payload, 'duplicates', f.projectId)
    await started.done
    const chunks = async (runId: number) =>
      (await payload.find({ collection: 'audit-run-chunks', where: { runId: { equals: runId } }, sort: ['kind', 'seq'], limit: 0, pagination: false, depth: 0 })).docs
    expect((await chunks(started.runId)).map((c) => [c.kind, c.seq, (c.items as unknown[]).length])).toEqual([
      ['findings', 0, 500], ['findings', 1, 500], ['findings', 2, 300], ['keys', 0, 1300],
    ])
    const paths: string[] = []
    let cursor = 0
    for (;;) {
      const page = await runPage(payload, started.runId, {}, cursor)
      paths.push(...page.findings.map((x) => x.path))
      if (page.nextCursor === null) break
      cursor = Number(page.nextCursor)
    }
    expect(paths).toEqual(Array.from({ length: 1300 }, (_, i) => `copies/c${String(i).padStart(4, '0')}.bin`))

    // The next run compares with the whole of this one.
    const next = await startAudit(payload, 'duplicates', f.projectId)
    await next.done
    expect((await runPage(payload, next.runId, { state: 'new' })).findings).toEqual([])
    expect((await runPage(payload, next.runId, { state: 'fixed' })).findings).toEqual([])

    await deleteRuns(payload, [started.runId])
    expect(await chunks(started.runId)).toEqual([])
    expect((await payload.count({ collection: 'audit-runs', where: { id: { equals: started.runId } } })).totalDocs).toBe(0)
    expect((await chunks(next.runId)).length).toBe(4)
  }, 90_000)

  it('still reads a run saved before the slices existed', async () => {
    const f = await project('legacy-run', { 'a.bin': 'a' })
    const finding = { path: 'a.bin', severity: 'info', code: 'duplicate', message: 'm', state: 'new' }
    const doc = await payload.create({
      collection: 'audit-runs',
      data: { auditId: 'duplicates', project: String(f.projectId), startedAt: new Date().toISOString(), status: 'done', counts: { error: 0, warning: 0, info: 1 }, findings: [finding], fixed: [], keys: ['k'] },
    })
    expect((await runPage(payload, doc.id, {})).findings).toEqual([finding])
  }, 60_000)

  // With the writer in its own thread, the row can be read before create() resolves.
  it('does not call a run stopped while it is still being started', async () => {
    const f = await project('starting', { 'a.txt': 'a' })
    const create = payload.create.bind(payload)
    let committed!: () => void
    let resume!: () => void
    const isCommitted = new Promise<void>((r) => (committed = r))
    const held = new Promise<void>((r) => (resume = r))
    const spy = vi.spyOn(payload, 'create').mockImplementation((async (args: Parameters<typeof create>[0]) => {
      const doc = await create(args)
      if (args.collection === 'audit-runs') {
        committed()
        await held
      }
      return doc
    }) as never)
    const pending = startAudit(payload, 'portability', f.projectId)
    try {
      await isCommitted
      const seen = (await listAudits(payload, f.projectId)).find((a) => a.id === 'portability')!.lastRun
      expect(seen).toMatchObject({ status: 'queued', error: null })
    } finally {
      resume()
      spy.mockRestore()
    }
    await (await pending).done
  }, 60_000)

  it('keeps at most the newest runs', async () => {
    const f = await project('prune', { 'a.txt': 'a' })
    for (let i = 0; i < KEEP_RUNS + 3; i++) await run(f, 'portability')
    const left = await payload.count({ collection: 'audit-runs', where: { project: { equals: String(f.projectId) } } })
    expect(left.totalDocs).toBe(KEEP_RUNS)
  }, 60_000)

  it('runs only the cheap audits a project asked for after a scan', async () => {
    const f = await project('after', { 'a.txt': 'a' }, { audits: { afterScan: ['portability', 'duplicates', 'nope'] } })
    const started = await runAfterScan(payload, f.sourceId)
    await Promise.all(started.map((s) => s.done))
    expect((await Promise.all(started.map((s) => runPage(payload, s.runId, {})))).map((r) => r.run.auditId)).toEqual(['portability'])
  }, 60_000)

  it('serves the routes, refusing cross-origin writes and bad input', async () => {
    const f = await project('audit-routes', { 'a.bin': 'same', 'b.bin': 'same' })
    expect((await handleStartAudit(payload, 'duplicates', send('POST', { project: f.projectId }, '', 'http://evil.example'))).status).toBe(403)
    expect((await handleWaiver(payload, send('DELETE', {}, '', null))).status).toBe(403)
    expect((await handleStartAudit(payload, 'nope', send('POST', { project: f.projectId }))).status).toBe(404)
    expect((await handleStartAudit(payload, 'duplicates', send('POST', { project: 999999 }))).status).toBe(404)
    expect((await handleStartAudit(payload, 'large-files', send('POST', { project: f.projectId, params: { image: -1 } }))).status).toBe(400)

    const res = await handleStartAudit(payload, 'duplicates', send('POST', { project: f.projectId }))
    expect(res.status).toBe(202)
    const { runId } = await res.json()
    await waitFor(async () => (await (await handleRun(payload, String(runId), get())).json()).run.status === 'done', { timeoutMs: 20_000, description: 'the run' })
    const page = await (await handleRun(payload, String(runId), get('?severity=info&code=duplicate'))).json()
    expect(page).toMatchObject({ nextCursor: null, waived: 0 })
    expect(page.findings).toHaveLength(2)
    expect(page.findings[0].data).toMatchObject({ copies: 2, size: 4, wastedBytes: 4 })
    for (const qs of ['?status=x', '?severity=x', '?cursor=-1']) expect((await handleRun(payload, String(runId), get(qs))).status, qs).toBe(400)
    expect((await handleRun(payload, '999999', get())).status).toBe(404)
    expect((await handleExport(payload, String(runId), get('?format=pdf'))).status).toBe(400)
    const csv = await handleExport(payload, String(runId), get('?format=csv'))
    expect(csv.headers.get('content-disposition')).toBe(`attachment; filename="audit-duplicates-${runId}.csv"`)

    const list = await (await handleListAudits(payload, get(`?project=${f.projectId}`))).json()
    expect(list.audits.map((a: { id: string; cheap: boolean }) => [a.id, a.cheap])).toEqual([['naming', true], ['portability', true], ['duplicates', false], ['large-files', true], ['budgets', true], ['texture-hygiene', true], ['audio-hygiene', true], ['mesh-hygiene', true], ['missing-references', false], ['possibly-unused', false], ['stale-exports', true], ['scene-breakdown', false]])
    expect(list.audits[2].lastRun).toMatchObject({ id: runId, status: 'done' })

    const waiver = { auditId: 'duplicates', code: 'duplicate', fileId: page.findings[0].fileId }
    expect((await handleWaiver(payload, send('POST', { ...waiver, reason: '' }))).status).toBe(400)
    expect((await handleWaiver(payload, send('POST', { ...waiver, reason: 'x'.repeat(201) }))).status).toBe(400)
    expect((await handleWaiver(payload, send('POST', { ...waiver, reason: 'fine' }))).status).toBe(200)
    expect((await handleWaiver(payload, send('POST', { ...waiver, reason: 'again' }))).status).toBe(200)
    expect((await (await handleRun(payload, String(runId), get())).json()).waived).toBe(1)
    expect(await (await handleWaiver(payload, send('DELETE', waiver))).json()).toEqual({ removed: 1 })
    expect((await (await handleRun(payload, String(runId), get())).json()).waived).toBe(0)
  }, 60_000)
})

describe('the waiver list', () => {
  it("lists a project's waivers newest first, with paths, and removes one by id", async () => {
    const f = await project('waivers', { 'a.bin': 'a', 'dir/b.bin': 'b' })
    const other = await project('waivers-other', { 'c.bin': 'c' })
    const [a, b, c] = [await idOf(f, 'a.bin'), await idOf(f, 'dir/b.bin'), await idOf(other, 'c.bin')]
    await addWaiver(payload, { auditId: 'portability', code: 'non-ascii', fileId: a, reason: 'first' })
    await new Promise((r) => setTimeout(r, 5))
    const second = await addWaiver(payload, { auditId: 'duplicates', code: 'duplicate', fileId: b, reason: 'second' })
    await addWaiver(payload, { auditId: 'duplicates', code: 'duplicate', fileId: c, reason: 'not this project' })

    const list = async (qs: string) => handleListWaivers(payload, get(`?project=${f.projectId}${qs}`))
    const all = await (await list('')).json()
    expect(all.nextCursor).toBeNull()
    expect(all.waivers).toEqual([
      { id: second.id, auditId: 'duplicates', code: 'duplicate', fileId: b, sourceId: f.sourceId, path: 'dir/b.bin', reason: 'second', at: expect.any(String), active: true },
      expect.objectContaining({ path: 'a.bin', reason: 'first', active: true }),
    ])
    expect((await (await list('&auditId=portability')).json()).waivers.map((w: { path: string }) => w.path)).toEqual(['a.bin'])
    for (const qs of ['&auditId=nope', '&cursor=junk']) expect((await list(qs)).status, qs).toBe(400)
    expect((await handleListWaivers(payload, get('?project=999999'))).status).toBe(404)

    write(f.env.root, 'a.bin', Buffer.from('changed'))
    await f.scan()
    expect((await listWaivers(payload, f.projectId)).waivers.map((w) => w.active)).toEqual([true, false])

    expect((await handleRemoveWaiver(payload, String(second.id), send('DELETE', {}, '', 'http://evil.example'))).status).toBe(403)
    expect(await (await handleRemoveWaiver(payload, String(second.id), send('DELETE', {}))).json()).toEqual({ removed: 1 })
    for (const id of [String(second.id), 'abc']) expect((await handleRemoveWaiver(payload, id, send('DELETE', {}))).status, id).toBe(404)
    expect((await listWaivers(payload, f.projectId)).waivers).toHaveLength(1)
  }, 60_000)

  it('pages without skipping, even when a listed waiver is removed in between', async () => {
    const f = await project('waiver-pages', { 'a.bin': 'a' })
    const fileId = await idOf(f, 'a.bin')
    const total = WAIVER_PAGE_SIZE + 5
    // Many share one time, so the order falls back to the id.
    for (let i = 0; i < total; i++) {
      await payload.create({ collection: 'audit-waivers', data: { auditId: 'naming', code: `c-${i}`, fileId: String(fileId), checksum: 'x', reason: 'r', at: i < 3 ? '2026-01-01T00:00:00.000Z' : '2026-02-01T00:00:00.000Z' } })
    }
    const first = await listWaivers(payload, f.projectId)
    expect(first.waivers).toHaveLength(WAIVER_PAGE_SIZE)
    await handleRemoveWaiver(payload, String(first.waivers.at(-1)!.id), send('DELETE', {}))
    const next = await listWaivers(payload, f.projectId, { cursor: first.nextCursor })
    expect(next.nextCursor).toBeNull()
    expect(new Set([...first.waivers, ...next.waivers].map((w) => w.id)).size).toBe(total)
  }, 60_000)
})

describe('moving a folder source to another project', () => {
  it("re-checks its files under the new schema, marks both projects' runs stale and re-runs the after-scan audits", async () => {
    const strict = { schema: 1, rules: [{ ...rule, pattern: 'X_{asset:pascal}.{ext:png}', severity: 'warning' }] }
    const from = await project('move-from', { 'Art/T_Rock.png': 'a' }, { naming: appSchema, audits: { afterScan: ['naming'] } })
    const to = await project('move-to', { 'other.txt': 'b' }, { naming: strict, audits: { afterScan: ['portability'] } })
    await namingPass(payload, from.sourceId)
    expect(await metaOf(from, 'Art/T_Rock.png')).toMatchObject({ status: 'pass' })
    const run = async (projectId: number, auditId: string) => {
      const started = await startAudit(payload, auditId, projectId)
      await started.done
      return started.runId
    }
    const old = [await run(from.projectId, 'naming'), await run(to.projectId, 'duplicates')]
    const bystander = await project('move-bystander', { 'c.txt': 'c' })
    const untouched = await run(bystander.projectId, 'naming')
    expect((await runPage(payload, old[0], {})).run.stale).toBe(false)

    const move = async (target: number | null) => {
      // The same call the Sources page makes. The hook is attached in payload.config.
      await payload.update({ collection: 'folder-sources', id: Number(from.sourceId), data: { project: target } })
      await projectMovesSettled()
    }
    await move(to.projectId)
    await waitFor(async () => (await tagsOf(from, 'Art/T_Rock.png')).includes('naming-warning'), { timeoutMs: 20_000, description: 'the re-check under the new schema' })
    expect(await metaOf(from, 'Art/T_Rock.png')).toMatchObject({ status: 'fail', severity: 'warning' })
    for (const id of old) expect((await runPage(payload, id, {})).run.stale, `run ${id}`).toBe(true)
    expect((await runPage(payload, untouched, {})).run.stale).toBe(false)

    // Each side's own after-scan audits ran again, and those results are current.
    const latest = async (projectId: number, auditId: string) => (await listAudits(payload, projectId)).find((a) => a.id === auditId)!.lastRun!
    await waitFor(async () => {
      const [a, b] = [await latest(from.projectId, 'naming'), await latest(to.projectId, 'portability')]
      return !!a && !!b && a.status === 'done' && b.status === 'done' && !a.stale && !b.stale && a.id !== old[0]
    }, { timeoutMs: 20_000, description: 'the after-scan audits to run again' })
    expect((await latest(to.projectId, 'duplicates')).stale, 'not an after-scan audit: left stale').toBe(true)

    // Taken out of every project: no results, no tags.
    await move(null)
    await waitFor(async () => (await metaOf(from, 'Art/T_Rock.png')) === undefined, { timeoutMs: 20_000, description: 'the results to be cleared' })
    expect(await tagsOf(from, 'Art/T_Rock.png')).toEqual([])
  }, 90_000)

  it('does nothing for an edit that keeps the project', async () => {
    const f = await project('move-none', { 'a.txt': 'a' })
    const started = await startAudit(payload, 'naming', f.projectId)
    await started.done
    await payload.update({ collection: 'folder-sources', id: Number(f.sourceId), data: { name: 'renamed' } })
    await projectMovesSettled()
    expect((await runPage(payload, started.runId, {})).run.stale).toBe(false)
  }, 60_000)
})

describe('csvCell', () => {
  it('disarms formulas and quotes everything', () => {
    for (const evil of ['=1+1', '+1', '-1', '@SUM(A1)', '\t=1', '\r=1']) expect(csvCell(evil), JSON.stringify(evil)).toBe(`"'${evil}"`)
    expect(csvCell('a "b", c\n=d')).toBe('"a ""b"", c\n=d"')
    expect(csvCell(undefined)).toBe('""')
  })
})

/** Runs one audit over made-up index rows: some of these names cannot exist on this computer. */
async function audit<P>(a: Audit<P>, paths: (string | Partial<AuditFile>)[], params: P = {} as P, settings = {}, rootPath = ''): Promise<Finding[]> {
  const files: AuditFile[] = paths.map((p, i) => ({ id: i + 1, sourceId: '1', relPath: '', class: 'asset', size: 1, mtimeMs: 1, checksum: `sha256:${i}`, ...(typeof p === 'string' ? { relPath: p } : p) }))
  const ctx = { payload, projectId: 1, settings, sources: [{ id: '1', name: 's', rootPath }], files: async () => files, params, signal: new AbortController().signal } as AuditContext<P>
  const out: Finding[] = []
  for await (const f of a.run(ctx)) out.push(f)
  return out
}

describe('the portability audit', () => {
  const codes = (found: Finding[]) => found.map((f) => `${f.severity} ${f.code} ${f.path}`).sort()

  it('finds each kind of problem, once per file or folder', async () => {
    const found = await audit(portabilityAudit, ['a/Hero.png', 'a/hero.png', 'B/x', 'b/y', 'CON.txt', 'sub/lpt1', 'dir./f', 'q?.png', 'tab\t.png', 'café/1', 'café/2', `${'n'.repeat(256)}`, 'console.png', 'com10.txt'])
    expect(codes(found)).toEqual(
      [
        'error case-collision a/Hero.png',
        'error case-collision a/hero.png',
        'error case-collision B',
        'error case-collision b',
        'error reserved-name CON.txt',
        'error reserved-name sub/lpt1',
        'error trailing-dot-space dir.',
        'error invalid-char q?.png',
        'error invalid-char tab\t.png',
        'info non-ascii café',
        `error segment-too-long ${'n'.repeat(256)}`,
        `warning path-too-long ${'n'.repeat(256)}`,
      ]
        .filter((x) => !x.startsWith('warning path-too-long'))
        .sort(),
    )
    expect(found.find((f) => f.path === 'B')!.fileId, 'a folder finding has no file').toBeUndefined()
  })

  it('measures the full path on this computer without putting it in the finding', async () => {
    const root = 'C:\\very\\private\\place'
    const rel = `${'d'.repeat(200)}/${'f'.repeat(40)}`
    const found = await audit(portabilityAudit, [rel], {}, {}, root)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ code: 'path-too-long', data: { length: root.length + 1 + rel.length } })
    expect(JSON.stringify(found)).not.toContain('private')
    expect(await audit(portabilityAudit, [rel])).toEqual([])
  })
})

describe('the large-files and duplicates audits', () => {
  const MB = 1024 * 1024
  it('uses a limit per kind, from the defaults, the project and the run, and lists big folders', async () => {
    const files = [
      { relPath: 'a/t.png', size: DEFAULT_LIMITS.texture * MB + 1 },
      { relPath: 'a/ok.png', size: DEFAULT_LIMITS.texture * MB },
      { relPath: 'm/big.fbx', size: 150 * MB },
      { relPath: 'v/film.mp4', size: 400 * MB },
    ]
    const large = async (params = {}, settings = {}) => (await audit(largeFilesAudit, files, params, settings)).filter((f) => f.code === 'large-file').map((f) => f.path)
    expect(await large()).toEqual(['a/t.png'])
    expect(await large({}, { audits: { largeFiles: { mesh: 100, video: 'junk' } } })).toEqual(['a/t.png', 'm/big.fbx'])
    expect(await large({ video: 100 }, { audits: { largeFiles: { video: 1000 } } })).toEqual(['a/t.png', 'v/film.mp4'])
    const folders = (await audit(largeFilesAudit, files)).filter((f) => f.code === 'folder-size')
    expect(folders.map((f) => f.path)).toEqual(['v', 'm', 'a'])
    expect(folders[2].data).toEqual({ bytes: 100 * MB + 1, files: 2 })
  })

  it('has an audio kind with a 100 MB default, for every audio extension', async () => {
    expect(DEFAULT_LIMITS.audio).toBe(100)
    const files = ['s/a.wav', 's/b.flac', 's/c.aiff', 's/d.m4a', 's/e.opus'].map((relPath) => ({ relPath, size: 100 * MB + 1 }))
    const large = async (params = {}) => (await audit(largeFilesAudit, [...files, { relPath: 's/ok.ogg', size: 100 * MB }], params)).filter((f) => f.code === 'large-file').map((f) => f.path)
    expect(await large()).toEqual(files.map((f) => f.relPath))
    expect(await large({ audio: 200 })).toEqual([])
  })

  it('groups identical non-empty files, the most wasteful first', async () => {
    const found = await audit(duplicatesAudit, [
      { relPath: 'a', checksum: 's:1', size: 10 }, { relPath: 'b', checksum: 's:1', size: 10 },
      { relPath: 'c', checksum: 's:2', size: 100 }, { relPath: 'd.cs', checksum: 's:2', size: 100, class: 'code' },
      { relPath: 'e', checksum: 's:3', size: 0 }, { relPath: 'f', checksum: 's:3', size: 0 },
      { relPath: 'g', checksum: 's:4', size: 5 }, { relPath: 'h', checksum: null, size: 5 },
    ])
    expect(found.map((f) => f.path)).toEqual(['c', 'd.cs', 'a', 'b'])
    expect(found[0].data).toMatchObject({ copies: 2, wastedBytes: 100, others: ['d.cs'] })
  })

  it('takes under 3 s over 50k files for duplicates', async () => {
    const files = Array.from({ length: 50_000 }, (_, i) => ({ relPath: `d${i % 500}/f${i}.bin`, checksum: `sha256:${i % 20_000}`, size: 1000 }))
    const t0 = performance.now()
    expect((await audit(duplicatesAudit, files)).length).toBeGreaterThan(0)
    expect(performance.now() - t0).toBeLessThan(perfBudget(3000))
  })
})

describe('the running app', () => {
  it('checks names after a scan and starts the audits the project asked for', async () => {
    const runtime = await import('@/runtime')
    const f = await project('live', { 'Art/t_tree.png': 'a' }, { naming: appSchema, audits: { afterScan: ['naming'] } })
    // The runtime indexes this source itself; start it from an empty index so that its scan finds news.
    await payload.delete({ collection: 'files', where: { sourceId: { equals: f.sourceId } } })
    try {
      await runtime.startRuntime(payload)
      await waitFor(async () => !!(await findRec(payload, f.sourceId, 'Art/t_tree.png')) && (await tagsOf(f, 'Art/t_tree.png')).includes('naming-error'), {
        timeoutMs: 40_000,
        description: 'the naming tag',
      })
      await waitFor(
        async () => (await payload.count({ collection: 'audit-runs', where: { and: [{ project: { equals: String(f.projectId) } }, { status: { equals: 'done' } }] } })).totalDocs > 0,
        { timeoutMs: 40_000, description: 'the after-scan audit' },
      )
    } finally {
      await runtime.stopRuntime()
    }
  }, 90_000)
})

/**
 * A shared CI runner is several times slower than the machines the targets are set on, and eight
 * audit runs over 50k files do not fit there. It gets a fifth of the files, in the same
 * proportions; a normal local run and every performance run (GG_PERF=1) keep all 50k.
 */
const N = process.env.CI && process.env.GG_PERF !== '1' ? 10_000 : 50_000
const K = `${N / 1000}k`

describe('50k files', () => {
  it('previews a rule within 2 s, and reports how long the passes take', async () => {
    const f = await project('big', {})
    const client = (payload.db as unknown as { client: { execute(q: string): Promise<unknown> } }).client
    // Straight into the test's own temporary database: 50k creates through Payload would take minutes.
    await client.execute(`
      WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${N - 1})
      INSERT INTO files (source_id, rel_path, identity_key, name, ext, kind, class, asset_type, size, mtime_ms, checksum, status, first_seen_at, last_seen_at)
      SELECT '${f.sourceId}', printf('Art/d%d/%s_Rock%d.png', i % 200, CASE WHEN i % 10 = 0 THEN 't' ELSE 'T' END, i), printf('k%d', i),
        printf('%s_Rock%d.png', CASE WHEN i % 10 = 0 THEN 't' ELSE 'T' END, i), 'png', 'file', 'asset', 'png', 1, 1, printf('sha256:%d', i), 'present', 'x', 'x' FROM n`)
    const t0 = performance.now()
    const preview = await previewRule(payload, f.projectId, rule)
    const previewMs = performance.now() - t0
    expect(preview).toMatchObject({ matched: N, passed: N * 0.9, failed: N / 10 })
    expect(previewMs).toBeLessThan(perfBudget(2000))

    /** Runs `work`, returning its time and the longest the event loop could run nothing else. */
    const timed = async <T>(work: () => Promise<T>) => {
      let last = performance.now()
      let stall = 0
      const beat = setInterval(() => {
        const now = performance.now()
        stall = Math.max(stall, now - last)
        last = now
      }, 10)
      // Warm up, so that the meter is already ticking when the work first blocks.
      await new Promise((r) => setTimeout(r, 40))
      stall = 0
      last = performance.now()
      const started = last
      try {
        const result = await work()
        stall = Math.max(stall, performance.now() - last)
        return { result, ms: performance.now() - started, stall }
      } finally {
        clearInterval(beat)
      }
    }
    const first = await timed(() => namingPass(payload, f.sourceId))
    expect(first.result).toMatchObject({ checked: N, updated: N })
    const again = await timed(() => namingPass(payload, f.sourceId))
    expect(again.result.updated).toBe(0)
    const [firstMs, againMs] = [first.ms, again.ms]
    process.stdout.write(
      `\n${K}: preview ${Math.round(previewMs)} ms, first naming pass ${Math.round(firstMs)} ms, unchanged pass ${Math.round(againMs)} ms; worst stall ${Math.round(first.stall)} / ${Math.round(again.stall)} ms\n`,
    )
    const others: [string, () => Promise<unknown>][] = [
      ['preview', () => previewRule(payload, f.projectId, rule)],
      ['namingFactsAll', async () => expect((await namingFactsAll(payload)).size).toBeGreaterThanOrEqual(N)],
      ...['duplicates', 'naming', 'portability', 'large-files'].map((id): [string, () => Promise<unknown>] => [
        `audit ${id}`,
        async () => {
          // At least twice, so that a run loads and compares with an earlier one. More when measuring:
          // some stalls only show once several large runs are stored.
          for (let i = 0; i < (process.env.GG_PERF === '1' ? 9 : 2); i++) {
            const started = await startAudit(payload, id, f.projectId)
            await started.done
          }
          expect((await listAudits(payload, f.projectId)).find((a) => a.id === id)!.lastRun).toMatchObject({ status: 'done' })
        },
      ]),
    ]
    // Real duplicates: 30,000 files share a checksum with another, so that audit has findings to store.
    await client.execute(`UPDATE files SET checksum = 'sha256:' || (id % ${N * 0.4}) WHERE source_id = '${f.sourceId}'`)
    const stalls = [first.stall, again.stall]
    for (const [name, work] of others) {
      const t = await timed(work)
      stalls.push(t.stall)
      process.stdout.write(`${K} ${name}: ${Math.round(t.ms)} ms, worst stall ${Math.round(t.stall)} ms\n`)
    }
    // When measuring: the first pass three times over, each after clearing every result.
    const firsts = [firstMs]
    if (process.env.GG_PERF === '1') {
      const setRules = (rules: unknown[]) => payload.update({ collection: 'projects', id: f.projectId, data: { settings: { naming: { schema: 1, rules } } }, depth: 0 })
      for (let i = 0; i < 3; i++) {
        await setRules([])
        const wipe = await timed(() => namingPass(payload, f.sourceId))
        await setRules([rule])
        const again1 = await timed(() => namingPass(payload, f.sourceId))
        stalls.push(wipe.stall, again1.stall)
        firsts.push(again1.ms)
        process.stdout.write(`${K} wipe ${Math.round(wipe.ms)} ms (stall ${Math.round(wipe.stall)}), first pass again ${Math.round(again1.ms)} ms (stall ${Math.round(again1.stall)})\n`)
      }
      process.stdout.write(`${K} first pass median ${Math.round([...firsts].sort((a, b) => a - b)[Math.floor(firsts.length / 2)])} ms\n`)
    }
    // Generous, so that a busy machine does not fail it; the 100 ms target is measured on a quiet one.
    expect(Math.max(...stalls)).toBeLessThan(perfBudget(1000))
    expect(againMs).toBeLessThan(perfBudget(5000))
  }, 400_000)

  it('AUDIT_META matches the audit registry entries cleanly', () => {
    expect(AUDIT_META).toEqual(AUDITS.map(({ id, title, question, cheap }) => ({ id, title, question, cheap })))
  })
})
