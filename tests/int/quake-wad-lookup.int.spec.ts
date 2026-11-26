/**
 * Where a map's WADs and palette file are (docs/engines/quake.md §2.5 steps 1 and 2, §2.6). End to
 * end with the real indexer, analyzers, database and FileAccess on files we write, then the bounds and
 * hostile rows against a stand-in FileAccess. Only records are looked at: no file is ever opened.
 */
import fs from 'fs'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { analyzePending, defaultAnalyzers } from '@/analysis'
import { createIndexer } from '@/indexer'
import { toStorageSource } from '@/model'
import { findQuakeTextureFiles, QUAKE_WAD_LOOKUP, wadRefName, type QuakeTextureFiles } from '@/preview/quakeWads'
import { createCacheStore, createFileAccess, localAdapter } from '@/storage'
import { resolveRef, type FileAccess, type FileDoc } from '@/storage/fileAccess'

import { boxBrush, mapText, worldspawn } from '../helpers/fixturesQuake'
import { bootPayload, makeEnv, type Env } from '../helpers/indexMatchesDisk'

type Doc = Record<string, unknown> & { id: string | number }
interface Loose {
  create(a: Record<string, unknown>): Promise<Doc>
  find(a: Record<string, unknown>): Promise<{ docs: Doc[] }>
  findByID(a: Record<string, unknown>): Promise<Doc>
}

const mapWith = (wad: string) => mapText([worldspawn([boxBrush()], [['wad', wad]])])
/** Not a WAD: bytes are never read by the lookup. */
const WAD = 'bytes are never read here'
/** Plainly not anybody's colours: one letter, 768 times. */
const PAL = 'p'.repeat(768)

const FILES: Record<string, string> = {
  // ---- list order, absolute entries, names that are nowhere.
  'order/maps/level.map': mapWith('C:\\Users\\someone\\quake\\b.wad;/home/someone/a.wad;gone.wad;../up/c.wad'),
  'order/maps/a.wad': WAD,
  'order/textures/b.wad': WAD,
  'order/c.wad': WAD,

  // ---- folder precedence, one name for each step of the order.
  'prec/p/maps/level.map': mapWith('here.wad;inwads.wad;intex.wad;up.wad;upwads.wad;uptex.wad'),
  'prec/p/maps/here.wad': WAD,
  'prec/p/maps/wads/here.wad': WAD,
  'prec/p/maps/wads/inwads.wad': WAD,
  'prec/p/maps/textures/inwads.wad': WAD,
  'prec/p/maps/textures/intex.wad': WAD,
  'prec/p/intex.wad': WAD,
  'prec/p/up.wad': WAD,
  'prec/p/wads/up.wad': WAD,
  'prec/p/wads/upwads.wad': WAD,
  'prec/p/textures/upwads.wad': WAD,
  'prec/p/textures/uptex.wad': WAD,
  'prec/uptex.wad': WAD,

  // ---- four parents and no more; other folders are never searched.
  'deep/a/b/c/d/e/far.map': mapWith('four.wad;five.wad;other.wad'),
  'deep/a/wads/four.wad': WAD,
  'deep/wads/five.wad': WAD,
  'deep/a/b/c/d/e/gfx/other.wad': WAD,

  // ---- a relative entry: only its file name was stored.
  'rel/maps/level.map': mapWith('../gfx/rel.wad'),
  'rel/gfx/rel.wad': WAD,

  // ---- names a reference would read differently, and names that are not WADs.
  'odd/level.map': mapWith('100%.wad;#1.wad;a%41.wad;Upper.WAD;secret.png;run.gd;noext'),
  'odd/100%.wad': WAD,
  'odd/#1.wad': WAD,
  'odd/a%41.wad': WAD,
  'odd/aA.wad': WAD,
  'odd/Upper.WAD': WAD,
  'odd/secret.png': WAD,
  'odd/run.gd': 'extends Node\n',
  'odd/noext': WAD,

  // ---- palettes.
  'pal/near/maps/level.map': mapWith(''),
  'pal/near/maps/palette.lmp': PAL,
  'pal/near/gfx/palette.lmp': PAL,
  'pal/gfxfirst/level.map': mapWith(''),
  'pal/gfxfirst/gfx/palette.lmp': PAL,
  'pal/gfxfirst/palette.lmp': PAL,
  'pal/sizes/maps/level.map': mapWith(''),
  'pal/sizes/maps/gfx/palette.lmp': 'p'.repeat(767),
  'pal/sizes/maps/palette.lmp': 'p'.repeat(769),
  'pal/sizes/gfx/palette.lmp': '',
  'pal/sizes/palette.lmp': PAL,
  'pal/none/level.map': mapWith(''),
  'pal/none/wads/palette.lmp': PAL,
  'pal/none/textures/palette.lmp': PAL,
  'pal/none/other.lmp': PAL,
  // The plugin ships a palette; maps and palettes under any addons/ folder must not meet.
  'pal/plug/Addons/func_godot/sub/level.map': mapWith('plugin.wad'),
  'pal/plug/Addons/func_godot/sub/palette.lmp': PAL,
  'pal/plug/Addons/func_godot/gfx/palette.lmp': PAL,
  'pal/plug/Addons/palette.lmp': PAL,
  'pal/plug/palette.lmp': PAL,
  'pal/only/ADDONS/x/level.map': mapWith(''),
  'pal/only/ADDONS/x/palette.lmp': PAL,
  'pal/only/ADDONS/gfx/palette.lmp': PAL,
  'pal/far/a/b/c/d/e/level.map': mapWith(''),
  'pal/far/palette.lmp': PAL,
}

