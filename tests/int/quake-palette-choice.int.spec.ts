/**
 * The palette a user chooses for a project (docs/engines/quake.md "As built (1b-4)"): the stored
 * value, the one predicate, the GET and PUT routes and what the .map and .wad previews do with it.
 * End to end with the real indexer, analyzers, database and FileAccess, on files we write; every
 * palette is made up. The stored value is untrusted: Payload's REST can write any JSON there.
 */
import fs from 'fs'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { analyzePending, defaultAnalyzers } from '@/analysis'
import { createIndexer } from '@/indexer'
import { toStorageSource } from '@/model'
import { getPreviewSource } from '@/preview'
import { getFilePagePreview } from '@/preview/filePage'
import { quakeMapSource, quakeWadSource } from '@/preview/quake'
import { parseStoredPalette, writeQuakePalette } from '@/preview/quakePaletteChoice'
import { handleGetPalette, handlePutPalette, PALETTE_CANDIDATES } from '@/preview/quakePaletteHttp'
import type { PreviewSource } from '@/preview/types'
import { createCacheStore, createFileAccess, localAdapter, updateProjectSetting } from '@/storage'
import type { FileAccess } from '@/storage/fileAccess'

import { boxBrush, mapText, worldspawn } from '../helpers/fixturesQuake'
import { madeUpPaletteLmp, textureWad } from '../helpers/fixturesWad'
import { bootPayload, makeEnv, type Env } from '../helpers/indexMatchesDisk'

type Doc = Record<string, unknown> & { id: number }
interface Loose {
  create(a: Record<string, unknown>): Promise<Doc>
  find(a: Record<string, unknown>): Promise<{ docs: Doc[] }>
  findByID(a: Record<string, unknown>): Promise<Doc>
  update(a: Record<string, unknown>): Promise<Doc>
}

const palette = madeUpPaletteLmp()
/** Another made-up palette: the first one backwards. */
const otherPalette = Uint8Array.from(palette).reverse()
const short = new Uint8Array(10)
const wad = textureWad('WAD2', [{ name: 'floor', width: 16, height: 16, index: 1 }])
const wadded = mapText([worldspawn([boxBrush({ min: [0, 0, 0], max: [64, 64, 64], texture: 'floor' }), boxBrush({ min: [128, 0, 0], max: [192, 64, 64], texture: 'loose' })], [['wad', 'floors.wad']])])
const wadless = mapText([worldspawn([boxBrush({ min: [0, 0, 0], max: [64, 64, 64], texture: 'floor' })])])
const room = (): Record<string, string | Uint8Array> => ({ 'maps/level.map': wadded, 'wads/floors.wad': wad, 'maps/textures/loose.png': 'png' })

type SourceKey = 'a' | 'a2' | 'b' | 'free' | 'wrong' | 'many'

const TREES: Record<SourceKey, Record<string, string | Uint8Array>> = {
  a: {
    ...room(),
    'maps/nowad.map': wadless,
    'gfx/palette.lmp': palette,
    'art/mine.lmp': otherPalette,
    'art/spare.lmp': otherPalette,
    'art/odd/PALETTE.LMP': short,
    'art/my-palette.lmp': short,
    'art/other.lmp': short,
    'art/picture.png': palette,
    'art/notes.gd': 'x'.repeat(768),
    'art/AddOns/plugin/palette.lmp': palette,
  },
  a2: { 'second/theirs-too.lmp': palette },
  b: { 'art/theirs.lmp': palette },
  free: { ...room(), 'palette.lmp': palette },
  wrong: { ...room(), 'palette.lmp': short, 'good/mine.lmp': palette, 'addons/palette.lmp': short },
  // More than the list holds: 205 palettes of the right size, one by name, and one by name of another size.
  many: {
    ...Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`p/${String(i).padStart(3, '0')}.lmp`, palette])),
    'zz/palette.lmp': palette,
    'a/palette.lmp': short,
  },
}

let payload: Payload
let L: Loose
let closePayload: () => Promise<void>
let env: Env
let access: FileAccess
const projects = {} as Record<'a' | 'b' | 'wrong' | 'many' | 'empty', number>
const sources = {} as Record<SourceKey, string>
const rootOf = (key: SourceKey) => path.join(env.root, key)

function write(key: SourceKey, rel: string, data: string | Uint8Array) {
  const abs = path.join(rootOf(key), ...rel.split('/'))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, data)
}

const record = async (key: SourceKey, relPath: string): Promise<Doc> => {
  const found = (await L.find({ collection: 'files', where: { and: [{ sourceId: { equals: sources[key] } }, { relPath: { equals: relPath } }] }, limit: 1, depth: 0 })).docs[0]
  if (!found) throw new Error(`no record for ${key}/${relPath}`)
  return found
}
const idOf = async (key: SourceKey, relPath: string) => Number((await record(key, relPath)).id)
const urlOf = async (key: SourceKey, relPath: string) => `/files/${await idOf(key, relPath)}/raw`

/** Changes a record for the length of one check. */
async function withRecord(id: number, data: Record<string, unknown>, run: () => Promise<void>): Promise<void> {
  const before = await L.findByID({ collection: 'files', id, depth: 0 })
  const back = Object.fromEntries(Object.keys(data).map((k) => [k, before[k] ?? null]))
  await L.update({ collection: 'files', id, data, depth: 0 })
  try {
    await run()
  } finally {
    await L.update({ collection: 'files', id, data: back, depth: 0 })
  }
}

