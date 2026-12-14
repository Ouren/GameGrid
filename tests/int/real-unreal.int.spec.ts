/**
 * Real-project check of the Unreal .uasset reader. Skips unless GG_REAL_UNREAL is set.
 *
 * GG_REAL_UNREAL = the folder to index and analyse (for example <project>/Stonereal/Content). It is the
 * only place the path comes from. Optional GG_REAL_UNREAL_GUARD = a wider folder to snapshot for the
 * read-only check (defaults to GG_REAL_UNREAL).
 *
 * THE OWNER'S RULE: DO NOT CHANGE FILES IN THAT REPO. This test only reads. It snapshots the tree before
 * and asserts it is unchanged after (tests/helpers/readOnlyGuard.ts), never runs git on it, and keeps the
 * temp DB, cache and the saved summary under the OS temp folder. Nothing from the project's files is
 * printed or stored: only counts, class names, version numbers and generic error reasons.
 *
 * KNOWN ISSUE (not the Unreal parser): on the owner's Windows machine the vitest worker often dies with
 * 0xC0000005 partway through analysing a folder of about 4,600 files. It reproduces with a plain
 * `access.readBytes` and no parsing (GG_REAL_UNREAL_DIAG=2) and not with all reads skipped (=1); plain
 * Node reads of the same files are fine. Re-run, or point GG_REAL_UNREAL at a sub-folder (under about
 * 1,000 files it completes). Progress is logged to <os temp>/gg-real-unreal-stage.log (ids and sizes only).
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { analyzePending, unrealAnalyzer } from '@/analysis'
import { createIndexer } from '@/indexer'
import { extractFileSpecs } from '@/model/fileSpecs'
import { toStorageSource } from '@/model'
import { createCacheStore, createFileAccess, localAdapter } from '@/storage'

import { bootPayload } from '../helpers/indexMatchesDisk'
import { assertUnchanged, isInside, snapshotTree } from '../helpers/readOnlyGuard'
import { systemTmp } from '../helpers/tmp'

const REAL = process.env.GG_REAL_UNREAL
const GUARD = process.env.GG_REAL_UNREAL_GUARD ?? REAL
const TIMEOUT = 60 * 60_000

type Doc = Record<string, unknown> & { id: string | number }
interface Loose {
  create(a: Record<string, unknown>): Promise<Doc>
  find(a: Record<string, unknown>): Promise<{ docs: Doc[] }>
}
interface MetaRow extends Doc {
  fileRecordId: string
  data?: Record<string, unknown> | null
  error?: string | null
}

let payload: Payload
let L: Loose
let closePayload: (() => Promise<void>) | undefined
const tempDirs: string[] = []

beforeAll(async () => {
  if (!REAL) return
  const booted = await bootPayload()
  payload = booted.payload
  L = payload as unknown as Loose
  closePayload = booted.close
})
afterAll(async () => {
  await closePayload?.()
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1)
const table = (m: Map<string, number>) => Object.fromEntries([...m.entries()].sort((a, b) => b[1] - a[1]))
/** Content-free error key: parser reasons keep their text (digits masked), anything else collapses. */
function errorKey(e: string): string {
  const m = /^unreal: ([^()]*)/.exec(e)
  return m ? `unreal: ${m[1]!.replace(/\d+/g, 'N').trim().slice(0, 80)}` : 'non-parser error'
}