let payload: Payload
let L: Loose
let closePayload: () => Promise<void>
let env: Env
let sourceId: string
let access: FileAccess
const opened: unknown[] = []
const previousDir = process.env.GG_WORKER_DIR

const record = async (relPath: string) => {
  const found = (await L.find({ collection: 'files', where: { and: [{ sourceId: { equals: sourceId } }, { relPath: { equals: relPath } }] }, limit: 1, depth: 0 })).docs[0]
  if (!found) throw new Error(`no record for ${relPath}`)
  return found as unknown as FileDoc
}
const relPathOf = async (id: string | number) => String((await L.findByID({ collection: 'files', id, depth: 0 })).relPath)
const rowData = async (id: string | number) => {
  const row = (await L.find({ collection: 'file-metadata', where: { and: [{ fileRecordId: { equals: String(id) } }, { analyzer: { equals: 'quake-map' } }] }, limit: 1, depth: 0 })).docs[0]
  if (!row) throw new Error('the map was not analyzed')
  return row.data
}

/** The lookup on a map exactly as the real analyzer stored it. */
async function lookup(relPath: string): Promise<QuakeTextureFiles> {
  const file = await record(relPath)
  return findQuakeTextureFiles(access, file, await rowData(file.id))
}
/** WAD name to the relative path chosen for it, in the order returned. */
const chosen = async (r: QuakeTextureFiles) => Promise.all(r.wads.map(async (w) => [w.name, await relPathOf(w.fileRecordId)] as const))
const paletteOf = async (relPath: string) => {
  const { palette } = await lookup(relPath)
  return palette.state === 'found' ? relPathOf(palette.fileRecordId) : palette.state
}

beforeAll(async () => {
  delete process.env.GG_WORKER_DIR
  const booted = await bootPayload()
  payload = booted.payload
  L = payload as unknown as Loose
  closePayload = booted.close
  env = makeEnv('quake-wads')
  for (const [rel, text] of Object.entries(FILES)) {
    const abs = path.join(env.root, ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, text)
  }
  sourceId = String((await L.create({ collection: 'folder-sources', data: { name: env.sourceId, mappings: { [process.platform]: env.root }, caseSensitive: 'auto' } })).id)
  const doc = await L.findByID({ collection: 'folder-sources', id: sourceId, depth: 0 })
  const indexer = createIndexer({ payload, adapter: localAdapter, source: toStorageSource(doc as never), watchMode: 'off' })
  await indexer.reconcile()
  await indexer.stop()
  const real = createFileAccess({ payload, adapter: localAdapter })
  await analyzePending({ payload, access: real, cache: createCacheStore({ dir: path.join(env.base, 'cache') }), analyzers: defaultAnalyzers }, { sourceId })
  access = {
    ...real,
    openRead: async (id, range) => {
      opened.push(id)
      return real.openRead(id, range)
    },
    readBytes: async (id, max) => {
      opened.push(id)
      return real.readBytes(id, max)
    },
  }
}, 240_000)

