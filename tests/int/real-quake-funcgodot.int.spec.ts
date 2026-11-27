/**
 * FuncGodot map to scene links on a real project. Skips unless GG_REAL_QUAKE is a folder.
 *
 * The owner's project is active and changes under this test, so it asserts structure only: the maps
 * parse, and every link found from one end is found from the other. No count of theirs is pinned.
 *
 * THE OWNER'S RULE: READ ONLY. The tree is snapshotted before the whole run and checked after it
 * (tests/helpers/readOnlyGuard.ts), git is never run there, and GameGrid's database and cache live
 * under the temp folder. Only `godot` and `quake-map` analyse. Only counts are printed, and every
 * failure is replaced by fixed text: errors and assertion messages could hold file names or paths.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { analyzePending, godotAnalyzer, quakeMapAnalyzer } from '@/analysis'
import { findFuncGodotScenes } from '@/analysis/quakeFuncGodot'
import { findFuncGodotMaps } from '@/analysis/quakeFuncGodotReverse'
import { createIndexer } from '@/indexer'
import { closeWorkers } from '@/jobs/offload'
import { isCodeFile } from '@/lib/codeFiles'
import { toStorageSource } from '@/model'
import { createCacheStore, createFileAccess } from '@/storage'

import { bootPayload, fetchFiles, spyAdapter } from '../helpers/indexMatchesDisk'
import { assertUnchanged, isInside, snapshotTree } from '../helpers/readOnlyGuard'

const REAL = process.env.GG_REAL_QUAKE
const isFolder = (p: string | undefined): boolean => {
  if (!p) return false
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

/** Runs `step`; whatever it throws is replaced by the step's fixed name. */
async function quietly<T>(what: string, step: () => T | Promise<T>): Promise<T> {
  try {
    return await step()
  } catch {
    throw new Error(`real FuncGodot run failed at: ${what} (details withheld: they can hold paths)`)
  }
}

async function run(root: string) {
  const booted = await quietly('boot', bootPayload)
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-real-funcgodot-cache-'))
  try {
    const { payload } = booted
    // GameGrid's own data must never be inside the folder under test.
    const database = (process.env.DATABASE_URL ?? '').replace(/^file:/, '')
    if ([os.tmpdir(), cacheDir, database].some((own) => isInside(own, root))) throw new Error('real FuncGodot run: a temp path lies inside the folder under test')

    const spy = spyAdapter()
    const sourceId = await quietly('index', async () => {
      const doc = await payload.create({
        collection: 'folder-sources',
        data: { name: 'real-quake-funcgodot', mappings: { [process.platform]: root }, caseSensitive: 'auto' } as never,
      })
      const indexer = createIndexer({ payload, adapter: spy.adapter, source: toStorageSource(doc as never), watchMode: 'off' })
      await indexer.reconcile()
      await indexer.stop()
      return String(doc.id)
    })

    const access = createFileAccess({ payload, adapter: spy.adapter })
    try {
      const reports = await quietly('analysis', () =>
        analyzePending({ payload, access, cache: createCacheStore({ dir: cacheDir }), analyzers: [godotAnalyzer, quakeMapAnalyzer] }, { sourceId }),
      )
      const counts = await quietly('join', async () => {
        const files = await fetchFiles(payload, sourceId)
        const rows = (await payload.find({ collection: 'file-metadata', where: { analyzer: { equals: 'quake-map' } }, limit: 0, pagination: false, depth: 0 })).docs
        const mapIds = new Set(rows.map((r) => r.fileRecordId))
        const maps = files.filter((f) => f.status === 'present' && mapIds.has(String(f.id)))
        const out = { maps: maps.length, mapsWithImport: 0, scenesLinked: 0, settingsResolved: 0, incomplete: 0 }
        for (const map of maps) {
          const r = await findFuncGodotScenes({ payload, access }, map.id)
          if (r.kind !== 'func-godot') continue
          out.mapsWithImport++
          out.scenesLinked += r.scenes.length
          out.settingsResolved += r.scenes.flatMap((s) => s.nodes).filter((n) => n.settings.state === 'resolved').length
          if (r.incomplete) out.incomplete++
        }
        return out
      })
      const links = await quietly('both ways', async () => {
        const files = (await fetchFiles(payload, sourceId)).filter((f) => f.status === 'present')
        const rows = (await payload.find({ collection: 'file-metadata', where: { analyzer: { equals: 'quake-map' } }, limit: 0, pagination: false, depth: 0 })).docs
        const out = { mapsNotParsed: rows.filter((r) => r.error).length, agreed: 0, oneWay: 0, notChecked: 0 }
        const same = (a: { fileRecordId: string | number }, id: string | number) => String(a.fileRecordId) === String(id)
        // From each map to its scenes and back.
        for (const row of rows) {
          const id = row.fileRecordId as string
          const forward = await findFuncGodotScenes({ payload, access }, id)
          if (forward.kind !== 'func-godot') continue
          for (const scene of forward.scenes) {
            const back = await findFuncGodotMaps({ payload, access }, scene.fileRecordId)
            if (back.kind === 'scene' && back.maps.some((m) => same(m, id))) out.agreed++
            else if (back.kind === 'scene' && back.incomplete) out.notChecked++
            else out.oneWay++
          }
        }
        // And from each scene to its maps and back.
        for (const scene of files.filter((f) => String(f.name).toLowerCase().endsWith('.tscn'))) {
          const back = await findFuncGodotMaps({ payload, access }, scene.id)
          if (back.kind !== 'scene') continue
          for (const map of back.maps) {
            const forward = await findFuncGodotScenes({ payload, access }, map.fileRecordId)
            if (forward.kind === 'func-godot' && forward.scenes.some((s) => same(s, scene.id))) out.agreed++
            else if (forward.kind === 'func-godot' && forward.incomplete) out.notChecked++
            else out.oneWay++
          }
        }
        return out
      })
      // Code files may be hashed by the indexer, but are never opened or read.
      const codeReads = spy.calls.filter((c) => (c.method === 'openRead' || c.method === 'readBytes') && isCodeFile(c.rel)).length
      return { counts, links, codeReads, analysisFailures: reports.reduce((n, r) => n + r.failed.length, 0) }
    } finally {
      await access.close()
    }
  } finally {
    await closeWorkers()
    await booted.close()
    fs.rmSync(cacheDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

describe.skipIf(!isFolder(REAL))('real FuncGodot project (read-only)', () => {
  it(
    'links maps to scenes without changing the folder',
    async () => {
      const root = path.resolve(REAL!)
      const before = await quietly('snapshot', () => snapshotTree(root))
      let result: Awaited<ReturnType<typeof run>>
      try {
        result = await run(root)
      } finally {
        // Checked even when the run failed. The guard's own message holds paths.
        await quietly('read-only check: the folder changed or could not be read', () => assertUnchanged(root, before))
      }

      process.stdout.write(`[real-quake-funcgodot] ${JSON.stringify({ ...result.counts, ...result.links, analysisFailures: result.analysisFailures })}\n`)

      expect(result.codeReads, 'code files must never be read').toBe(0)
      expect(result.counts.maps, 'maps found').toBeGreaterThan(0)
      expect(result.links.mapsNotParsed, 'maps that did not parse').toBe(0)
      expect(result.links.oneWay, 'links found from one end only').toBe(0)
      // A project with scenes that build its maps must have had them compared.
      if (result.counts.scenesLinked > 0) expect(result.links.agreed, 'links compared both ways').toBeGreaterThan(0)
    },
    30 * 60_000,
  )
})