const settingsOf = async (project: number): Promise<unknown> => (await L.findByID({ collection: 'projects', id: project, depth: 0 })).settings
const setSettings = (project: number, settings: unknown) => L.update({ collection: 'projects', id: project, data: { settings }, depth: 0 })
const stored = async (key: SourceKey, relPath: string) => {
  const doc = await record(key, relPath)
  return { fileRecordId: Number(doc.id), sourceId: String(doc.sourceId), checksum: String(doc.checksum) }
}

const ORIGIN = 'http://127.0.0.1:3000'
const urlFor = (project: unknown) => `${ORIGIN}/quake/palette?project=${String(project)}`
function putRequest(project: unknown, body: unknown, headers: Record<string, string> = { origin: ORIGIN }): Request {
  return new Request(urlFor(project), { method: 'PUT', headers: { host: '127.0.0.1:3000', 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })
}

/** No reply and no error may hold a folder of this machine or a folder source's mappings. */
function noPaths(text: string): void {
  for (const secret of [path.basename(env.base), env.base, env.base.replace(/\\/g, '/'), 'mappings', 'SECRET-PATH']) {
    expect(text.toLowerCase()).not.toContain(secret.toLowerCase())
  }
}

interface Reply {
  status: number
  body: { error?: string; project?: { id: number; name: string }; choice?: Record<string, unknown> | null; candidates?: Record<string, unknown>[]; more?: boolean; hasFolders?: boolean; unchecked?: Record<string, unknown>[] }
}
async function replyOf(res: Response): Promise<Reply> {
  const text = await res.text()
  noPaths(text)
  expect(res.headers.get('cache-control')).toBe('no-store')
  return { status: res.status, body: JSON.parse(text) as Reply['body'] }
}
const get = async (project: unknown, deps?: Parameters<typeof handleGetPalette>[2]) => replyOf(await handleGetPalette(payload, new Request(urlFor(project)), deps))
const put = async (project: unknown, body: unknown, deps?: Parameters<typeof handlePutPalette>[2]) => replyOf(await handlePutPalette(payload, putRequest(project, body), deps))

type Quake = Extract<PreviewSource, { kind: 'quake-map' | 'quake-wad' }>
async function preview(key: SourceKey, relPath: string): Promise<Quake> {
  const got = await getPreviewSource(payload, await idOf(key, relPath), { access })
  if (got.kind !== 'quake-map' && got.kind !== 'quake-wad') throw new Error(`no Quake preview: ${JSON.stringify(got)}`)
  noPaths(JSON.stringify(got))
  return got
}
const both = async (key: SourceKey) => [await preview(key, 'maps/level.map'), await preview(key, 'wads/floors.wad')]

beforeAll(async () => {
  delete process.env.GG_WORKER_DIR
  const booted = await bootPayload()
  payload = booted.payload
  L = payload as unknown as Loose
  closePayload = booted.close
  env = makeEnv('quake-palette')
  for (const name of Object.keys({ a: 0, b: 0, wrong: 0, many: 0, empty: 0 }) as (keyof typeof projects)[]) {
    projects[name] = Number((await L.create({ collection: 'projects', data: { name: `Project ${name}` } })).id)
  }
  const owners: Record<SourceKey, number | undefined> = { a: projects.a, a2: projects.a, b: projects.b, free: undefined, wrong: projects.wrong, many: projects.many }
  access = createFileAccess({ payload, adapter: localAdapter })
  for (const key of Object.keys(TREES) as SourceKey[]) {
    for (const [rel, data] of Object.entries(TREES[key])) write(key, rel, data)
    const project = owners[key]
    sources[key] = String((await L.create({ collection: 'folder-sources', data: { name: `Folder ${key}`, ...(project ? { project } : {}), mappings: { [process.platform]: rootOf(key) }, caseSensitive: 'auto' } })).id)
    const doc = await L.findByID({ collection: 'folder-sources', id: sources[key], depth: 0 })
    const indexer = createIndexer({ payload, adapter: localAdapter, source: toStorageSource(doc as never), watchMode: 'off' })
    await indexer.reconcile()
    await indexer.stop()
    if (key !== 'many') await analyzePending({ payload, access, cache: createCacheStore({ dir: path.join(env.base, 'cache') }), analyzers: defaultAnalyzers }, { sourceId: sources[key] })
  }
}, 240_000)

beforeEach(async () => {
  for (const id of Object.values(projects)) await setSettings(id, null)
})

afterAll(async () => {
  await access?.close()
  await closePayload?.()
  env?.cleanup()
})

const good = { fileRecordId: 7, sourceId: '3', checksum: 'sha256:ab' }
const MALFORMED: unknown[] = [
  'x',
  5,
  true,
  [],
  [good],
  {},
  { ...good, fileRecordId: '7' },
  { ...good, fileRecordId: 0 },
  { ...good, fileRecordId: -1 },
  { ...good, fileRecordId: 1.5 },
  { ...good, fileRecordId: 2 ** 60 },
  { ...good, sourceId: 3 },
  { ...good, sourceId: '' },
  { ...good, sourceId: '3 OR 1=1' },
  { ...good, sourceId: '9'.repeat(40) },
  { ...good, checksum: '' },
  { ...good, checksum: 'x'.repeat(1000) },
  { ...good, checksum: null },
  { fileRecordId: 7, sourceId: '3' },
  { ...good, path: 'C:/SECRET-PATH/palette.lmp' },
]

describe('the stored value', () => {
  it('reads a well-formed choice, and no choice from anything without the key', () => {
    expect(parseStoredPalette({ quakePalette: good, naming: {} })).toEqual({ state: 'stored', value: good })
    for (const settings of [null, undefined, 'x', 5, [], {}, { naming: {} }, { quakePalette: null }]) {
      expect(parseStoredPalette(settings), JSON.stringify(settings)).toEqual({ state: 'none' })
    }
  })

  it.each(MALFORMED.map((value) => [JSON.stringify(value).slice(0, 80), value]))('calls %s invalid', (_label, value) => {
    expect(parseStoredPalette({ quakePalette: value })).toEqual({ state: 'invalid' })
  })

  it('is written by one function that keeps every other key, and null removes only the choice', async () => {
    await setSettings(projects.a, { naming: { schema: 1, rules: [] }, other: [1, 2] })
    await writeQuakePalette(payload, projects.a, good)
    expect(await settingsOf(projects.a)).toEqual({ naming: { schema: 1, rules: [] }, other: [1, 2], quakePalette: good })
    await writeQuakePalette(payload, projects.a, null)
    expect(await settingsOf(projects.a)).toEqual({ naming: { schema: 1, rules: [] }, other: [1, 2] })
  })

  it('takes the key out of the settings when the choice is cleared, and does not leave it empty', async () => {
    await setSettings(projects.a, { keep: 1 })
    await writeQuakePalette(payload, projects.a, good)
    await writeQuakePalette(payload, projects.a, null)
    const after = (await settingsOf(projects.a)) as Record<string, unknown>
    expect(Object.keys(after)).toEqual(['keep'])
    expect(after).not.toHaveProperty('quakePalette')
    // Clearing what was never there leaves it that way too.
    await writeQuakePalette(payload, projects.a, null)
    expect(Object.keys((await settingsOf(projects.a)) as object)).toEqual(['keep'])
  })

  // Without the single writer, transactions that overlap are refused as busy instead of queued.
  describe.skipIf(process.env.GG_SINGLE_WRITER === 'off')('saved while another key is being saved', () => {
    const others = () => [updateProjectSetting(payload, projects.a, 'tasks', { reviewToTask: false }), updateProjectSetting(payload, projects.a, 'audits', () => ({ afterScan: ['naming'] }))]
    const kept = { keep: 1, tasks: { reviewToTask: false }, audits: { afterScan: ['naming'] } }

    it.each(['first', 'last'] as const)('loses nothing when the palette save starts %s', async (order) => {
      await setSettings(projects.a, { keep: 1 })
      const mine = () => writeQuakePalette(payload, projects.a, good)
      await Promise.all(order === 'first' ? [mine(), ...others()] : [...others(), mine()])
      expect(await settingsOf(projects.a)).toEqual({ ...kept, quakePalette: good })
    }, 60_000)

    it('loses nothing when the choice is being cleared', async () => {
      await setSettings(projects.a, { keep: 1, quakePalette: good })
      await Promise.all([writeQuakePalette(payload, projects.a, null), ...others()])
      const after = (await settingsOf(projects.a)) as Record<string, unknown>
      expect(after).toEqual(kept)
      expect(after).not.toHaveProperty('quakePalette')
    }, 60_000)
  })

  it('throws ProjectNotFoundError for a project that is not there', async () => {
    await expect(writeQuakePalette(payload, 999_999, good)).rejects.toMatchObject({ name: 'ProjectNotFoundError' })
  })

  it('re-reads the project just before it writes', async () => {
    await setSettings(projects.a, { first: 1 })
    const find = payload.findByID.bind(payload) as unknown as (a: unknown) => Promise<unknown>
    const reads: string[] = []
    const spied = new Proxy(payload, {
      get(target, name) {
        if (name === 'findByID')
          return async (args: unknown) => {
            reads.push('read')
            return find(args)
          }
        if (name === 'update')
          return async (args: unknown) => {
            reads.push('write')
            return (target.update as unknown as (a: unknown) => Promise<unknown>).call(target, args)
          }
        return Reflect.get(target, name) as unknown
      },
    })
    await writeQuakePalette(spied, projects.a, good)
    expect(reads.slice(-2)).toEqual(['read', 'write'])
  })

  it.each([['a list', [1, 2]], ['true', true], ['a number', 4]])('treats settings that are %s as empty', async (_label, settings) => {
    await setSettings(projects.a, settings)
    await writeQuakePalette(payload, projects.a, good)
    expect(await settingsOf(projects.a)).toEqual({ quakePalette: good })
  })
})

describe('GET /quake/palette', () => {
  it('lists this project’s palette files by name or size, usable ones and palette.lmp first', async () => {
    const got = await get(projects.a)
    expect(got.status).toBe(200)
    expect(got.body.project).toEqual({ id: projects.a, name: 'Project a' })
    expect(got.body.choice).toBeNull()
    expect(got.body.more).toBe(false)
    const row = async (key: SourceKey, relPath: string, size = 768, more: Record<string, unknown> = {}) => ({ fileRecordId: await idOf(key, relPath), sourceName: `Folder ${key}`, relPath, size, selectable: size === 768, ...more })
    expect(got.body.candidates).toEqual([
      await row('a', 'art/AddOns/plugin/palette.lmp', 768, { addon: true }),
      await row('a', 'gfx/palette.lmp'),
      await row('a', 'art/mine.lmp'),
      await row('a', 'art/spare.lmp'),
      await row('a2', 'second/theirs-too.lmp'),
      // By name only: another size, so it cannot be chosen. Names that merely contain "palette" are not listed.
      await row('a', 'art/odd/PALETTE.LMP', 10),
    ])
  })

  it('leaves out code, other kinds, other statuses and other extensions', async () => {
    const mine = await idOf('a', 'art/mine.lmp')
    for (const data of [{ class: 'code' }, { kind: 'link' }, { status: 'missing' }, { status: 'offline' }, { status: 'error' }, { ext: 'png' }]) {
      await withRecord(mine, data, async () => {
        expect((await get(projects.a)).body.candidates!.map((c) => c.fileRecordId), JSON.stringify(data)).not.toContain(mine)
      })
    }
  })

  it('asks nothing of the index for a project without folders', async () => {
    const db = (payload.db as unknown as { drizzle: { all(q: unknown): Promise<unknown[]> } }).drizzle
    const spy = vi.spyOn(db, 'all')
    try {
      expect((await get(projects.empty)).body).toEqual({ project: { id: projects.empty, name: 'Project empty' }, choice: null, candidates: [], more: false, hasFolders: false, unchecked: [] })
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it('caps the list, says there is more, and still lists the saved choice from past the cap', async () => {
    const chosen = await stored('many', 'p/204.lmp')
    await setSettings(projects.many, { quakePalette: chosen })
    const got = await get(projects.many)
    expect(PALETTE_CANDIDATES).toBe(200)
    expect(got.body.candidates).toHaveLength(201)
    expect(got.body.more).toBe(true)
    expect(got.body.candidates![0]).toMatchObject({ relPath: 'zz/palette.lmp', selectable: true })
    expect(got.body.candidates!.every((c) => c.selectable)).toBe(true)
    expect(got.body.candidates!.at(-1)).toEqual({ fileRecordId: chosen.fileRecordId, sourceName: 'Folder many', relPath: 'p/204.lmp', size: 768, selectable: true })
    expect(got.body.choice).toEqual({ state: 'ok', fileRecordId: chosen.fileRecordId, sourceName: 'Folder many', relPath: 'p/204.lmp' })
  })

  it('lists a changed file from past the cap, so that it can be chosen again', async () => {
    const chosen = await stored('many', 'p/204.lmp')
    for (const value of [{ ...chosen, checksum: 'sha256:00' }, { ...chosen, sourceId: sources.a2 }]) {
      await setSettings(projects.many, { quakePalette: value })
      const got = await get(projects.many)
      expect(got.body.choice).toMatchObject({ state: 'unusable', reason: 'changed' })
      expect(got.body.candidates!.map((c) => c.fileRecordId)).toContain(chosen.fileRecordId)
    }
  })

  it('adds no saved choice that the predicate refuses, and none twice', async () => {
    const past = await stored('many', 'p/204.lmp')
    for (const data of [{ status: 'missing' }, { class: 'code' }, { size: 10 }]) {
      await setSettings(projects.many, { quakePalette: past })
      await withRecord(past.fileRecordId, data, async () => {
        expect((await get(projects.many)).body.candidates!.map((c) => c.fileRecordId), JSON.stringify(data)).not.toContain(past.fileRecordId)
      })
    }
    // Another project's file is never listed, whatever is stored.
    const theirs = await stored('b', 'art/theirs.lmp')
    await setSettings(projects.many, { quakePalette: theirs })
    expect((await get(projects.many)).body.candidates!.map((c) => c.fileRecordId)).not.toContain(theirs.fileRecordId)
    await setSettings(projects.many, { quakePalette: await stored('many', 'zz/palette.lmp') })
    expect((await get(projects.many)).body.candidates).toHaveLength(200)
  })

  it('gives the size of a chosen file that now has another one', async () => {
    await setSettings(projects.a, { quakePalette: await stored('a', 'art/other.lmp') })
    expect((await get(projects.a)).body.choice).toEqual({ state: 'unusable', reason: 'wrong-size', sourceName: 'Folder a', relPath: 'art/other.lmp', size: 10 })
  })

  /** A runtime's word on the folder sources: only the id, the state and the phase are looked at. */
  const runtime = (...rows: [SourceKey, string, string][]) => ({
    runtimeStatus: () => ({ sources: rows.map(([key, state, phase]) => ({ id: sources[key], state, phase }) as never) }),
  })

  it.each([
    ['offline', 'idle', 'offline'],
    ['offline', 'scanning', 'offline'],
    ['error', 'idle', 'error'],
    ['starting', 'idle', 'scanning'],
    ['starting', 'scanning', 'scanning'],
    ['watching', 'scanning', 'scanning'],
    ['watching', 'idle', null],
    ['watching', 'analyzing', null],
  ])('says whether a folder that is %s and %s could be checked', async (state, phase, why) => {
    const got = await get(projects.a, runtime(['a2', state, phase]))
    expect(got.body.hasFolders).toBe(true)
    expect(got.body.unchecked).toEqual(why ? [{ name: 'Folder a2', why }] : [])
  })

  it('names only this project’s unchecked folders, and says nothing of one the runtime does not know', async () => {
    const got = await get(projects.a, runtime(['a', 'offline', 'idle'], ['b', 'error', 'idle'], ['free', 'starting', 'idle']))
    expect(got.body.unchecked).toEqual([{ name: 'Folder a', why: 'offline' }])
    expect((await get(projects.a, runtime())).body.unchecked).toEqual([])
    // No runtime in this process: the real one says nothing.
    expect((await get(projects.a)).body.unchecked).toEqual([])
  })

  it('says the same in the answer to a PUT', async () => {
    const got = await put(projects.a, { fileRecordId: null }, runtime(['a2', 'offline', 'idle']))
    expect(got.body).toMatchObject({ hasFolders: true, unchecked: [{ name: 'Folder a2', why: 'offline' }] })
  })

  it('reports a chosen palette under addons as one', async () => {
    const chosen = await stored('a', 'art/AddOns/plugin/palette.lmp')
    await setSettings(projects.a, { quakePalette: chosen })
    expect((await get(projects.a)).body.choice).toEqual({ state: 'ok', fileRecordId: chosen.fileRecordId, sourceName: 'Folder a', relPath: 'art/AddOns/plugin/palette.lmp', addon: true })
  })

  it('refuses a project that is not there', async () => {
    for (const bad of ['', 'abc', '-1', '1.5', '999999', '1'.repeat(40)]) {
      expect((await get(bad)).status, bad).toBe(404)
    }
  })

  it.each(MALFORMED.map((value) => [JSON.stringify(value).slice(0, 80), value]))('calls the stored value %s unusable, naming nothing', async (_label, value) => {
    await setSettings(projects.a, { quakePalette: value })
    expect((await get(projects.a)).body.choice).toEqual({ state: 'unusable', reason: 'invalid' })
  })
})

/** Every way a stored choice can fail, with what is then known about the file. */
const REASONS: { reason: string; label: string; named: boolean; make: (run: (value: unknown) => Promise<void>) => Promise<void> }[] = [
  { label: 'a malformed value', reason: 'invalid', named: false, make: (run) => run({ nonsense: true }) },
  { label: 'a record that does not exist', reason: 'missing', named: false, make: async (run) => run({ ...(await stored('a', 'art/mine.lmp')), fileRecordId: 987654 }) },
  { label: 'another project’s file', reason: 'not-in-project', named: false, make: async (run) => run(await stored('b', 'art/theirs.lmp')) },
  { label: 'a file of an unassigned folder', reason: 'not-in-project', named: false, make: async (run) => run(await stored('free', 'palette.lmp')) },
  { label: 'a reused folder-source id', reason: 'changed', named: true, make: async (run) => run({ ...(await stored('a', 'art/mine.lmp')), sourceId: sources.a2 }) },
  { label: 'other bytes', reason: 'changed', named: true, make: async (run) => run({ ...(await stored('a', 'art/mine.lmp')), checksum: 'sha256:00' }) },
  { label: 'a code file', reason: 'invalid', named: true, make: async (run) => run({ ...(await stored('a', 'art/mine.lmp')), fileRecordId: await idOf('a', 'art/notes.gd') }) },
  { label: 'a file with another extension', reason: 'invalid', named: true, make: async (run) => run(await stored('a', 'art/picture.png')) },
  { label: 'a file of another size', reason: 'wrong-size', named: true, make: async (run) => run(await stored('a', 'art/other.lmp')) },
  ...(
    [
      ['missing', 'missing'],
      ['offline', 'offline'],
      ['error', 'unknown'],
    ] as const
  ).map(([status, reason]) => ({
    label: `a record that is ${status}`,
    reason,
    named: true,
    make: async (run: (value: unknown) => Promise<void>) => {
      const value = await stored('a', 'art/mine.lmp')
      await withRecord(value.fileRecordId, { status }, () => run(value))
    },
  })),
  ...(
    [
      ['marked as code', { class: 'code' }],
      ['a link', { kind: 'link' }],
    ] as const
  ).map(([label, data]) => ({
    label: `a record ${label}`,
    reason: 'invalid',
    named: true,
    make: async (run: (value: unknown) => Promise<void>) => {
      const value = await stored('a', 'art/mine.lmp')
      await withRecord(value.fileRecordId, data, () => run(value))
    },
  })),
]

describe('a stored choice that cannot be used', () => {
  it.each(REASONS)('$label: GET says $reason, and both previews search instead', async ({ reason, named, make }) => {
    await make(async (value) => {
      await setSettings(projects.a, { quakePalette: value })
      const choice = (await get(projects.a)).body.choice!
      expect(choice).toMatchObject({ state: 'unusable', reason })
      const keys = named ? ['reason', 'relPath', ...(reason === 'wrong-size' ? ['size'] : []), 'sourceName', 'state'] : ['reason', 'state']
      expect(Object.keys(choice).sort()).toEqual(keys)
      for (const got of await both('a')) {
        expect(got.paletteChoice, got.kind).toEqual({ state: 'unusable', reason })
        expect(got.paletteUrl, got.kind).toBe(await urlOf('a', 'gfx/palette.lmp'))
        expect(got.paletteProject).toEqual({ id: projects.a, name: 'Project a' })
      }
    })
  })
})

describe('PUT /quake/palette', () => {
  const mine = () => idOf('a', 'art/mine.lmp')

  it('stores the id with the folder source and checksum of the record, and answers like GET', async () => {
    await setSettings(projects.a, { naming: { schema: 1, rules: [] }, keep: 'me' })
    const id = await mine()
    const got = await put(projects.a, { fileRecordId: id })
    expect(got.status).toBe(200)
    expect(got.body.choice).toEqual({ state: 'ok', fileRecordId: id, sourceName: 'Folder a', relPath: 'art/mine.lmp' })
    expect(got.body).toEqual((await get(projects.a)).body)
    expect(await settingsOf(projects.a)).toEqual({ naming: { schema: 1, rules: [] }, keep: 'me', quakePalette: await stored('a', 'art/mine.lmp') })
    const cleared = await put(projects.a, { fileRecordId: null })
    expect(cleared.status).toBe(200)
    expect(cleared.body.choice).toBeNull()
    expect(await settingsOf(projects.a)).toEqual({ naming: { schema: 1, rules: [] }, keep: 'me' })
  })

  it('takes a palette under addons, chosen on purpose', async () => {
    const got = await put(projects.a, { fileRecordId: await idOf('a', 'art/AddOns/plugin/palette.lmp') })
    expect(got.status).toBe(200)
    expect(got.body.choice).toMatchObject({ state: 'ok', addon: true })
  })

  it('refuses a request from another origin, before it reads anything', async () => {
    const id = await mine()
    for (const headers of [{}, { origin: 'http://evil.example' }, { origin: 'null' }] as Record<string, string>[]) {
      const got = await replyOf(await handlePutPalette(payload, putRequest(projects.a, { fileRecordId: id }, headers)))
      expect(got.status).toBe(403)
    }
    // The origin comes first: an unknown project and a broken body say no more.
    expect((await replyOf(await handlePutPalette(payload, putRequest('abc', '{', {})))).status).toBe(403)
    expect(await settingsOf(projects.a)).toBeNull()
  })

  it.each([
    ['not JSON', '{'],
    ['empty', ''],
    ['null', null],
    ['a list', [1]],
    ['a number', 5],
    ['no key', {}],
    ['another key', { id: 5 }],
    ['a string id', { fileRecordId: '5' }],
    ['zero', { fileRecordId: 0 }],
    ['a negative id', { fileRecordId: -3 }],
    ['a fraction', { fileRecordId: 1.5 }],
    ['an unsafe integer', { fileRecordId: 2 ** 60 }],
    ['a boolean', { fileRecordId: false }],
    ['an object', { fileRecordId: { id: 1 } }],
    ['a path', { fileRecordId: 'C:/SECRET-PATH/palette.lmp' }],
    ['a forged checksum beside the id', { fileRecordId: 1, checksum: 'sha256:00' }],
    ['a forged source beside the clear', { fileRecordId: null, sourceId: '1' }],
  ])('answers 400 to a body that is %s, and changes nothing', async (_label, body) => {
    await setSettings(projects.a, { quakePalette: good })
    const got = await put(projects.a, body)
    expect(got.status).toBe(400)
    expect(await settingsOf(projects.a)).toEqual({ quakePalette: good })
  })

  it('answers 404 for a project that is not there', async () => {
    expect((await put('999999', { fileRecordId: null })).status).toBe(404)
    expect((await put('abc', { fileRecordId: await mine() })).status).toBe(404)
  })

  const refused = async (id: number, status: number, error: RegExp, deps?: Parameters<typeof handlePutPalette>[2]) => {
    await setSettings(projects.a, { keep: 1 })
    const got = await put(projects.a, { fileRecordId: id }, deps)
    expect({ status: got.status, error: got.body.error }).toEqual({ status, error: expect.stringMatching(error) })
    expect(await settingsOf(projects.a)).toEqual({ keep: 1 })
  }

  it('refuses another project’s file and a file of an unassigned folder', async () => {
    await refused(await idOf('b', 'art/theirs.lmp'), 409, /not in one of this project/)
    await refused(await idOf('free', 'palette.lmp'), 409, /not in one of this project/)
  })

  it('refuses a code file, another extension, another size and a record that is not there', async () => {
    await refused(await idOf('a', 'art/notes.gd'), 400, /cannot be used as a palette/)
    await refused(await idOf('a', 'art/picture.png'), 400, /cannot be used as a palette/)
    await refused(await idOf('a', 'art/other.lmp'), 409, /768 bytes/)
    await refused(987654, 404, /no longer there/)
  })

  it('refuses a record that is missing, offline or in error', async () => {
    const id = await mine()
    await withRecord(id, { status: 'missing' }, () => refused(id, 404, /no longer there/))
    await withRecord(id, { status: 'offline' }, () => refused(id, 503, /offline/))
    await withRecord(id, { status: 'error' }, () => refused(id, 503, /could not be checked/))
  })

  it('refuses a file without a checksum', async () => {
    const id = await mine()
    for (const checksum of [null, '']) await withRecord(id, { checksum }, () => refused(id, 409, /not been hashed yet/))
  })

  it('reads the bytes, so that a file that changed on disk before a rescan is refused', async () => {
    const id = await mine()
    try {
      write('a', 'art/mine.lmp', short)
      await refused(id, 409, /768 bytes/)
      write('a', 'art/mine.lmp', new Uint8Array(5000))
      await refused(id, 409, /768 bytes/)
      // Gone, with the index not yet knowing it.
      fs.rmSync(path.join(rootOf('a'), 'art', 'mine.lmp'))
      await refused(id, 404, /^that file is no longer there; rescan its folder$/)
    } finally {
      write('a', 'art/mine.lmp', otherPalette)
    }
  })

  it('answers 503 when the folder cannot be reached', async () => {
    const id = await mine()
    fs.renameSync(rootOf('a'), `${rootOf('a')}-away`)
    try {
      await refused(id, 503, /folder is not available/)
    } finally {
      fs.renameSync(`${rootOf('a')}-away`, rootOf('a'))
    }
  })

  const failing = (readBytes: FileAccess['readBytes'], closed: string[] = []) => ({
    createAccess: (): FileAccess => ({ ...access, readBytes, close: async () => void closed.push('closed') }),
  })

  it.each([
    ['RootUnavailableError', 503],
    ['NoMappingError', 503],
    ['FileNotFoundError', 404],
    ['CodeFileExcludedError', 400],
    ['CodeFileRefusedError', 400],
    ['NotAFileError', 400],
    ['FileTooLargeError', 409],
    ['OutsideRootError', 503],
    ['SomethingElse', 503],
  ])('answers %s with a fixed message and closes its file access', async (name, status) => {
    const closed: string[] = []
    const deps = failing(async () => {
      // A class of another bundle: only the name tells.
      throw Object.assign(new Error('C:/SECRET-PATH/art/mine.lmp'), { name })
    }, closed)
    await refused(await mine(), status, /./, deps)
    expect(closed).toEqual(['closed'])
  })

  it.each(['ENOENT', 'ENOTDIR'])('answers 404 to a plain error with the code %s, and never shows its message', async (code) => {
    const closed: string[] = []
    const deps = failing(async () => {
      throw Object.assign(new Error(`${code}: no such file or directory, lstat 'C:/SECRET-PATH/art/mine.lmp'`), { code })
    }, closed)
    await refused(await mine(), 404, /^that file is no longer there; rescan its folder$/, deps)
    expect(closed).toEqual(['closed'])
  })

  it('does not wait for ever for a read that never answers', async () => {
    await refused(await mine(), 503, /could not be read/, { ...failing(() => new Promise(() => {})), readMs: 50 })
  })

  it('reads at most 768 bytes, and writes only after the read', async () => {
    const asked: unknown[] = []
    let before: unknown = 'unread'
    const id = await mine()
    const got = await put(
      projects.a,
      { fileRecordId: id },
      failing(async (file, max) => {
        asked.push([file, max])
        before = await settingsOf(projects.a)
        return access.readBytes(file, max)
      }),
    )
    expect(got.status).toBe(200)
    expect(asked).toEqual([[id, 768]])
    expect(before).toBeNull()
  })

  it('has a thin route that reads and writes only through the handlers', () => {
    const route = fs.readFileSync(path.resolve('src/app/(frontend)/quake/palette/route.ts'), 'utf8')
    expect(route).toContain('handleGetPalette(await getAppPayload(), req)')
    expect(route).toContain('handlePutPalette(await getAppPayload(), req)')
    expect(route).toContain("export const dynamic = 'force-dynamic'")
    expect([...route.matchAll(/export (?:async )?function (\w+)/g)].map((m) => m[1])).toEqual(['GET', 'PUT'])
    expect(route).not.toContain('sharedFileAccess')
  })
})

const isPaletteSearch = (refs: readonly string[]) => refs.some((r) => r.endsWith('.lmp'))

describe('the previews', () => {
  it('say which project applies, and nothing about a choice when none is stored', async () => {
    for (const got of await both('a')) {
      expect(got.paletteProject).toEqual({ id: projects.a, name: 'Project a' })
      expect(got).not.toHaveProperty('paletteChoice')
      expect(got).not.toHaveProperty('paletteWrongSize')
      expect(got.paletteUrl).toBe(await urlOf('a', 'gfx/palette.lmp'))
    }
  })

  it('use the chosen palette over a nearer automatic one, and search for none', async () => {
    await setSettings(projects.a, { quakePalette: await stored('a', 'art/mine.lmp') })
    const spy = vi.spyOn(access, 'resolveSiblings')
    try {
      for (const got of await both('a')) {
        expect(got.paletteUrl).toBe(await urlOf('a', 'art/mine.lmp'))
        // Display text only: the path inside its folder source, and that source's name.
        expect(got.paletteChoice).toEqual({ state: 'used', relPath: 'art/mine.lmp', sourceName: 'Folder a' })
        expect(got).not.toHaveProperty('paletteUnsearched')
        expect(got).not.toHaveProperty('paletteWrongSize')
      }
      expect(spy.mock.calls.filter(([, refs]) => isPaletteSearch(refs))).toEqual([])
    } finally {
      spy.mockRestore()
    }
    const map = (await preview('a', 'maps/level.map')) as Extract<Quake, { kind: 'quake-map' }>
    expect(map.wads.map((w) => w.name)).toEqual(['floors.wad'])
    expect(map.textures.map((t) => t.name)).toEqual(['loose'])
  })

  it('may use a palette of another folder source of the project, also on the file page', async () => {
    await setSettings(projects.a, { quakePalette: await stored('a2', 'second/theirs-too.lmp') })
    const got = await getFilePagePreview(payload, await idOf('a', 'wads/floors.wad'))
    expect(got).toMatchObject({ paletteUrl: await urlOf('a2', 'second/theirs-too.lmp'), paletteChoice: { state: 'used', relPath: 'second/theirs-too.lmp', sourceName: 'Folder a2' } })
    noPaths(JSON.stringify(got))
  })

  it('take the project of the file’s own folder, not another project’s choice', async () => {
    await setSettings(projects.b, { quakePalette: await stored('b', 'art/theirs.lmp') })
    for (const got of await both('a')) expect(got).not.toHaveProperty('paletteChoice')
  })

  it('give a folder of no project no choice', async () => {
    for (const got of await both('free')) {
      expect(got.paletteProject).toBeNull()
      expect(got).not.toHaveProperty('paletteChoice')
      expect(got.paletteUrl).toBe(await urlOf('free', 'palette.lmp'))
    }
  })

  it('do no palette work for a map that lists no WAD', async () => {
    await setSettings(projects.a, { quakePalette: await stored('a', 'art/mine.lmp') })
    const got = await preview('a', 'maps/nowad.map')
    for (const key of ['paletteUrl', 'paletteProject', 'paletteChoice', 'paletteWrongSize', 'paletteUnsearched']) expect(got).not.toHaveProperty(key)
  })

  /** A payload whose queries that `when` picks never answer, or fail. */
  function broken(how: 'hang' | 'throw', when: (args: { collection: string; id?: unknown; where?: unknown }) => boolean): Payload {
    return new Proxy(payload, {
      get(target, name) {
        const value = Reflect.get(target, name) as unknown
        if (typeof value !== 'function') return value
        const bound = (value as (a: unknown) => Promise<unknown>).bind(target)
        if (name !== 'find' && name !== 'findByID') return bound
        return (args: { collection: string }) => {
          if (!when(args)) return bound(args)
          return how === 'hang' ? new Promise(() => {}) : Promise.reject(new Error('C:/SECRET-PATH'))
        }
      },
    })
  }

  async function brokenSources(how: 'hang' | 'throw', when: Parameters<typeof broken>[1]): Promise<Quake[]> {
    const map = await record('a', 'maps/level.map')
    const sheet = await record('a', 'wads/floors.wad')
    const wrapped = broken(how, when)
    const started = Date.now()
    const got = [await quakeMapSource(wrapped, map as never, { access }, { totalMs: 2000 }), await quakeWadSource(wrapped, sheet as never, { access })]
    expect(Date.now() - started).toBeLessThan(2800)
    noPaths(JSON.stringify(got))
    return got as Quake[]
  }

  it.each(['hang', 'throw'] as const)('say nothing about a choice, and search, when the project cannot be looked up (%s)', async (how) => {
    await setSettings(projects.a, { quakePalette: await stored('a', 'art/mine.lmp') })
    const [map, sheet] = await brokenSources(how, (args) => args.collection === 'folder-sources' || args.collection === 'projects')
    for (const got of [map!, sheet!]) {
      expect(got).not.toHaveProperty('paletteProject')
      expect(got).not.toHaveProperty('paletteChoice')
      expect(got.paletteUrl).toBe(await urlOf('a', 'gfx/palette.lmp'))
    }
    expect(map).toMatchObject({ wads: [{ name: 'floors.wad' }], textures: [{ name: 'loose' }] })
    expect(map).not.toHaveProperty('wadSearchStopped')
    expect(map).not.toHaveProperty('texturesIncomplete')
  })

  it.each(['hang', 'throw'] as const)('call the choice unknown, and search, when its file cannot be looked up (%s)', async (how) => {
    const value = await stored('a', 'art/mine.lmp')
    await setSettings(projects.a, { quakePalette: value })
    const [map, sheet] = await brokenSources(how, (args) => args.collection === 'files' && JSON.stringify(args.where ?? args.id).includes(String(value.fileRecordId)))
    for (const got of [map!, sheet!]) {
      expect(got.paletteChoice).toEqual({ state: 'unusable', reason: 'unknown' })
      expect(got.paletteProject).toEqual({ id: projects.a, name: 'Project a' })
      expect(got.paletteUrl).toBe(await urlOf('a', 'gfx/palette.lmp'))
    }
    expect(map).toMatchObject({ wads: [{ name: 'floors.wad' }], textures: [{ name: 'loose' }] })
    expect(map).not.toHaveProperty('wadSearchStopped')
    expect(map).not.toHaveProperty('texturesIncomplete')
  })

  it('say a palette of another size was met when there is no good one', async () => {
    for (const got of await both('wrong')) {
      expect(got).not.toHaveProperty('paletteUrl')
      expect(got.paletteWrongSize).toEqual({ relPath: 'palette.lmp', size: 10 })
    }
  })

  it('say it too beside an unusable choice, and not beside a usable one', async () => {
    const value = await stored('wrong', 'good/mine.lmp')
    await setSettings(projects.wrong, { quakePalette: { ...value, checksum: 'sha256:00' } })
    for (const got of await both('wrong')) expect(got).toMatchObject({ paletteChoice: { state: 'unusable', reason: 'changed' }, paletteWrongSize: { relPath: 'palette.lmp', size: 10 } })
    await setSettings(projects.wrong, { quakePalette: value })
    for (const got of await both('wrong')) {
      expect(got.paletteChoice).toEqual({ state: 'used', relPath: 'good/mine.lmp', sourceName: 'Folder wrong' })
      expect(got).not.toHaveProperty('paletteWrongSize')
    }
  })

  it('say nothing of a wrong size under addons, or when a good palette is found', async () => {
    const real = access.resolveSiblings.bind(access)
    const only = (keep: (relPath: string) => boolean): FileAccess => ({ ...access, resolveSiblings: async (id, refs) => (await real(id, refs)).map((doc) => (doc && keep(doc.relPath) ? doc : null)) })
    const sheet = await record('wrong', 'wads/floors.wad')
    // Only the plugin's own is left.
    const addonOnly: FileAccess = { ...access, resolveSiblings: async (_, refs) => refs.map((_ref, i) => (i === 0 ? ({ id: 1, size: 10, relPath: 'addons/x/palette.lmp' } as never) : null)) }
    expect(await quakeWadSource(payload, sheet as never, { access: addonOnly })).not.toHaveProperty('paletteWrongSize')
    expect(await quakeWadSource(payload, sheet as never, { access: only(() => false) })).not.toHaveProperty('paletteWrongSize')
    // A wrong one that comes before a good one.
    const thenGood: FileAccess = {
      ...access,
      resolveSiblings: async (_, refs) => refs.map((_ref, i) => (i === 0 ? ({ id: 1, size: 10, relPath: 'palette.lmp' } as never) : i === 1 ? ({ id: 2, size: 768, relPath: 'gfx/palette.lmp' } as never) : null)),
    }
    const got = await quakeWadSource(payload, sheet as never, { access: thenGood })
    expect(got).toMatchObject({ paletteUrl: '/files/2/raw' })
    expect(got).not.toHaveProperty('paletteWrongSize')
  })
})