afterAll(async () => {
  await access?.close()
  await closePayload?.()
  env?.cleanup()
  if (previousDir !== undefined) process.env.GG_WORKER_DIR = previousDir
})

describe('WADs named by the map', () => {
  it('gives the files in the order of the list, and names the ones that are nowhere', async () => {
    const got = await lookup('order/maps/level.map')
    expect(await chosen(got)).toEqual([
      ['b.wad', 'order/textures/b.wad'],
      ['a.wad', 'order/maps/a.wad'],
      ['c.wad', 'order/c.wad'],
    ])
    expect(got.wads.map((w) => w.position)).toEqual([0, 1, 3])
    expect(got.wads.map((w) => w.size)).toEqual([WAD.length, WAD.length, WAD.length])
    expect(got).toMatchObject({ missing: ['gone.wad'], unsearched: [], refused: [], stoppedEarly: false })
  })

  it('takes the map folder, then wads/, then textures/, then the same three in each parent', async () => {
    expect(await chosen(await lookup('prec/p/maps/level.map'))).toEqual([
      ['here.wad', 'prec/p/maps/here.wad'],
      ['inwads.wad', 'prec/p/maps/wads/inwads.wad'],
      ['intex.wad', 'prec/p/maps/textures/intex.wad'],
      ['up.wad', 'prec/p/up.wad'],
      ['upwads.wad', 'prec/p/wads/upwads.wad'],
      ['uptex.wad', 'prec/p/textures/uptex.wad'],
    ])
  })

  it('goes four parents up, no further, and into no other folder', async () => {
    const got = await lookup('deep/a/b/c/d/e/far.map')
    expect(await chosen(got)).toEqual([['four.wad', 'deep/a/wads/four.wad']])
    expect(got).toMatchObject({ missing: ['five.wad', 'other.wad'], stoppedEarly: false })
  })

  it('cannot follow the folder of a relative entry: the row keeps file names only', async () => {
    expect(await lookup('rel/maps/level.map')).toMatchObject({ wads: [], missing: ['rel.wad'], stoppedEarly: false })
  })

  it('takes names literally and looks up only .wad names', async () => {
    const got = await lookup('odd/level.map')
    expect(await chosen(got)).toEqual([
      ['100%.wad', 'odd/100%.wad'],
      ['#1.wad', 'odd/#1.wad'],
      ['a%41.wad', 'odd/a%41.wad'],
      ['Upper.WAD', 'odd/Upper.WAD'],
    ])
    expect(got).toMatchObject({ missing: [], refused: ['secret.png', 'run.gd', 'noext'], stoppedEarly: false })
  })

  it('opens no file at all', async () => {
    opened.length = 0
    await lookup('order/maps/level.map')
    await lookup('pal/near/maps/level.map')
    expect(opened).toEqual([])
  })

  it('accepts only plain file names ending in .wad', () => {
    for (const name of ['a.wad', 'A.WAD', 'my textures (2).wad', '100%.wad', 'what?.wad', 'Ünï.wad', '..wad']) expect(wadRefName(name), name).toBe(name)
    for (const name of ['', '.', '..', 'a', 'a.wad.exe', 'a.gd', '../a.wad', 'x/a.wad', 'x\\a.wad', 'c:a.wad', 'file:a.wad', 'a\u0000.wad', 'a\n.wad', `${'a'.repeat(300)}.wad`, null, 5, {}, ['a.wad']]) {
      expect(wadRefName(name), String(name)).toBeNull()
    }
  })
})

