/**
 * Runs the Godot and GameMaker analyzers on the owner's real projects. Skipped unless
 * GG_REAL_GODOT / GG_REAL_GAMEMAKER point at a project folder (paths come only from the variables).
 *
 * OWNER'S RULE: DO NOT CHANGE FILES IN THESE REPOS. The tree is snapshotted before and checked after
 * every run (tests/helpers/readOnlyGuard.ts). GameGrid's DB and cache live under the OS temp folder.
 * No git command is ever run on them, and nothing from their files is copied into this repo: the
 * summary printed here holds only counts, tag names and generic error reasons.
 *
 * Each run: folder source -> indexer -> analyzePending (engine analyzer only) -> guard.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { analyzePending, gamemakerAnalyzer, godotAnalyzer } from '@/analysis'
import type { Analyzer } from '@/analysis'
import { createIndexer } from '@/indexer'
import { isCodeFile } from '@/lib/codeFiles'
import { effectiveTags, toStorageSource } from '@/model'
import { createCacheStore, createFileAccess } from '@/storage'

import { bootPayload, fetchFiles, spyAdapter } from '../helpers/indexMatchesDisk'
import { assertUnchanged, isInside, snapshotTree } from '../helpers/readOnlyGuard'
import { systemTmp } from '../helpers/tmp'

const GODOT = process.env.GG_REAL_GODOT
const GAMEMAKER = process.env.GG_REAL_GAMEMAKER
const TIMEOUT = 30 * 60_000

type Doc = Record<string, unknown> & { id: string | number }
interface Loose {
  create(a: Record<string, unknown>): Promise<Doc>
  find(a: Record<string, unknown>): Promise<{ docs: Doc[] }>
}
interface MetaRow extends Doc {
  fileRecordId: string
  analyzer: string
  data?: Record<string, unknown> | null
  error?: string | null
}

let payload: Payload
let L: Loose
let closePayload: (() => Promise<void>) | undefined
let cacheDir = ''

/** Generic, content-free error key: parser reasons keep their text (digits masked), others collapse. */
function errorKey(e: string): string {
  const m = /^(godot|gamemaker): ([^()]*)/.exec(e)
  if (m) return `${m[1]}: ${m[2]!.replace(/\d+/g, 'N').trim().slice(0, 80)}`
  return 'non-parser error'
}

const bump = (m: Record<string, number>, k: string, by = 1) => {
  m[k] = (m[k] ?? 0) + by
}
const extOf = (name: string) => (name.split('.').pop() ?? '').toLowerCase()