describe.skipIf(!REAL)('real Unreal project (read-only)', () => {
  it(
    'analyses every .uasset without changing the project',
    async () => {
      const root = path.resolve(REAL!)
      const guardRoot = path.resolve(GUARD!)
      expect(fs.statSync(root).isDirectory()).toBe(true)
      expect(isInside(root, guardRoot)).toBe(true)

      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-real-unreal-'))
      tempDirs.push(tmp)
      const cacheDir = path.join(tmp, 'cache')
      fs.mkdirSync(cacheDir)
      // Nothing GameGrid writes may sit inside the project.
      expect(isInside(tmp, guardRoot)).toBe(false)
      expect(isInside(os.tmpdir(), guardRoot)).toBe(false)

      // Stage markers (OS temp folder only) so a native crash of the worker can be located.
      const stage = (s: string) => fs.appendFileSync(path.join(systemTmp(), 'gg-real-unreal-stage.log'), `${new Date().toISOString()} ${s}\n`)
      fs.rmSync(path.join(systemTmp(), 'gg-real-unreal-stage.log'), { force: true })
      stage('start')
      const before = snapshotTree(guardRoot)
      stage(`snapshot ${before.size}`)
      const t0 = Date.now()

      const doc = await L.create({
        collection: 'folder-sources',
        data: { name: 'real-unreal', mappings: { [process.platform]: root }, caseSensitive: 'auto' },
      })
      const source = toStorageSource(doc as never)
      const indexer = createIndexer({ payload, adapter: localAdapter, source, watchMode: 'off' })
      stage('indexing')
      await indexer.reconcile()
      stage('indexed')
      const tIndexed = Date.now()

      const access = createFileAccess({ payload, adapter: localAdapter })
      const cache = createCacheStore({ dir: cacheDir })
      // Wrapped so the temp stage log shows which file (id and size only) was running if the worker dies.
      const traced = {
        ...unrealAnalyzer,
        analyze: async (ctx: Parameters<typeof unrealAnalyzer.analyze>[0]) => {
          stage(`analyze id=${String(ctx.file.id)} size=${String(ctx.file.size)}`)
          // Diagnostics only (crash hunting): 1 = skip all reads, 2 = read the bytes but do not parse.
          const diag = process.env.GG_REAL_UNREAL_DIAG
          if (diag === '1') return { tags: ['unreal'], metadata: { supported: false } }
          if (diag === '2') {
            await ctx.access.readBytes(ctx.file.id, 8 * 1024 * 1024)
            return { tags: ['unreal'], metadata: { supported: false } }
          }
          const r = await unrealAnalyzer.analyze(ctx)
          stage(`done id=${String(ctx.file.id)}`)
          return r
        },
      }
      const reports = await analyzePending({ payload, access, cache, analyzers: [traced] }, { sourceId: String(doc.id), concurrency: 1 })
      await access.close()
      stage('analysed')
      const tAnalyzed = Date.now()

      // ---- gather
      const files = (await L.find({ collection: 'files', where: { sourceId: { equals: String(doc.id) } }, depth: 0, limit: 0, pagination: false })).docs
      const extOf = (d: Doc) => String(d.ext ?? '').toLowerCase().replace(/^\./, '')
      const uassets = files.filter((d) => extOf(d) === 'uasset')
      const umaps = files.filter((d) => extOf(d) === 'umap')
      const rows = (
        await L.find({ collection: 'file-metadata', where: { analyzer: { equals: 'unreal' } }, depth: 0, limit: 0, pagination: false, overrideAccess: true })
      ).docs as MetaRow[]
      const rowByFile = new Map(rows.map((r) => [String(r.fileRecordId), r]))
      const umapRows = (
        await Promise.all(
          umaps.map((u) =>
            L.find({ collection: 'file-metadata', where: { fileRecordId: { equals: String(u.id) } }, depth: 0, limit: 0, pagination: false, overrideAccess: true }),
          ),
        )
      ).flatMap((r) => r.docs)

      let supported = 0
      let unsupported = 0
      let noRow = 0
      let nullClass = 0
      const versions = new Map<string, number>()
      const classes = new Map<string, number>()
      const failures = new Map<string, number>()
      const maxCounts = { names: 0, imports: 0, exports: 0 }
      // AssetRegistryData: the specs of UE5 packages (a wrong summary layout reads the offset as null, silently).
      const specsTotals = { withSpecs: 0, textures: 0, texturesSized: 0, texturesVramSane: 0 }
      for (const f of uassets) {
        const r = rowByFile.get(String(f.id))
        if (!r) {
          noRow++
          continue
        }
        if (r.error) {
          bump(failures, errorKey(r.error))
          continue
        }
        const d = r.data ?? {}
        bump(versions, `legacy=${String(d.legacyVersion)} ue4=${String(d.fileVersionUE4)} ue5=${String(d.fileVersionUE5)} supported=${String(d.supported)}`)
        if (d.supported === true) {
          supported++
          if (typeof d.assetClass === 'string') bump(classes, d.assetClass)
          else nullClass++
          for (const k of ['names', 'imports', 'exports'] as const) maxCounts[k] = Math.max(maxCounts[k], Number(d[k] ?? 0))
          const specs = d.specs !== null && typeof d.specs === 'object' && !Array.isArray(d.specs) ? (d.specs as Record<string, unknown>) : null
          if (specs) specsTotals.withSpecs++
          if (typeof d.assetClass === 'string' && d.assetClass.startsWith('Texture')) {
            specsTotals.textures++
            const px = Number(specs?.width) * Number(specs?.height)
            if (px > 0) {
              specsTotals.texturesSized++
              const vram = extractFileSpecs({ ext: 'uasset' }, [{ analyzer: 'unreal', data: d }]).estimatedVramBytes
              // Between a 12x12 ASTC level and six layers of a 16 B/px float cube chain: only a wrong format reads outside it.
              const layers = Math.max(1, Number(specs?.depth) || 1) * 6
              if (vram !== undefined && vram >= px * 0.1 && vram <= px * 16 * layers * 1.5) specsTotals.texturesVramSane++
            }
          }
        } else unsupported++
      }

      const summary = {
        folderFiles: files.length,
        uassets: uassets.length,
        umaps: umaps.length,
        umapMetadataRows: umapRows.length,
        analysed: uassets.length - noRow,
        supported,
        unsupportedVersion: unsupported,
        parseFailures: table(failures),
        noRow,
        failedInReports: reports.flatMap((r) => r.failed).length,
        versions: table(versions),
        classes: table(classes),
        supportedWithNullAssetClass: nullClass,
        maxCounts,
        specs: specsTotals,
        seconds: { index: Math.round((tIndexed - t0) / 1000), analyse: Math.round((tAnalyzed - tIndexed) / 1000), total: Math.round((tAnalyzed - t0) / 1000) },
      }
      // Saved under the OS temp folder (never in this repo or the project); read it after the run.
      fs.writeFileSync(path.join(systemTmp(), 'gg-real-unreal-summary.json'), JSON.stringify(summary, null, 1))

      assertUnchanged(guardRoot, before)

      // Gate: every .uasset and .umap ends as a row (a result or a recorded error).
      expect(umapRows.length).toBe(umaps.length)
      expect(noRow).toBe(0)

      // UE5 packages must yield their AssetRegistryData specs, and every real texture a physically possible VRAM estimate.
      if (supported > 0) expect(specsTotals.withSpecs, 'supported packages with AssetRegistryData specs').toBeGreaterThan(0)
      if (specsTotals.textures > 0) expect(specsTotals.texturesSized, 'textures with dimensions').toBeGreaterThan(0)
      expect(specsTotals.texturesVramSane, 'textures with a plausible VRAM estimate').toBe(specsTotals.texturesSized)
    },
    TIMEOUT,
  )
})