describe('the palette file', () => {
  it('is the nearest one: the map folder before a parent, gfx/ before the folder itself', async () => {
    expect(await paletteOf('pal/near/maps/level.map')).toBe('pal/near/maps/palette.lmp')
    expect(await paletteOf('pal/gfxfirst/level.map')).toBe('pal/gfxfirst/gfx/palette.lmp')
  })

  it('must be exactly 768 bytes by its record', async () => {
    expect(await paletteOf('pal/sizes/maps/level.map')).toBe('pal/sizes/palette.lmp')
  })

  it('is looked for only as gfx/palette.lmp or palette.lmp', async () => {
    expect(await paletteOf('pal/none/level.map')).toBe('none')
  })

  it('is never taken from under addons/, in any case and at any depth', async () => {
    expect(await paletteOf('pal/plug/Addons/func_godot/sub/level.map')).toBe('pal/plug/palette.lmp')
    expect(await paletteOf('pal/only/ADDONS/x/level.map')).toBe('none')
  })

  it('stops four parents up', async () => {
    expect(await paletteOf('pal/far/a/b/c/d/e/level.map')).toBe('none')
  })
})

// ------------------------------------------------------------------ bounds, against a stand-in

const MAP = { id: 1, relPath: 'r/a/b/c/d/e/f/level.map' }

/** Answers references from a set of root-relative paths; every reference goes through resolveRef. */
function standIn(files: string[] = [], onCall: (n: number) => void | Promise<unknown> = () => {}) {
  const calls: string[][] = []
  const have = new Map(files.map((f, i) => [f, i + 100]))
  const fake = {
    resolveSiblings: async (_id: string | number, refs: readonly string[]) => {
      calls.push([...refs])
      await onCall(calls.length)
      return refs.map((ref) => {
        const rel = resolveRef(MAP.relPath, ref)
        const id = have.get(rel)
        return id === undefined ? null : ({ id, relPath: rel, size: rel.endsWith('.lmp') ? 768 : 10 } as FileDoc)
      })
    },
  } as unknown as FileAccess
  return { access: fake, calls, refs: () => calls.flat() }
}
const names = (n: number) => Array.from({ length: n }, (_, i) => `w${i}.wad`)
const row = (wads: unknown) => ({ kind: 'quake-map', wads })
const accounted = (r: QuakeTextureFiles) => [...r.wads.map((w) => w.name), ...r.missing, ...r.unsearched, ...r.refused].sort()

