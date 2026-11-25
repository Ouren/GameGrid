/** Export-to-authoring links (docs/contracts/integrations-top5.md §4). Matching is by name and folder only. */
import { utimesSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { createIndexer } from '@/indexer'
import { EXPORT_LINKS_ANALYZER, MAX_LINKS, exportsMadeFrom, findExportLinks, linkExports, linkStem, madeFrom } from '@/indexer/exportLinks'
import { effectiveTags, setTagOverride } from '@/model/tags'
import { currentOs, localAdapter } from '@/storage'

import { bootPayload, bytes, findRec, makeEnv, rm, waitFor, write } from '../helpers/indexMatchesDisk'
import { perfBudget } from '../helpers/perfBudget'


const T = 1_700_000_000_000
const f = (id: number, relPath: string, mtimeMs = T) => ({ id, relPath, mtimeMs })
const rules = (files: ReturnType<typeof f>[], id: number) => findExportLinks(files).get(id)?.authoring

describe('linkStem', () => {
  it('ignores case, extension and the version and variant suffixes, even stacked', () => {
    for (const n of ['Hero.glb', 'hero_v12.blend', 'HERO_final.FBX', 'hero_export_low.obj', 'hero_High_v3_final.ma']) expect(linkStem(n), n).toBe('hero')
    expect(linkStem('hero_lowpoly.glb')).toBe('hero_lowpoly')
    expect(linkStem('hero_version.glb')).toBe('hero_version')
    expect(linkStem('_final.glb'), 'a name is never stripped away').toBe('_final')
  })
})

describe('findExportLinks', () => {
  it('links within the same folder, and prefers it over a source folder', () => {
    const files = [f(1, 'models/hero.glb'), f(2, 'models/Hero_v2.blend'), f(3, 'models/source/hero.blend'), f(4, 'models/other.blend')]
    expect(rules(files, 1)).toEqual([{ fileId: 2, rule: 'same-folder' }])
  })

  it('looks in a sibling source/src/work folder, and in a parent named so', () => {
    expect(rules([f(1, 'art/export/hero.fbx'), f(2, 'art/SRC/hero.ma')], 1)).toEqual([{ fileId: 2, rule: 'sibling-source' }])
    expect(rules([f(1, 'exports/hero.png'), f(2, 'work/hero.psd')], 1)).toEqual([{ fileId: 2, rule: 'sibling-source' }])
    expect(rules([f(1, 'art/source/out/hero.obj'), f(2, 'art/source/hero.ztl')], 1)).toEqual([{ fileId: 2, rule: 'parent-source' }])
  })

  it('does not link across unrelated folders, other names, or non-export types', () => {
    expect(findExportLinks([f(1, 'a/hero.glb'), f(2, 'b/hero.blend'), f(3, 'a/deep/source/hero.blend'), f(4, 'hero.blend')]).size).toBe(0)
    expect(findExportLinks([f(1, 'a/hero.jpg'), f(2, 'a/hero.blend'), f(3, 'a/villain.glb')]).size).toBe(0)
    expect(findExportLinks([f(1, 'a/hero.glb'), f(2, 'a/hero.txt')]).size).toBe(0)
  })

  it('is stale only when an authoring file is newer by more than 60 s', () => {
    const stale = (delta: number) => findExportLinks([f(1, 'x.glb'), f(2, 'x.blend', T + delta), f(3, 'x_v1.blend', T - 999_999)]).get(1)!.stale
    expect(stale(60_000)).toBe(false)
    expect(stale(60_001)).toBe(true)
    expect(stale(-120_000)).toBe(false)
  })

  it('keeps only the newest links when there are very many', () => {
    const files = [f(0, 'x.glb'), ...Array.from({ length: 100 }, (_, i) => f(i + 1, `x_v${i}.blend`, T + i))]
    const got = rules(files, 0)!
    expect(got).toHaveLength(MAX_LINKS)
    expect(got[0].fileId).toBe(100)
  })

  it('matches 50k files in under 5 s, including a pile of same-named saves', () => {
    const files = []
    for (let i = 0; i < 20_000; i++) files.push(f(i, `p${i % 200}/export/a${i}.glb`), f(100_000 + i, `p${i % 200}/source/a${i}.blend`))
    for (let i = 0; i < 5_000; i++) files.push(f(200_000 + i, `pile/export/b_v${i}.fbx`), f(300_000 + i, `pile/source/b_v${i}.ma`, T + i))
    const t0 = performance.now()
    const links = findExportLinks(files)
    expect(performance.now() - t0).toBeLessThan(perfBudget(5000))
    expect(links.size).toBe(25_000)
  })
})

describe('linkExports on an index', () => {
  let payload: Payload
  let close: () => Promise<void>
  beforeAll(async () => {
    ;({ payload, close } = await bootPayload())
  })
  afterAll(async () => {
    await close?.()
  })

  it('stores links, tags stale exports without touching user overrides, and cleans up', async () => {
    const env = makeEnv('exportlinks')
    const at = (rel: string, seconds: number) => utimesSync(path.join(env.root, rel), seconds, seconds)
    write(env.root, 'export/hero.glb', bytes(1, 16))
    write(env.root, 'source/hero_v3.blend', bytes(2, 16))
    write(env.root, 'export/rock.png', bytes(3, 16))
    write(env.root, 'export/rock.psd', bytes(4, 16))
    at('export/hero.glb', 1_700_000_000)
    at('source/hero_v3.blend', 1_700_003_600)
    at('export/rock.png', 1_700_000_000)
    at('export/rock.psd', 1_700_000_000)
    const indexer = createIndexer({ payload, adapter: localAdapter, source: env.source, watchMode: 'off' })
    const rec = async (rel: string) => (await findRec(payload, env.sourceId, rel))!
    const target = async (rel: string) => ({ relationTo: 'files' as const, value: (await rec(rel)).id })
    const tags = async (rel: string) => (await effectiveTags(payload, await target(rel))).map((t) => t.name)
    const meta = async (rel: string) =>
      (
        await payload.find({
          collection: 'file-metadata',
          where: { and: [{ fileRecordId: { equals: String((await rec(rel)).id) } }, { analyzer: { equals: EXPORT_LINKS_ANALYZER } }] },
          depth: 0,
        })
      ).docs[0]
    try {
      await indexer.reconcile()
      expect(await linkExports(payload, env.sourceId)).toEqual({ linked: 2, stale: 1, updated: 2 })
      const blend = await rec('source/hero_v3.blend')
      expect((await meta('export/hero.glb'))!.data).toEqual({ authoring: [{ fileId: blend.id, rule: 'sibling-source' }] })
      expect(await tags('export/hero.glb')).toEqual(['stale-export'])
      expect(await tags('export/rock.png')).toEqual([])
      expect(await madeFrom(payload, (await rec('export/hero.glb')).id)).toEqual([{ fileId: blend.id, rule: 'sibling-source' }])
      expect(await madeFrom(payload, blend.id)).toEqual([])
      expect(await exportsMadeFrom(payload, blend.id)).toEqual([{ fileId: (await rec('export/hero.glb')).id, rule: 'sibling-source' }])
      expect((await linkExports(payload, env.sourceId)).updated, 'a second run writes nothing').toBe(0)

      // The user hides the tag on one export and adds it to another: both survive re-linking.
      await setTagOverride(payload, await target('export/hero.glb'), 'stale-export', 'remove')
      await setTagOverride(payload, await target('export/rock.png'), 'stale-export', 'add')
      await linkExports(payload, env.sourceId)
      expect(await tags('export/hero.glb')).toEqual([])
      expect(await tags('export/rock.png')).toEqual(['stale-export'])
      await setTagOverride(payload, await target('export/hero.glb'), 'stale-export', null)
      await setTagOverride(payload, await target('export/rock.png'), 'stale-export', null)

      // Re-exporting clears the tag.
      write(env.root, 'export/hero.glb', bytes(9, 20))
      at('export/hero.glb', 1_700_007_200)
      await indexer.reconcile()
      expect(await linkExports(payload, env.sourceId)).toMatchObject({ stale: 0, updated: 1 })
      expect(await tags('export/hero.glb')).toEqual([])

      // The authoring file goes away: the links go with it.
      at('source/hero_v3.blend', 1_700_100_000)
      await indexer.reconcile()
      await linkExports(payload, env.sourceId)
      expect(await tags('export/hero.glb')).toEqual(['stale-export'])
      rm(env.root, 'source/hero_v3.blend')
      await indexer.reconcile()
      expect(await linkExports(payload, env.sourceId)).toMatchObject({ linked: 1, stale: 0 })
      expect(await meta('export/hero.glb')).toBeUndefined()
      expect(await tags('export/hero.glb')).toEqual([])
    } finally {
      await indexer.stop()
      env.cleanup()
    }
  }, 60_000)

  it('the running app links after a scan', async () => {
    const runtime = await import('@/runtime')
    const env = makeEnv('exportlinks-runtime')
    write(env.root, 'hero.glb', bytes(1, 16))
    write(env.root, 'hero.blend', bytes(2, 16))
    utimesSync(path.join(env.root, 'hero.glb'), 1_700_000_000, 1_700_000_000)
    const source = await payload.create({ collection: 'folder-sources', data: { name: 'linked', mappings: { [currentOs()]: env.root }, caseSensitive: 'auto' } })
    try {
      await runtime.startRuntime(payload)
      await waitFor(
        async () => {
          const glb = await findRec(payload, String(source.id), 'hero.glb')
          return !!glb && (await effectiveTags(payload, { relationTo: 'files', value: glb.id })).some((t) => t.name === 'stale-export')
        },
        { timeoutMs: 40_000, description: 'hero.glb to be tagged stale-export' },
      )
    } finally {
      await runtime.stopRuntime()
      env.cleanup()
    }
  }, 60_000)

  it('a run over 50k unchanged index rows takes under 5 s', async () => {
    const env = makeEnv('exportlinks-big')
    const client = (payload.db as unknown as { client: { execute(sql: string): Promise<unknown> } }).client
    const sid = String(env.sourceId)
    // Inserted directly: 50k creates through Payload would take minutes and test nothing here.
    // The database is the test's own temporary one, thrown away afterwards.
    await client.execute(`
      WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 49999)
      INSERT INTO files (source_id, rel_path, identity_key, name, ext, kind, class, asset_type, size, mtime_ms, status, first_seen_at, last_seen_at)
      SELECT '${sid}', printf('big/f%d.dat', i), printf('big/f%d.dat', i), printf('f%d.dat', i), 'dat', 'file', 'asset', 'other', 1, 1, 'present', 'x', 'x' FROM n`)
    try {
      const t0 = performance.now()
      expect(await linkExports(payload, sid)).toEqual({ linked: 0, stale: 0, updated: 0 })
      const ms = performance.now() - t0
      console.log(`linkExports over 50k rows: ${Math.round(ms)} ms`)
      expect(ms).toBeLessThan(perfBudget(5000))
    } finally {
      env.cleanup()
    }
  }, 60_000)
})
