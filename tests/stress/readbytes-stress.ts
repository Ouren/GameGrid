/**
 * Stress harness for the 0xC0000005 investigation: large reads interleaved with database work,
 * run in PLAIN NODE (via tsx), not in vitest, so the layers can be told apart.
 *
 *   npx tsx tests/stress/readbytes-stress.ts
 *
 * Environment:
 *   STRESS_ROOT   folder to read (default: the owner's Unreal Content; READ-ONLY, guarded)
 *   STRESS_MODE   fs | adapter | db | access | access+writes | analyze      (default access+writes)
 *   STRESS_CONC   concurrent readers (default 4)
 *   STRESS_LIMIT  stop after this many files (default: all)
 *   STRESS_EXT    only this extension (default uasset)
 *   STRESS_GC     'yes' to call global.gc() every 250 files (run with --expose-gc)
 *
 * Everything GameGrid writes (database, cache) goes to the OS temp folder. The root is never written to:
 * a snapshot taken before is compared with one taken after.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { assertUnchanged, snapshotTree } from '../helpers/readOnlyGuard'

// No built-in default: the owner's real project path must never be committed. Set STRESS_ROOT (or GG_REAL_UNREAL).
const ROOT = process.env.STRESS_ROOT ?? process.env.GG_REAL_UNREAL ?? ''
if (!ROOT) {
  console.error('Set STRESS_ROOT (or GG_REAL_UNREAL) to the folder to stress-read.')
  process.exit(2)
}
const MODE = process.env.STRESS_MODE ?? 'access+writes'
const CONC = Number(process.env.STRESS_CONC ?? 4)
const LIMIT = Number(process.env.STRESS_LIMIT ?? Infinity)
const EXT = (process.env.STRESS_EXT ?? 'uasset').toLowerCase()
const GC = process.env.STRESS_GC === 'yes'
const MAX = 64 * 1024 * 1024

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-stress-'))
const log = (...a: unknown[]) => fs.appendFileSync(path.join(tmp, 'progress.log'), a.join(' ') + '\n') // survives a crash
const say = (s: string) => {
  console.log(s)
  log(s)
}
const mb = (n: number) => Math.round(n / 1048576)
const mem = () => {
  const m = process.memoryUsage()
  return `rss ${mb(m.rss)} MB, heap ${mb(m.heapUsed)} MB, external ${mb(m.external)} MB, arrayBuffers ${mb(m.arrayBuffers)} MB`
}

async function pool<T>(items: T[], conc: number, fn: (x: T, i: number) => Promise<void>) {
  let next = 0
  await Promise.all(
    Array.from({ length: conc }, async () => {
      while (next < items.length) {
        const i = next++
        await fn(items[i], i)
      }
    }),
  )
}

function listFiles(root: string, ext: string): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile() && p.toLowerCase().endsWith('.' + ext)) out.push(p)
    }
  }
  walk(root)
  return out
}

async function main() {
  say(`mode=${MODE} conc=${CONC} root=${ROOT} ext=${EXT} limit=${LIMIT} node=${process.version} tmp=${tmp}`)
  say(`start: ${mem()}; free system MB ${mb(os.freemem())}`)
  const before = snapshotTree(ROOT)
  say(`snapshot: ${before.size} entries`)
  const t0 = Date.now()
  let bytes = 0
  let done = 0
  const tick = (n: number) => {
    bytes += n
    done++
    if (done % 250 === 0) {
      say(`  ${done} files, ${mb(bytes)} MB read, ${((Date.now() - t0) / 1000).toFixed(0)} s, ${mem()}, free ${mb(os.freemem())} MB`)
      if (GC && global.gc) global.gc()
    }
  }

  if (MODE === 'fs') {
    const files = listFiles(ROOT, EXT).slice(0, LIMIT)
    say(`${files.length} files`)
    await pool(files, CONC, async (f) => {
      const st = fs.statSync(f)
      if (st.size > MAX) return tick(0)
      const buf = await fs.promises.readFile(f)
      tick(buf.length)
    })
  } else {
    process.env.DATABASE_URL = `file:${path.join(tmp, 'stress.db').replaceAll(path.sep, '/')}`
    process.env.PAYLOAD_SECRET ||= 'stress'
    process.env.GG_CACHE_DIR = path.join(tmp, 'cache')
    const { getPayload } = await import('payload')
    const { default: config } = await import('../../src/payload.config')
    const payload = await getPayload({ config: await config })
    const { createIndexer } = await import('../../src/indexer')
    const { createFileAccess, localAdapter, currentOs } = await import('../../src/storage')
    const mappings = { [currentOs()]: ROOT }
    // Index only the files we are about to read: ignore everything, then take the extension back.
    const ignore = ['*', `!*/`, `!*.${EXT}`]
    const src = await payload.create({ collection: 'folder-sources', data: { name: 'stress', mappings, caseSensitive: 'auto', ignore } as never })
    const source = { id: String(src.id), name: 'stress', caseSensitive: 'auto' as const, mappings, ignore }
    const indexer = createIndexer({ payload, adapter: localAdapter, source, watchMode: 'off' })
    say(`indexing...`)
    const report = await indexer.reconcile()
    say(`indexed: ${JSON.stringify(report)}; ${mem()}`)
    const docs = (await payload.find({ collection: 'files', limit: 0, pagination: false, depth: 0, select: { id: true, size: true, relPath: true } })).docs.slice(0, LIMIT)
    say(`${docs.length} file records`)
    const access = createFileAccess({ payload, adapter: localAdapter })

    if (MODE === 'db') {
      await pool(docs, CONC, async (d) => {
        await payload.findByID({ collection: 'files', id: d.id, depth: 0 })
        tick(0)
      })
    } else if (MODE === 'adapter') {
      const root = await localAdapter.mount(source)
      await pool(docs, CONC, async (d) => {
        if (d.size > MAX) return tick(0)
        const b = await root.readBytes(d.relPath as never, MAX)
        tick(b.length)
      })
    } else if (MODE === 'writes') {
      // database writes only: no file reads at all
      await pool(docs, CONC, async (d) => {
        await payload
          .create({
            collection: 'file-metadata',
            data: { fileRecordId: String(d.id), analyzer: 'stress-w', analyzerVersion: 1, checksum: 'x'.repeat(64), data: { size: d.size }, analyzedAt: new Date().toISOString() } as never,
          })
          .catch(() => undefined)
        tick(0)
      })
    } else if (MODE === 'access+hash') {
      // reads and a JS-side hash, no database writes
      await pool(docs, CONC, async (d) => {
        if (d.size > MAX) return tick(0)
        const b = await access.readBytes(d.id, MAX)
        crypto.createHash('sha256').update(b).digest('hex')
        tick(b.length)
      })
    } else if (MODE === 'access' || MODE === 'access+writes') {
      await pool(docs, CONC, async (d) => {
        if (d.size > MAX) return tick(0)
        const b = await access.readBytes(d.id, MAX)
        if (MODE === 'access+writes') {
          const h = crypto.createHash('sha256').update(b).digest('hex')
          await payload
            .create({
              collection: 'file-metadata',
              data: { fileRecordId: String(d.id), analyzer: `stress-${done % 7}`, analyzerVersion: 1, checksum: h, data: { size: b.length }, analyzedAt: new Date().toISOString() } as never,
            })
            .catch(() => undefined)
        }
        tick(b.length)
      })
    } else if (MODE === 'analyze') {
      const { analyzePending, defaultAnalyzers } = await import('../../src/analysis')
      const { createCacheStore } = await import('../../src/storage')
      const reports = await analyzePending({ payload, access, cache: createCacheStore(), analyzers: defaultAnalyzers }, { concurrency: CONC })
      done = reports.length
    } else {
      throw new Error(`unknown STRESS_MODE ${MODE}`)
    }
    await access.close()
    await payload.destroy?.()
  }

  say(`DONE ${done} files, ${mb(bytes)} MB in ${((Date.now() - t0) / 1000).toFixed(0)} s; ${mem()}`)
  assertUnchanged(ROOT, before)
  say('read-only check: the root is unchanged')
}

main().then(
  () => {
    // A finished run leaves nothing behind. A failed or crashed one keeps its folder: progress.log says how far it got.
    if (process.env.GG_KEEP_TMP !== '1') fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
    process.exit(0)
  },
  (e) => {
    say(`FAILED: ${e instanceof Error ? e.stack : e}`)
    process.exit(1)
  },
)