describe('bounds', () => {
  it('asks in batches, at most 64 entries and 2,000 references', async () => {
    const s = standIn()
    const got = await findQuakeTextureFiles(s.access, MAP, row(names(64)))
    expect(QUAKE_WAD_LOOKUP).toMatchObject({ wads: 64, refs: 2000, parents: 4 })
    expect(s.refs()).toHaveLength(10 + 64 * 15)
    expect(s.calls.length).toBeLessThanOrEqual(6)
    expect(got.missing).toHaveLength(64)
    expect(got.stoppedEarly).toBe(false)
  })

  it('does not ask again for a name already found', async () => {
    const s = standIn(['r/a/b/c/d/e/f/w0.wad'])
    await findQuakeTextureFiles(s.access, MAP, row(names(2)))
    expect(s.refs().filter((r) => r.endsWith('w0.wad'))).toEqual(['w0.wad', 'wads/w0.wad', 'textures/w0.wad'])
  })

  it('reads no more than 64 entries of a row, and says that it stopped early', async () => {
    const s = standIn()
    const got = await findQuakeTextureFiles(s.access, MAP, row(names(1000)))
    expect(got.missing).toHaveLength(64)
    expect(got.stoppedEarly).toBe(true)
    expect(s.refs().some((r) => r.endsWith('w64.wad'))).toBe(false)
  })

  it('stops at the reference budget: names not looked for are unsearched, not missing', async () => {
    const s = standIn(['r/a/b/c/d/e/f/w0.wad'])
    const got = await findQuakeTextureFiles(s.access, MAP, row(names(5)), { refs: 10 + 15 + 7 })
    expect(s.refs().length).toBeLessThanOrEqual(32)
    expect(got.wads.map((w) => w.name)).toEqual(['w0.wad'])
    expect(got.missing).toEqual([])
    expect(got.unsearched).toEqual(['w1.wad', 'w2.wad', 'w3.wad', 'w4.wad'])
    expect(got.stoppedEarly).toBe(true)
  })

  it('cannot be given a larger budget or more time than the caps', async () => {
    const s = standIn()
    await findQuakeTextureFiles(s.access, MAP, row(names(64)), { refs: 1_000_000, totalMs: 1e12 })
    expect(s.refs().length).toBeLessThanOrEqual(2000)
    for (const bad of [-5, Number.NaN]) {
      const got = await findQuakeTextureFiles(standIn().access, MAP, row(names(2)), { refs: bad, totalMs: bad })
      expect(got).toMatchObject({ wads: [], missing: [], unsearched: ['w0.wad', 'w1.wad'], stoppedEarly: true, palette: { state: 'unsearched' } })
    }
  })

  it('never climbs out of the root, for a map at any depth', async () => {
    for (const relPath of ['level.map', 'a/level.map', 'a/b/level.map', MAP.relPath]) {
      const s = standIn()
      await findQuakeTextureFiles(s.access, { id: 1, relPath }, row(['x.wad']))
      for (const ref of s.refs()) expect(() => resolveRef(relPath, ref), `${relPath} ${ref}`).not.toThrow()
      const depth = relPath.split('/').length - 1
      expect(s.refs().filter((r) => r.endsWith('x.wad'))).toHaveLength(3 * (Math.min(depth, 4) + 1))
    }
  })

  it('keeps what it found when a later query fails, and never rejects', async () => {
    const s = standIn(['r/a/b/c/d/e/f/w0.wad'], (n) => {
      if (n >= 3) throw new Error('the database went away')
    })
    const got = await findQuakeTextureFiles(s.access, MAP, row(names(2)))
    expect(got.wads.map((w) => w.name)).toEqual(['w0.wad'])
    expect(got).toMatchObject({ missing: [], unsearched: ['w1.wad'], stoppedEarly: true })
  })

  it('still searches for WADs when only the palette query fails', async () => {
    const s = standIn(['r/a/b/c/d/e/f/w0.wad'], (n) => {
      if (n === 1) throw new Error('once')
    })
    const got = await findQuakeTextureFiles(s.access, MAP, row(['w0.wad']))
    expect(got).toMatchObject({ palette: { state: 'unsearched' }, missing: [], unsearched: [], stoppedEarly: false })
    expect(got.wads).toHaveLength(1)
  })

  it('never rejects when every call throws at once', async () => {
    const broken = {
      resolveSiblings: () => {
        throw new Error('not even a promise')
      },
    } as unknown as FileAccess
    expect(await findQuakeTextureFiles(broken, MAP, row(['a.wad']))).toEqual({ wads: [], missing: [], unsearched: ['a.wad'], refused: [], stoppedEarly: true, palette: { state: 'unsearched' } })
  })

  it('does not hang on a query that never answers', async () => {
    const s = standIn([], () => new Promise(() => {}))
    const started = performance.now()
    const got = await findQuakeTextureFiles(s.access, MAP, row(names(3)), { totalMs: 80 })
    expect(performance.now() - started).toBeLessThan(2000)
    expect(got).toMatchObject({ unsearched: names(3), missing: [], stoppedEarly: true, palette: { state: 'unsearched' } })
  })

  it('looks at the clock between queries that settle without letting a timer run', async () => {
    const s = standIn([], () => {
      const until = performance.now() + 60
      while (performance.now() < until) {
        /* busy, as a chain of database queries settling in microtasks */
      }
    })
    const got = await findQuakeTextureFiles(s.access, MAP, row(names(3)), { totalMs: 100 })
    expect(s.calls.length).toBeLessThanOrEqual(3)
    expect(got).toMatchObject({ unsearched: names(3), missing: [], stoppedEarly: true })
  })
})