async function runReal(label: string, root: string, analyzer: Analyzer, exts: string[]) {
  const abs = path.resolve(root)
  expect(fs.statSync(abs).isDirectory(), `${label}: the path from the environment variable is not a folder`).toBe(true)
  // GameGrid's own data must never be inside the repo under test.
  for (const own of [os.tmpdir(), cacheDir, (process.env.DATABASE_URL ?? '').replace(/^file:/, '') || os.tmpdir()]) {
    expect(isInside(own, abs), `${label}: a temp or cache path lies inside the real repo`).toBe(false)
  }

  const phase = (m: string) => process.stderr.write(`[real-${label}] ${m}
`)
  phase("snapshot")
  const before = snapshotTree(abs)
  phase(`snapshot done: ${before.size} entries`)
  const spy = spyAdapter()
  const existing = (await L.find({ collection: 'folder-sources', where: { name: { equals: `real-${label}` } }, depth: 0, limit: 1 })).docs[0]
  const doc =
    existing ??
    (await L.create({
      collection: 'folder-sources',
      data: { name: `real-${label}`, mappings: { [process.platform]: abs }, caseSensitive: 'auto' },
    }))
  const sourceId = String(doc.id)

  const t0 = Date.now()
  await createIndexer({ payload, adapter: spy.adapter, source: toStorageSource(doc as never), watchMode: 'off' }).reconcile()
  const indexMs = Date.now() - t0
  phase(`indexed in ${indexMs} ms`)

  const access = createFileAccess({ payload, adapter: spy.adapter })
  // Progress marker in the OS temp folder (never in the repo), so a crash can be traced to one file.
  const trace = path.join(systemTmp(), `gg-real-${label}-trace.txt`) // outlives the run
  fs.writeFileSync(trace, '')
  const traced: Analyzer = {
    ...analyzer,
    analyze: async (ctx) => {
      fs.appendFileSync(trace, `start ${ctx.file.id} ${ctx.file.relPath} ${ctx.file.size}
`)
      const r = await analyzer.analyze(ctx)
      fs.appendFileSync(trace, `done ${ctx.file.id}
`)
      return r
    },
  }
  const t1 = Date.now()
  const reports = await analyzePending(
    { payload, access, cache: createCacheStore({ dir: cacheDir }), analyzers: [traced] },
    { sourceId, concurrency: Number(process.env.GG_REAL_CONCURRENCY) || undefined },
  )
  const analyzeMs = Date.now() - t1
  phase(`analysed in ${analyzeMs} ms`)
  await access.close()

  assertUnchanged(abs, before)

  // Code files may be hashed by the indexer, but never opened or read.
  const codeReads = spy.calls.filter((c) => (c.method === 'openRead' || c.method === 'readBytes') && isCodeFile(c.rel))
  expect(codeReads, `${label}: code files must never be read`).toEqual([])

  const files = await fetchFiles(payload, sourceId)
  const present = files.filter((f) => f.status === 'present')
  const byExt: Record<string, number> = {}
  for (const f of present) bump(byExt, extOf(f.name))
  const rows = (
    await L.find({ collection: 'file-metadata', where: { analyzer: { equals: analyzer.id } }, depth: 0, limit: 0, pagination: false, overrideAccess: true })
  ).docs as MetaRow[]
  const fileById = new Map(files.map((f) => [String(f.id), f]))
  const ok: Record<string, number> = {}
  const failed: Record<string, number> = {}
  const failReasons: Record<string, number> = {}
  const tagCounts: Record<string, number> = {}
  const okRows: MetaRow[] = []
  for (const r of rows) {
    const f = fileById.get(String(r.fileRecordId))
    if (!f) continue
    const ext = extOf(f.name)
    if (!exts.includes(ext)) continue
    if (r.error) {
      bump(failed, ext)
      bump(failReasons, `${ext}: ${errorKey(r.error)}`)
    } else {
      bump(ok, ext)
      okRows.push(r)
      for (const t of await effectiveTags(payload, { relationTo: 'files', value: f.id })) bump(tagCounts, t.name)
    }
  }
  return {
    label,
    filesIndexed: present.length,
    indexMs,
    analyzeMs,
    analysisReports: reports.length,
    filesOnDisk: Object.fromEntries(exts.map((e) => [e, byExt[e] ?? 0])),
    ok,
    failed,
    failReasons,
    tagCounts,
    okRows,
    codeFilesPresent: present.filter((f) => isCodeFile(f.name)).length,
    codeFileReadsByIndexerOrAnalysis: codeReads.length,
  }
}

/**
 * GG_REAL_DB_DIR (a folder under the OS temp dir, never inside a real repo) keeps GameGrid's temp
 * database between runs, so a run that dies part-way resumes: indexing is incremental and analysis
 * skips files that are already up to date.
 */
async function bootPersistent(dir: string) {
  fs.mkdirSync(dir, { recursive: true })
  process.env.DATABASE_URL = `file:${path.join(dir, 'real.db').split(path.sep).join('/')}`
  process.env.PAYLOAD_SECRET ||= 'test-secret'
  const { getPayload } = await import('payload')
  const { default: config } = await import('@/payload.config')
  const p = await getPayload({ config: await config })
  return { payload: p, close: async () => void (await p?.destroy?.()) }
}

