/**
 * Step-3 gate: scanning + indexing, reconcile scenarios (docs/areas/file-io.md §6, §7, §12).
 * Written against the public contract of `@/indexer`; the disk is read with plain fs in
 * tests/helpers/indexMatchesDisk.ts so the index is checked by something independent of it.
 */
import fs from 'fs'
import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { createIndexer } from '@/indexer'
import { localAdapter } from '@/storage'
import type { StorageAdapter } from '@/storage'

import {
  abs,
  bootPayload,
  bytes,
  count,
  expectIndexMatchesDisk,
  fetchEvents,
  fetchFiles,
  findRec,
  isCaseInsensitiveFs,
  makeEnv,
  mv,
  rewriteSameSize,
  rm,
  seedTree,
  sha256,
  spyAdapter,
  write,
  type Env,
} from '../helpers/indexMatchesDisk'

let payload: Payload
let closePayload: () => Promise<void>
const envs: Env[] = []

beforeAll(async () => {
  const booted = await bootPayload()
  payload = booted.payload
  closePayload = booted.close
})

afterAll(async () => {
  await closePayload?.()
})

afterEach(() => {
  for (const e of envs.splice(0)) e.cleanup()
})

function setup(label: string, opts: { seed?: boolean; adapter?: StorageAdapter } = {}) {
  const env = makeEnv(label)
  envs.push(env)
  const files = opts.seed === false ? {} : seedTree(env.root)
  const indexer = createIndexer({
    payload,
    adapter: opts.adapter ?? localAdapter,
    source: env.source,
    watchMode: 'off',
    debounceMs: 20,
    healthIntervalMs: 100,
    writeFinishMs: 20,
  })
  return { env, files, indexer, reconcile: () => indexer.reconcile() }
}

const live = async (env: Env) => (await fetchFiles(payload, env.sourceId)).filter((r) => r.status === 'present')

describe('initial scan', () => {
  it('indexes every file with the right fields, and index == disk', async () => {
    const { env, files, reconcile } = setup('initial')
    const result = await reconcile()
    expect(count(result.added)).toBe(Object.keys(files).length)
    expect(count(result.changed) + count(result.removed) + count(result.moved) + count(result.restored)).toBe(0)
    expect(count(result.errors)).toBe(0)
    expect(result.guarded).toBeFalsy()
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)

    const hero = await findRec(payload, env.sourceId, 'chars/hero/hero.glb')
    expect(hero).toMatchObject({
      sourceId: env.sourceId,
      name: 'hero.glb',
      ext: 'glb',
      kind: 'file',
      class: 'asset',
      size: 200,
      status: 'present',
    })
    expect(hero!.checksum).toBe(sha256(files['chars/hero/hero.glb']!))
    expect(hero!.identityKey).toBeTruthy()
    expect((await findRec(payload, env.sourceId, 'maps/level1.umap'))!.class).toBe('engine-binary')
    expect((await findRec(payload, env.sourceId, 'maps/hero.uasset'))!.class).toBe('engine-binary')
    // Unknown extensions are tracked as assets of type "other", never skipped.
    expect(await findRec(payload, env.sourceId, 'docs/notes.xyz')).toMatchObject({ class: 'asset', assetType: 'other' })
  })

  it('a second reconcile with nothing changed changes nothing', async () => {
    const { env, reconcile } = setup('noop')
    await reconcile()
    const before = await fetchFiles(payload, env.sourceId)
    const again = await reconcile()
    expect(count(again.added) + count(again.changed) + count(again.removed) + count(again.moved) + count(again.restored)).toBe(0)
    const after = await fetchFiles(payload, env.sourceId)
    expect(after.map((r) => r.id).sort()).toEqual(before.map((r) => r.id).sort())
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
  })
})