describe('hostile rows', () => {
  it.each<[string, unknown]>([
    ['no row data', undefined],
    ['null', null],
    ['a string', 'a.wad'],
    ['a list', ['a.wad']],
    ['another analyzer', { kind: 'quake-wad', wads: ['a.wad'] }],
    ['a too complex map', { kind: 'quake-map', tooComplex: true }],
    ['wads that are no list', row('a.wad')],
  ])('%s: no WADs, and the palette is still looked for', async (_label, data) => {
    const got = await findQuakeTextureFiles(standIn(['r/a/b/palette.lmp']).access, MAP, data)
    expect(got).toMatchObject({ wads: [], missing: [], unsearched: [], refused: [], stoppedEarly: false, palette: { state: 'found' } })
  })

  it('gives one file once, however often the row names it', async () => {
    const got = await findQuakeTextureFiles(standIn(['r/a/b/c/d/e/f/a.wad']).access, MAP, row(['a.wad', 'a.wad']))
    expect(got.wads).toHaveLength(1)
  })

  it('keeps the second spelling of a file on its one entry, so that no name is lost', async () => {
    // A folder that ignores case: both spellings reach one record.
    const folds = {
      resolveSiblings: async (_id: string | number, refs: readonly string[]) =>
        refs.map((ref) => (resolveRef(MAP.relPath, ref).toLowerCase() === 'r/a/b/c/d/e/f/a.wad' ? ({ id: 7, relPath: 'r/a/b/c/d/e/f/a.wad', size: 10 } as FileDoc) : null)),
    } as unknown as FileAccess
    const got = await findQuakeTextureFiles(folds, MAP, row(['A.wad', 'b.wad', 'a.wad']))
    expect(got.wads).toEqual([{ name: 'A.wad', aliases: ['a.wad'], position: 0, fileRecordId: 7, size: 10 }])
    expect(got.missing).toEqual(['b.wad'])
    expect([...got.wads.flatMap((w) => [w.name, ...(w.aliases ?? [])]), ...got.missing].sort()).toEqual(['A.wad', 'a.wad', 'b.wad'])
  })

  it.each([2999.5, 0.5, 1.5])('never rejects a time limit with a fraction (%d)', async (totalMs) => {
    await expect(findQuakeTextureFiles(standIn().access, MAP, row(['a.wad']), { totalMs, refs: 25.7 })).resolves.toMatchObject({ wads: [] })
  })

  it('400 seeded rows: never rejects, stays in bounds, asks only safe references', async () => {
    const PARTS = ['a', '.wad', '..', '/', '\\', '%', '%2e', '%2F', '?', '#', ':', '\u0000', ' ', '__proto__', 'constructor', '.', 'C:', 'file:', '\ud800', 'x'.repeat(200), 'é']
    const base = Number(process.env.FUZZ_SEED ?? 20261126)
    for (let i = 0; i < 400; i++) {
      let seed = base + i
      const next = (n: number) => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        return (seed >>> 8) % n
      }
      const text = () => Array.from({ length: 1 + next(6) }, () => PARTS[next(PARTS.length)]!).join('') + (next(2) ? '.wad' : '')
      const wads = Array.from({ length: next(90) }, () => (next(10) === 0 ? [5, null, {}, []][next(4)] : text()))
      const s = standIn()
      const started = performance.now()
      const got = await findQuakeTextureFiles(s.access, MAP, row(wads))
      expect(performance.now() - started, `seed ${base + i}`).toBeLessThan(2000)
      expect(s.refs().length, `seed ${base + i}`).toBeLessThanOrEqual(2000)
      // Each reference resolves, inside the root, to a file whose name is one of the row's, unchanged.
      for (const ref of s.refs()) {
        const rel = resolveRef(MAP.relPath, ref)
        const last = rel.slice(rel.lastIndexOf('/') + 1)
        expect(last === 'palette.lmp' || wads.slice(0, 64).includes(last), `seed ${base + i} ${JSON.stringify(ref)}`).toBe(true)
        expect(rel.startsWith('r/a/')).toBe(true)
      }
      const strings = wads.slice(0, 64).filter((w): w is string => typeof w === 'string')
      expect(accounted(got), `seed ${base + i}`).toEqual([...new Set(strings)].sort())
    }
  })
})