beforeAll(async () => {
  if (!GODOT && !GAMEMAKER) return
  const booted = process.env.GG_REAL_DB_DIR ? await bootPersistent(process.env.GG_REAL_DB_DIR) : await bootPayload()
  payload = booted.payload
  L = payload as unknown as Loose
  closePayload = booted.close
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-real-cache-'))
}, TIMEOUT)

afterAll(async () => {
  await closePayload?.()
  if (cacheDir) fs.rmSync(cacheDir, { recursive: true, force: true })
})

describe('real projects (read-only)', () => {
  it.skipIf(!GODOT)(
    'Godot project: .tscn and .tres analyse; the repo is untouched',
    async () => {
      const s = await runReal('godot', GODOT!, godotAnalyzer, ['tscn', 'tres'])
      let res = 0
      let resResolved = 0
      let uidRefs = 0
      let other = 0
      const kinds: Record<string, number> = {}
      const resolvedByExt: Record<string, number> = {}
      const unresolvedByExt: Record<string, number> = {}
      const unresolvedOnDisk: Record<string, number> = {}
      for (const r of s.okRows) {
        bump(kinds, String(r.data?.kind))
        for (const e of (r.data?.extResources ?? []) as { path: string; fileRecordId: unknown }[]) {
          if (e.path.startsWith('res://')) {
            res++
            const x = extOf(e.path)
            if (e.fileRecordId !== null) {
              resResolved++
              bump(resolvedByExt, x)
            } else {
              bump(unresolvedByExt, x)
              // Read-only existence check (the project.godot sits at the repo root in this project).
              const onDisk = fs.existsSync(path.join(path.resolve(GODOT!), ...e.path.slice(6).split('/')))
              bump(unresolvedOnDisk, `${x}: ${onDisk ? 'file exists on disk' : 'file missing on disk'}`)
            }
          } else if (e.path.startsWith('uid://')) uidRefs++
          else other++
        }
      }
      const summary = {
        ...s,
        okRows: undefined,
        kinds,
        resolvedByExt,
        unresolvedByExt,
        unresolvedOnDisk,
        refs: { 'res://': res, 'res:// resolved': resResolved, 'res:// unresolved': res - resResolved, 'uid:// (unresolved by design)': uidRefs, other },
      }
      fs.writeFileSync(path.join(systemTmp(), 'gg-real-godot-summary.json'), JSON.stringify(summary, null, 1))
      expect(s.codeFileReadsByIndexerOrAnalysis).toBe(0)
    },
    TIMEOUT,
  )

  it.skipIf(!GAMEMAKER)(
    'GameMaker project: .yy and .yyp analyse; the repo is untouched',
    async () => {
      const s = await runReal('gamemaker', GAMEMAKER!, gamemakerAnalyzer, ['yy', 'yyp'])
      const resourceTypes: Record<string, number> = {}
      let sprites = 0
      let frames = 0
      let framesResolved = 0
      let skippedNotJson = 0
      for (const r of s.okRows) {
        const d = r.data ?? {}
        if (d.skipped) skippedNotJson++
        else bump(resourceTypes, String(d.resourceType))
        if (d.resourceType === 'sprite') {
          sprites++
          for (const f of (d.frameFiles ?? []) as { fileRecordId: unknown }[]) {
            frames++
            if (f.fileRecordId !== null) framesResolved++
          }
        }
      }
      const summary = {
        ...s,
        okRows: undefined,
        resourceTypes,
        skippedNotJson,
        sprites,
        frameFiles: { listed: frames, resolved: framesResolved, unresolved: frames - framesResolved },
      }
      fs.writeFileSync(path.join(systemTmp(), 'gg-real-gamemaker-summary.json'), JSON.stringify(summary, null, 1))
      expect(s.codeFileReadsByIndexerOrAnalysis).toBe(0)
    },
    TIMEOUT,
  )
})