describe('add, change, delete', () => {
  it('picks up an added file', async () => {
    const { env, reconcile } = setup('add')
    await reconcile()
    write(env.root, 'chars/hero/hero_v2.png', bytes(77, 55))
    const r = await reconcile()
    expect(count(r.added)).toBe(1)
    const rec = await findRec(payload, env.sourceId, 'chars/hero/hero_v2.png')
    expect(rec).toMatchObject({ status: 'present', size: 55 })
    expect(rec!.checksum).toBe(sha256(bytes(77, 55)))
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
    expect((await fetchEvents(payload, rec!.id)).map((e) => e.type)).toContain('added')
  })

  it('detects a content change that keeps the same size', async () => {
    const { env, reconcile } = setup('samesize')
    await reconcile()
    const before = (await findRec(payload, env.sourceId, 'chars/hero/hero.png'))!
    rewriteSameSize(env.root, 'chars/hero/hero.png', bytes(99, 120))
    const r = await reconcile()
    expect(count(r.changed)).toBe(1)
    const after = (await findRec(payload, env.sourceId, 'chars/hero/hero.png'))!
    expect(after.id).toBe(before.id)
    expect(after.size).toBe(before.size)
    expect(after.checksum).not.toBe(before.checksum)
    expect(after.checksum).toBe(sha256(bytes(99, 120)))
    expect((await fetchEvents(payload, after.id)).map((e) => e.type)).toContain('changed')
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
  })

  it('marks a deleted file missing and keeps its record', async () => {
    const { env, reconcile } = setup('delete')
    await reconcile()
    const before = (await findRec(payload, env.sourceId, 'props/crate.obj'))!
    rm(env.root, 'props/crate.obj')
    const r = await reconcile()
    expect(count(r.removed)).toBe(1)
    expect(r.guarded).toBeFalsy()
    const after = (await findRec(payload, env.sourceId, 'props/crate.obj'))!
    expect(after.id).toBe(before.id)
    expect(after.status).toBe('missing')
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
    expect((await fetchEvents(payload, after.id)).map((e) => e.type)).toContain('removed')
  })
})

describe('rename and move keep the record id', () => {
  it('rename in place', async () => {
    const { env, reconcile } = setup('rename')
    await reconcile()
    const before = (await findRec(payload, env.sourceId, 'chars/villain.fbx'))!
    mv(env.root, 'chars/villain.fbx', 'chars/boss.fbx')
    const r = await reconcile()
    expect(count(r.moved)).toBe(1)
    expect(count(r.added)).toBe(0)
    expect(count(r.removed)).toBe(0)
    const after = (await fetchFiles(payload, env.sourceId)).filter((x) => x.id === before.id)
    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({ relPath: 'chars/boss.fbx', name: 'boss.fbx', status: 'present' })
    const moved = (await fetchEvents(payload, before.id)).find((e) => e.type === 'moved')
    expect(moved).toMatchObject({ fromPath: 'chars/villain.fbx', toPath: 'chars/boss.fbx' })
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
  })

  it('move across folders', async () => {
    const { env, reconcile } = setup('move')
    await reconcile()
    const before = (await findRec(payload, env.sourceId, 'maps/hero.uasset'))!
    mv(env.root, 'maps/hero.uasset', 'chars/archive/old/hero.uasset')
    const r = await reconcile()
    expect(count(r.moved)).toBe(1)
    const after = (await fetchFiles(payload, env.sourceId)).find((x) => x.id === before.id)!
    expect(after.relPath).toBe('chars/archive/old/hero.uasset')
    expect(after.status).toBe('present')
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
  })

  it('moving a whole folder keeps every child id', async () => {
    const { env, reconcile } = setup('dirmove')
    await reconcile()
    const children = ['chars/hero/hero.glb', 'chars/hero/hero.png', 'chars/hero/hero.tscn']
    const ids = new Map<string, string | number>()
    for (const c of children) ids.set(c.replace('chars/hero/', ''), (await findRec(payload, env.sourceId, c))!.id)
    mv(env.root, 'chars/hero', 'characters/heroes/hero_v2')
    const r = await reconcile()
    expect(count(r.moved)).toBe(3)
    expect(count(r.added)).toBe(0)
    expect(count(r.removed)).toBe(0)
    const all = await fetchFiles(payload, env.sourceId)
    for (const [name, id] of ids) {
      const rec = all.find((x) => x.id === id)!
      expect(rec.relPath).toBe(`characters/heroes/hero_v2/${name}`)
      expect(rec.status).toBe('present')
    }
    expect(all.some((x) => x.status === 'missing')).toBe(false)
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
  })

  it('keeps the same id through a chain of moves and records each hop', async () => {
    const { env, reconcile } = setup('chain')
    await reconcile()
    const id = (await findRec(payload, env.sourceId, 'props/Barrel.png'))!.id
    mv(env.root, 'props/Barrel.png', 'props/barrel_old.png')
    await reconcile()
    mv(env.root, 'props/barrel_old.png', 'archive/barrel_old.png')
    await reconcile()
    mv(env.root, 'archive/barrel_old.png', 'props/Barrel.png')
    await reconcile()
    const rec = (await fetchFiles(payload, env.sourceId)).filter((r) => r.id === id)
    expect(rec).toHaveLength(1)
    expect(rec[0]!.relPath).toBe('props/Barrel.png')
    expect((await fetchEvents(payload, id)).filter((e) => e.type === 'moved')).toHaveLength(3)
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
  })

  it('a case-only rename updates relPath in place (case-insensitive roots)', async (ctx) => {
    const { env, reconcile } = setup('case')
    if (!isCaseInsensitiveFs(env.base)) ctx.skip() // on a case-sensitive disk this is a normal move, covered above
    await reconcile()
    const before = (await findRec(payload, env.sourceId, 'props/Barrel.png'))!
    mv(env.root, 'props/Barrel.png', 'props/barrel.png')
    await reconcile()
    const all = (await fetchFiles(payload, env.sourceId)).filter((r) => r.identityKey === before.identityKey)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ id: before.id, relPath: 'props/barrel.png', name: 'barrel.png', status: 'present' })
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
  })
})

describe('duplicate content', () => {
  it('renamed duplicates keep their own identity (matched by file identity, not by guessing)', async () => {
    const { env, reconcile } = setup('dup-rename', { seed: false })
    for (let i = 0; i < 6; i++) write(env.root, `filler/f${i}.png`, bytes(100 + i, 30 + i))
    write(env.root, 'a/dup.png', bytes(5, 80))
    write(env.root, 'b/dup.png', bytes(5, 80))
    await reconcile()
    const a = (await findRec(payload, env.sourceId, 'a/dup.png'))!
    const b = (await findRec(payload, env.sourceId, 'b/dup.png'))!
    expect(a.checksum).toBe(b.checksum)
    mv(env.root, 'a/dup.png', 'x/first.png')
    mv(env.root, 'b/dup.png', 'y/second.png')
    await reconcile()
    const all = await fetchFiles(payload, env.sourceId)
    expect(all.find((r) => r.id === a.id)!.relPath).toBe('x/first.png')
    expect(all.find((r) => r.id === b.id)!.relPath).toBe('y/second.png')
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
  })

  it('ambiguous copies are never linked to a deleted original', async () => {
    const { env, reconcile } = setup('dup-ambiguous', { seed: false })
    for (let i = 0; i < 6; i++) write(env.root, `filler/f${i}.png`, bytes(100 + i, 30 + i))
    write(env.root, 'a/one.png', bytes(5, 80))
    write(env.root, 'b/two.png', bytes(5, 80))
    await reconcile()
    const oldA = (await findRec(payload, env.sourceId, 'a/one.png'))!
    const oldB = (await findRec(payload, env.sourceId, 'b/two.png'))!
    // Delete both originals and create fresh copies (new file identity) under unrelated names
    // and folders. Identical content on both sides: there is no way to know which is which.
    rm(env.root, 'a/one.png')
    rm(env.root, 'b/two.png')
    write(env.root, 'c/alpha.png', bytes(5, 80))
    write(env.root, 'd/beta.png', bytes(5, 80))
    const r = await reconcile()
    expect(count(r.moved)).toBe(0)
    const all = await fetchFiles(payload, env.sourceId)
    expect(all.find((x) => x.id === oldA.id)!.status).toBe('missing')
    expect(all.find((x) => x.id === oldB.id)!.status).toBe('missing')
    for (const rel of ['c/alpha.png', 'd/beta.png']) {
      const rec = all.find((x) => x.relPath === rel)!
      expect(rec.status).toBe('present')
      expect([oldA.id, oldB.id]).not.toContain(rec.id)
    }
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
  })
})

describe('classifier and ignore rules', () => {
  it('code files get class "code" and their bytes are never read', async () => {
    const spy = spyAdapter()
    const { env, reconcile } = setup('code', { adapter: spy.adapter })
    const code = ['scripts/player.gd', 'scripts/enemy.gml', 'src/main.cs', 'src/native.cpp', 'shaders/fx.glsl', 'shaders/lit.hlsl']
    for (const c of code) write(env.root, c, 'secret source text')
    write(env.root, 'shaders/water.gdshader', 'shader_type spatial;\n')
    await reconcile()
    for (const c of code) expect(await findRec(payload, env.sourceId, c), c).toMatchObject({ class: 'code', status: 'present' })
    expect(await findRec(payload, env.sourceId, 'shaders/water.gdshader')).toMatchObject({ class: 'asset', assetType: 'gdshader', status: 'present' })
    expect(await findRec(payload, env.sourceId, 'chars/hero/hero.glb')).toMatchObject({ class: 'asset' })
    const codeExt = /\.(gd|gml|cs|cpp|glsl|hlsl)$/
    const reads = spy.calls.filter((c) => (c.method === 'openRead' || c.method === 'readBytes') && codeExt.test(c.rel))
    expect(reads).toEqual([])
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
  })

  it('never indexes or touches .git, node_modules or .godot', async () => {
    const spy = spyAdapter()
    const { env, reconcile } = setup('ignored', { adapter: spy.adapter })
    const hidden = [
      '.git/config',
      '.git/objects/ab/cdef.png',
      'node_modules/pkg/logo.png',
      'node_modules/pkg/index.js',
      '.godot/imported/hero.png-1234.ctex',
      '.godot/editor/layout.cfg',
      'chars/.git/HEAD',
    ]
    for (const h of hidden) write(env.root, h, bytes(3, 20))
    await reconcile()
    // A later change inside an ignored folder must stay invisible too.
    write(env.root, '.godot/imported/new.png', bytes(4, 20))
    rm(env.root, 'node_modules/pkg/logo.png')
    await reconcile()
    const recs = await fetchFiles(payload, env.sourceId)
    expect(recs.filter((r) => /(^|\/)(\.git|node_modules|\.godot)\//.test(r.relPath))).toEqual([])
    expect(spy.calls.filter((c) => /(^|\/)(\.git|node_modules|\.godot)(\/|$)/.test(c.rel))).toEqual([])
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
  })

  it('honours a .gamegridignore at the root', async () => {
    const { env, reconcile } = setup('gamegridignore')
    write(env.root, '.gamegridignore', '# renders are huge\nexports/\n*.psd\n')
    write(env.root, 'exports/final.png', bytes(8, 30))
    write(env.root, 'exports/deep/final2.png', bytes(9, 30))
    write(env.root, 'chars/hero/hero.psd', bytes(6, 30))
    write(env.root, 'chars/hero/hero_keep.png', bytes(7, 30))
    await reconcile()
    const recs = await fetchFiles(payload, env.sourceId)
    expect(recs.some((r) => r.relPath.startsWith('exports/'))).toBe(false)
    expect(recs.some((r) => r.relPath.endsWith('.psd'))).toBe(false)
    expect(recs.find((r) => r.relPath === 'chars/hero/hero_keep.png')?.status).toBe('present')
    await expectIndexMatchesDisk(payload, env.sourceId, env.root, {
      isIgnored: (rel, isDir) => (isDir ? rel === 'exports' || rel.startsWith('exports/') : rel.endsWith('.psd')),
      tolerate: (rel) => rel === '.gamegridignore', // the file may itself be tracked or not
    })
  })
})

describe('mass-delete guard', () => {
  it('more than half deleted: guarded, and nothing is marked missing', async () => {
    const { env, files, reconcile } = setup('guard')
    await reconcile()
    const names = Object.keys(files)
    for (const n of names.slice(0, 6)) rm(env.root, n) // 6 of 10
    const r = await reconcile()
    expect(r.guarded).toBeTruthy()
    expect(count(r.removed)).toBe(0)
    const recs = await fetchFiles(payload, env.sourceId)
    expect(recs).toHaveLength(names.length)
    expect(recs.filter((x) => x.status === 'missing')).toEqual([])
  })

  it('under half deleted: not guarded, those files are marked missing', async () => {
    const { env, files, reconcile } = setup('noguard')
    await reconcile()
    const names = Object.keys(files)
    for (const n of names.slice(0, 4)) rm(env.root, n) // 4 of 10
    const r = await reconcile()
    expect(r.guarded).toBeFalsy()
    expect(count(r.removed)).toBe(4)
    expect((await fetchFiles(payload, env.sourceId)).filter((x) => x.status === 'missing')).toHaveLength(4)
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
  })
})

describe('restore', () => {
  it('a missing file reattaches when it comes back at the same path', async () => {
    const { env, files, reconcile } = setup('restore-same')
    await reconcile()
    const before = (await findRec(payload, env.sourceId, 'chars/villain.fbx'))!
    rm(env.root, 'chars/villain.fbx')
    await reconcile()
    expect((await findRec(payload, env.sourceId, 'chars/villain.fbx'))!.status).toBe('missing')
    write(env.root, 'chars/villain.fbx', files['chars/villain.fbx']!)
    const r = await reconcile()
    expect(count(r.restored)).toBe(1)
    expect(count(r.added)).toBe(0)
    const after = (await fetchFiles(payload, env.sourceId)).filter((x) => x.relPath === 'chars/villain.fbx')
    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({ id: before.id, status: 'present' })
    expect((await fetchEvents(payload, before.id)).map((e) => e.type)).toContain('restored')
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
  })

  it('a missing file reattaches by checksum when restored somewhere else', async () => {
    const { env, files, reconcile } = setup('restore-elsewhere')
    await reconcile()
    const before = (await findRec(payload, env.sourceId, 'chars/villain.fbx'))!
    rm(env.root, 'chars/villain.fbx')
    await reconcile()
    write(env.root, 'backup/restored/villain.fbx', files['chars/villain.fbx']!)
    await reconcile()
    const all = await fetchFiles(payload, env.sourceId)
    const rec = all.find((x) => x.id === before.id)!
    expect(rec).toMatchObject({ relPath: 'backup/restored/villain.fbx', status: 'present' })
    expect(all.filter((x) => x.checksum === before.checksum && x.status === 'present')).toHaveLength(1)
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
  })
})

describe('bad input does not break the scan', () => {
  it('a file deleted mid-scan is survived', async () => {
    const spy = spyAdapter()
    const { env, reconcile } = setup('midscan', { adapter: spy.adapter })
    write(env.root, 'victim/victim.png', bytes(42, 64))
    let deleted = false
    spy.hooks.beforeHash = (rel) => {
      if (rel === 'victim/victim.png' && !deleted) {
        fs.rmSync(abs(env.root, rel), { force: true })
        deleted = true
      }
    }
    const result = await reconcile() // must resolve, not reject
    expect(deleted).toBe(true)
    expect(result).toBeTruthy()
    const recs = await fetchFiles(payload, env.sourceId)
    expect(recs.filter((r) => r.status === 'present' && r.relPath !== 'victim/victim.png').length).toBe(10)
    expect(recs.find((r) => r.relPath === 'victim/victim.png')?.status ?? 'missing').not.toBe('present')
    spy.hooks.beforeHash = undefined
    await reconcile()
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
  })

  it('an unreadable file is recorded as an error and the rest are indexed; it recovers later', async () => {
    const spy = spyAdapter()
    const { env, reconcile } = setup('unreadable', { adapter: spy.adapter })
    write(env.root, 'locked/locked.png', bytes(43, 64))
    spy.hooks.hashError = (rel) =>
      rel === 'locked/locked.png' ? Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }) : undefined
    const r = await reconcile()
    expect(count(r.errors)).toBeGreaterThanOrEqual(1)
    const rec = (await findRec(payload, env.sourceId, 'locked/locked.png'))!
    expect(rec.status).toBe('error')
    expect((await live(env)).length).toBe(10)
    await expectIndexMatchesDisk(payload, env.sourceId, env.root, { allowError: true })

    spy.hooks.hashError = undefined
    write(env.root, 'locked/locked.png', bytes(44, 64)) // touch it so the fingerprint changes
    await reconcile()
    const healed = (await findRec(payload, env.sourceId, 'locked/locked.png'))!
    expect(healed.id).toBe(rec.id)
    expect(healed.status).toBe('present')
    expect(healed.checksum).toBe(sha256(bytes(44, 64)))
    await expectIndexMatchesDisk(payload, env.sourceId, env.root)
  })

  it('odd file names (emoji, spaces, # and %, leading dots, CJK) are indexed under NFC paths', async () => {
    const { env, reconcile } = setup('oddnames')
    const odd = ['emoji 🎮 sprite.png', 'two  spaces .png', 'hash#and%20pct.png', '.hidden.png', 'ünï-cödé.glb', '日本語.png']
    if (process.platform !== 'win32') odd.push('trailing.dot.', 'quote"s.png')
    for (const o of odd) write(env.root, `odd/${o}`, bytes(60 + odd.indexOf(o), 24))
    const result = await reconcile()
    expect(result).toBeTruthy()
    const recs = await fetchFiles(payload, env.sourceId)
    for (const o of odd) {
      const rel = `odd/${o}`.normalize('NFC')
      expect(recs.some((r) => r.relPath === rel), rel).toBe(true)
    }
    // Everything else still indexed, and nothing indexed twice.
    expect((await live(env)).length).toBeGreaterThanOrEqual(10)
    await expectIndexMatchesDisk(payload, env.sourceId, env.root, { allowError: true })
  })
  // FINDING for File IO: the adapter lists names as NFC, but on filesystems that do not normalize
  // (NTFS, ext4) a file saved with a decomposed (NFD) name only opens under that NFD name, so
  // stat/hash of the NFC path can fail. The scan must still finish and index everything else;
  // the NFD file itself is allowed to be 'error' until the adapter resolves the real name.
  it('a decomposed (NFD) file name does not break the scan', async () => {
    const { env, reconcile } = setup('nfd')
    const nfdRel = 'odd/café.png' // e + combining acute: a genuinely decomposed name
    write(env.root, nfdRel, bytes(61, 24))
    const result = await reconcile()
    expect(result).toBeTruthy()
    expect((await live(env)).length).toBeGreaterThanOrEqual(10)
    const rec = (await fetchFiles(payload, env.sourceId)).find((r) => r.relPath === nfdRel)
    expect(rec?.status).toBe('present')
    expect(rec?.checksum).toMatch(/^sha256:/)
    await expectIndexMatchesDisk(payload, env.sourceId, env.root, { allowError: true })
  })
})
