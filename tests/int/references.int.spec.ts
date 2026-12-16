/**
 * The engine-neutral reference store (src/model/references.ts): validation, replace semantics, resolution
 * (path, case, key), relinking, the two reads, and the runner storing what an analyzer reports. No file is read:
 * records are written the way the indexer writes them, and the analyzer is a stub.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { invalidateAnalyses, noteInvalidation, runAnalysis, SUPERSEDED } from '@/analysis/runner'
import type { AnalysisResult, Analyzer, FileDoc } from '@/analysis/types'
import {
  REFERENCE_LIMITS,
  deleteForAnalyzer,
  deleteForFile,
  referenceKindLabels,
  relinkUnresolved,
  replaceKeys,
  replaceReferences,
  resolveKeysOf,
  resolveReferencesOf,
  resolveWaitingOn,
  usedBy,
  usesOf,
  validateKey,
  validateKeys,
  validateReference,
  scopedKey,
  unscopedKey,
  validateReferences,
} from '@/model/references'
import { identityKey } from '@/storage/paths'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-references-')
let payload: Payload

const SRC = 'src-1'
const mk = (relPath: string, over: Record<string, unknown> = {}) =>
  mkFile(payload, { sourceId: SRC, relPath, name: relPath.split('/').pop(), identityKey: identityKey(relPath, false), assetType: 'other', ...over }).then((f) => String(f.id))
const setStatus = (id: string, status: string) => payload.update({ collection: 'files', id: Number(id), data: { status } as never, overrideAccess: true })
const refs = async (sourceFileId: string) =>
  (await payload.find({ collection: 'file-references', where: { sourceFileId: { equals: sourceFileId } }, sort: 'ordinal', limit: 100, pagination: false, overrideAccess: true })).docs
const keyRows = async (writerFileId: string) => (await payload.find({ collection: 'file-keys', where: { writerFileId: { equals: writerFileId } }, limit: 100, pagination: false, overrideAccess: true })).docs

beforeAll(async () => {
  payload = await boot()
})
afterAll(async () => {
  await payload?.destroy?.()
})

describe('validation', () => {
  it('keeps clean values, normalises to NFC, and drops hostile ones without repairing them', () => {
    expect(validateReference({ kind: 'texture', targetPath: 'a/b.png' })).toEqual({ kind: 'texture', targetPath: 'a/b.png' })
    expect(validateReference({ kind: 'x', targetKey: 'uid://abc' })).toEqual({ kind: 'x', targetKey: 'uid://abc' })
    expect(validateReference({ kind: 'x', targetPath: 'cafe\u0301/a.png' })?.targetPath).toBe('caf\u00e9/a.png')
    const bad = [
      { kind: 'x', targetPath: '../a.png' },
      { kind: 'x', targetPath: 'a/../b.png' },
      { kind: 'x', targetPath: '/abs.png' },
      { kind: 'x', targetPath: 'a\\b.png' },
      { kind: 'x', targetPath: 'C:/a.png' },
      { kind: 'x', targetPath: 'res://a.png' },
      { kind: 'x', targetPath: 'a\u0000b' },
      { kind: 'x', targetPath: 'a/\nb' },
      { kind: 'x', targetPath: 'a//b' },
      { kind: 'x', targetPath: 'a'.repeat(REFERENCE_LIMITS.path + 1) },
      { kind: 'x', targetKey: 'k'.repeat(REFERENCE_LIMITS.key + 1) },
      { kind: 'x', targetKey: 'a\u0007' },
      { kind: 'x' },
      { kind: 'X', targetPath: 'a' },
      { kind: '1x', targetPath: 'a' },
      { kind: 'x'.repeat(33), targetPath: 'a' },
      { targetPath: 'a' },
      { kind: 'x', targetPath: 5 },
      null,
      'text',
    ]
    for (const b of bad) expect(validateReference(b), JSON.stringify(b)).toBeNull()
    expect(validateReference({ kind: 'x', targetPath: 'a'.repeat(REFERENCE_LIMITS.path) })).not.toBeNull()
    expect(validateKey({ key: 'abc' })).toEqual({ key: 'abc' })
    expect(validateKey({ key: 'abc', ownerPath: 'dir/a.tres' })).toEqual({ key: 'abc', ownerPath: 'dir/a.tres' })
    expect(validateKey({ key: '' })).toBeNull()
    expect(validateKey({ key: 'a\u0000' })).toBeNull()
    expect(validateKey({ key: 'a', ownerPath: '../x' })).toBeNull()
  })

  it('collapses duplicates and counts what it dropped; keeps the first of equals; limits the count', () => {
    const v = validateReferences([
      { kind: 'a', targetPath: 'x' },
      { kind: 'a', targetPath: 'x' },
      { kind: 'b', targetPath: 'x' },
      { kind: 'a', targetPath: '../x' },
    ])
    expect(v.items).toEqual([
      { kind: 'a', targetPath: 'x' },
      { kind: 'b', targetPath: 'x' },
    ])
    expect(v.dropped).toBe(2)
    expect(v.truncated).toBe(false)
    const many = validateReferences(Array.from({ length: REFERENCE_LIMITS.perFile + 3 }, (_, i) => ({ kind: 'a', targetPath: `p/${i}` })))
    expect(many.items).toHaveLength(REFERENCE_LIMITS.perFile)
    expect(many.dropped).toBe(3)
    expect(many.truncated).toBe(true)
    const keys = validateKeys(Array.from({ length: REFERENCE_LIMITS.keysPerFile + 2 }, (_, i) => ({ key: `k${i}` })))
    expect(keys.items).toHaveLength(REFERENCE_LIMITS.keysPerFile)
    expect(keys.truncated).toBe(true)
    expect(validateReferences('nope')).toEqual({ items: [], dropped: 0, truncated: false })
  })

  it('survives random strings: whatever it keeps is clean and idempotent (seeded, bounded)', () => {
    let seed = 12345
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32)
    const alphabet = ['a', 'B', '/', '\\', '.', '..', ':', '\u0000', '\n', '\u00e9', 'e\u0301', ' ', '-', '_', '%', '\u202e', '0']
    const word = () => Array.from({ length: Math.floor(rnd() * 12) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('')
    for (let i = 0; i < 3000; i++) {
      const r = validateReference({ kind: rnd() < 0.8 ? 'kind-a' : word(), targetPath: rnd() < 0.7 ? word() : undefined, targetKey: rnd() < 0.5 ? word() : undefined })
      if (r) {
        expect(validateReference(r)).toEqual(r)
        if (r.targetPath !== undefined) {
          expect(r.targetPath).not.toMatch(/\\|^\/|[\u0000-\u001f]|^[A-Za-z][A-Za-z0-9+.-]*:/)
          expect(r.targetPath.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')).toBe(false)
          expect(r.targetPath.length).toBeLessThanOrEqual(REFERENCE_LIMITS.path)
        }
      }
      const k = validateKey({ key: word(), ownerPath: rnd() < 0.5 ? word() : undefined })
      if (k) expect(validateKey(k)).toEqual(k)
    }
  })

  it('labels: resolves by (analyzer, kind) cleanly and capitalises unknown kinds safely', () => {
    expect(referenceKindLabels('sub-resource')).toEqual({ uses: 'Sub resource', usedBy: 'Sub resource' })
    expect(referenceKindLabels('script', 'godot')).toEqual({ uses: 'Scripts', usedBy: 'Used as a script by' })
    expect(referenceKindLabels('script', 'unity')).toEqual({ uses: 'Scripts (by GUID)', usedBy: 'Attached to' })
    expect(referenceKindLabels('wad', 'quake-map')).toEqual({ uses: 'WAD files', usedBy: 'Used by maps' })
    expect(referenceKindLabels('constructor')).toEqual({ uses: 'Constructor', usedBy: 'Constructor' }) // not the object's own property
  })
})

describe('storing and replacing', () => {
  it('replaces by (file, analyzer), keeps order, and leaves other analyzers alone', async () => {
    const f = await mk('s/replace.scn')
    const report = await replaceReferences(payload, { sourceFileId: f, analyzer: 'one', refs: [{ kind: 'a', targetPath: 'x/1.png' }, { kind: 'a', targetPath: '../bad' }, { kind: 'b', targetKey: 'k1' }] })
    expect(report).toEqual({ stored: 2, dropped: 1, truncated: false })
    await replaceReferences(payload, { sourceFileId: f, analyzer: 'two', refs: [{ kind: 'c', targetPath: 'y.png' }] })
    expect((await refs(f)).filter((r) => r.analyzer === 'one').map((r) => [r.kind, r.ordinal])).toEqual([['a', 0], ['b', 1]])
    await replaceReferences(payload, { sourceFileId: f, analyzer: 'one', refs: [{ kind: 'z', targetPath: 'q.png' }] })
    expect((await refs(f)).map((r) => `${r.analyzer}:${r.kind}`).sort()).toEqual(['one:z', 'two:c'])
    await replaceReferences(payload, { sourceFileId: f, analyzer: 'one', refs: [] })
    expect((await refs(f)).map((r) => r.analyzer)).toEqual(['two'])
    await deleteForAnalyzer(payload, f, 'two')
    expect(await refs(f)).toHaveLength(0)
  })

  it('stores keys, drops bad ones, and deleteForFile removes both lists', async () => {
    const f = await mk('s/keys.scn')
    expect(await replaceKeys(payload, { writerFileId: f, analyzer: 'one', keys: [{ key: 'k-a' }, { key: 'k-a' }, { key: 'x\u0000' }, { key: 'k-b', ownerPath: 's/other.png' }] })).toEqual({ stored: 2, dropped: 2, truncated: false })
    await replaceReferences(payload, { sourceFileId: f, analyzer: 'one', refs: [{ kind: 'a', targetPath: 'p.png' }] })
    await deleteForFile(payload, f)
    expect(await refs(f)).toHaveLength(0)
    expect(await keyRows(f)).toHaveLength(0)
  })
})

describe('resolution', () => {
  it('resolves by exact path, then case, and treats a record that is not present as unresolved', async () => {
    const src = await mk('level/a.scn')
    const tex = await mk('art/Tex.png')
    const gone = await mk('art/gone.png')
    await setStatus(gone, 'missing')
    await replaceReferences(payload, {
      sourceFileId: src,
      analyzer: 'one',
      refs: [
        { kind: 'texture', targetPath: 'art/Tex.png' },
        { kind: 'texture', targetPath: 'art/tex.PNG' },
        { kind: 'texture', targetPath: 'art/gone.png' },
        { kind: 'texture', targetPath: 'art/nothing.png' },
      ],
    })
    await resolveReferencesOf(payload, src, 'one')
    const rows = await refs(src)
    expect(rows.map((r) => [r.targetFileId ?? null, r.via ?? null])).toEqual([[tex, 'path'], [tex, 'case'], [null, null], [null, null]])
    const uses = await usesOf(payload, src)
    expect(uses.map((u) => u.state)).toEqual(['ok', 'case', 'missing', 'missing'])
    expect(uses[0]!.target).toMatchObject({ id: tex, relPath: 'art/Tex.png', assetType: 'other', status: 'present' })
    expect(uses[3]).toMatchObject({ target: null, targetPath: 'art/nothing.png' })
  })

  it('does not cross folder sources', async () => {
    const src = await mk('x/cross.scn')
    await mk('x/other.png', { sourceId: 'another-source' })
    await replaceReferences(payload, { sourceFileId: src, analyzer: 'one', refs: [{ kind: 'a', targetPath: 'x/other.png' }] })
    await resolveReferencesOf(payload, src)
    expect((await refs(src))[0]!.targetFileId ?? null).toBeNull()
  })

  it('resolves by key when the path no longer matches, choosing the nearest owner and flagging the choice', async () => {
    const src = await mk('game/levels/one/level.scn')
    const near = await mk('game/levels/one/hero.png')
    const far = await mk('game/other/hero.png')
    for (const [f, key] of [[near, 'uid-hero'], [far, 'uid-hero']] as const) {
      await replaceKeys(payload, { writerFileId: f, analyzer: 'one', keys: [{ key }] })
      await resolveKeysOf(payload, f)
    }
    expect((await keyRows(near))[0]!.ownerFileId).toBe(near)
    await replaceReferences(payload, {
      sourceFileId: src,
      analyzer: 'one',
      refs: [{ kind: 'texture', targetPath: 'old/place/hero.png', targetKey: 'uid-hero' }, { kind: 'texture', targetKey: 'uid-hero' }, { kind: 'texture', targetKey: 'uid-none' }],
    })
    await resolveReferencesOf(payload, src, 'one')
    const rows = await refs(src)
    expect(rows.map((r) => [r.targetFileId ?? null, r.via ?? null, Boolean(r.ambiguous)])).toEqual([[near, 'key', true], [near, 'key', true], [null, null, false]])
    const uses = await usesOf(payload, src)
    expect(uses.map((u) => u.state)).toEqual(['ambiguous', 'ambiguous', 'missing'])
  })

  it('a single owner is not ambiguous: "moved" when the path was given, "ok" otherwise', async () => {
    const src = await mk('solo/a.scn')
    const owner = await mk('solo/moved/b.png')
    await replaceKeys(payload, { writerFileId: owner, analyzer: 'one', keys: [{ key: 'uid-solo' }] })
    await resolveKeysOf(payload, owner)
    await replaceReferences(payload, { sourceFileId: src, analyzer: 'one', refs: [{ kind: 'k', targetPath: 'solo/b.png', targetKey: 'uid-solo' }, { kind: 'k', targetKey: 'uid-solo' }] })
    await resolveReferencesOf(payload, src)
    expect((await usesOf(payload, src)).map((u) => [u.state, u.ambiguous])).toEqual([['moved', false], ['ok', false]])
  })

  it('a key owner that is not present is skipped', async () => {
    const src = await mk('skip/a.scn')
    const owner = await mk('skip/b.png')
    await replaceKeys(payload, { writerFileId: owner, analyzer: 'one', keys: [{ key: 'uid-skip' }] })
    await resolveKeysOf(payload, owner)
    await setStatus(owner, 'missing')
    await replaceReferences(payload, { sourceFileId: src, analyzer: 'one', refs: [{ kind: 'k', targetKey: 'uid-skip' }] })
    await resolveReferencesOf(payload, src)
    expect((await refs(src))[0]!.targetFileId ?? null).toBeNull()
  })

  it('a key row names its owner by path (a sidecar), and a code file can be a target', async () => {
    const sidecar = await mk('side/a.png.meta')
    const owner = await mk('side/a.png')
    const code = await mk('side/script.gd', { class: 'code', assetType: 'code', checksum: null })
    await replaceKeys(payload, { writerFileId: sidecar, analyzer: 'meta', keys: [{ key: 'uid-side', ownerPath: 'side/a.png' }, { key: 'uid-late', ownerPath: 'side/late.png' }] })
    await resolveKeysOf(payload, sidecar)
    expect((await keyRows(sidecar)).map((k) => [k.key, k.ownerFileId ?? null]).sort()).toEqual([['uid-late', null], ['uid-side', owner]])
    await replaceReferences(payload, { sourceFileId: owner, analyzer: 'one', refs: [{ kind: 'script', targetPath: 'side/script.gd' }] })
    await resolveReferencesOf(payload, owner)
    expect((await refs(owner))[0]!.targetFileId).toBe(code)
  })
})

describe('relinking', () => {
  it('relinks after a file moves, restores, or a key owner appears later', async () => {
    const src = await mk('rl/a.scn')
    const target = await mk('rl/t.png')
    await replaceReferences(payload, { sourceFileId: src, analyzer: 'one', refs: [{ kind: 'k', targetPath: 'rl/t.png' }, { kind: 'k', targetKey: 'uid-rl-late' }, { kind: 'k', targetPath: 'rl/new/t.png' }] })
    await resolveReferencesOf(payload, src)
    expect((await refs(src)).map((r) => r.targetFileId ?? null)).toEqual([target, null, null])

    // The target goes missing, a file appears at the third path, and a new file declares the key.
    await setStatus(target, 'missing')
    const moved = await mk('rl/new/t.png')
    const owner = await mk('rl/late.png')
    await replaceKeys(payload, { writerFileId: owner, analyzer: 'one', keys: [{ key: 'uid-rl-late' }] })
    await resolveKeysOf(payload, owner)

    const signal = new AbortController().signal
    const report = await relinkUnresolved(payload, { signal })
    expect(report.truncated).toBe(false)
    expect(report.relinked).toBeGreaterThanOrEqual(2)
    expect((await refs(src)).map((r) => r.targetFileId ?? null)).toEqual([null, owner, moved])

    // Restored: the first reference finds it again; nothing else changes.
    await setStatus(target, 'present')
    await relinkUnresolved(payload, {})
    expect((await refs(src)).map((r) => r.targetFileId ?? null)).toEqual([target, owner, moved])
    const again = await relinkUnresolved(payload, {})
    expect(again.relinked).toBe(0)
  })

  it('relinks key rows whose owner path appears later, honours maxRows and the signal, and counts rows still missing', async () => {
    const sidecar = await mk('rk/a.meta')
    await replaceKeys(payload, { writerFileId: sidecar, analyzer: 'meta', keys: [{ key: 'uid-rk', ownerPath: 'rk/later.png' }] })
    await resolveKeysOf(payload, sidecar)
    const first = await relinkUnresolved(payload, {})
    expect(first.stillMissing).toBeGreaterThan(0)
    const later = await mk('rk/later.png')
    const done = await relinkUnresolved(payload, {})
    expect(done.relinked).toBeGreaterThanOrEqual(1)
    expect((await keyRows(sidecar))[0]!.ownerFileId).toBe(later)

    const src = await mk('rk/b.scn')
    await replaceReferences(payload, { sourceFileId: src, analyzer: 'one', refs: Array.from({ length: 5 }, (_, i) => ({ kind: 'k', targetPath: `rk/none-${i}.png` })) })
    const limited = await relinkUnresolved(payload, { maxRows: 3, pageSize: 2 })
    expect(limited.checked).toBe(3)
    expect(limited.truncated).toBe(true)
    const ac = new AbortController()
    ac.abort()
    const stopped = await relinkUnresolved(payload, { signal: ac.signal })
    expect(stopped).toMatchObject({ checked: 0, truncated: true })
  })
})

describe('Used by', () => {
  it('lists only present sources, counts by kind, pages, filters kinds, and flags a lower bound', async () => {
    const target = await mk('ub/t.png')
    const sources: string[] = []
    for (let i = 0; i < 5; i++) {
      const s = await mk(`ub/s${i}.scn`)
      sources.push(s)
      await replaceReferences(payload, { sourceFileId: s, analyzer: 'one', refs: [{ kind: i % 2 ? 'a' : 'b', targetPath: 'ub/t.png' }] })
      await resolveReferencesOf(payload, s)
    }
    await setStatus(sources[4]!, 'missing')

    const all = await usedBy(payload, target)
    expect(all.total).toBe(4)
    expect(all.totalIsLowerBound).toBe(false)
    expect(all.byKind).toEqual({ b: 2, a: 2 })
    expect(all.rows.map((r) => r.source.id)).toEqual(sources.slice(0, 4))
    expect(all.rows[0]).toMatchObject({ kind: 'b', via: 'path', ambiguous: false, source: { name: 's0.scn', relPath: 'ub/s0.scn', assetType: 'other', status: 'present' } })
    expect(all.nextAfterId).toBeUndefined()

    const p1 = await usedBy(payload, target, { limit: 3 })
    expect(p1.rows).toHaveLength(3)
    expect(p1.nextAfterId).toBeDefined()
    const p2 = await usedBy(payload, target, { limit: 3, afterId: p1.nextAfterId })
    expect(p2.rows.map((r) => r.source.id)).toEqual([sources[3]])
    // The counts are from the start on every page, as before.
    expect(p2).toMatchObject({ total: 4, byKind: { b: 2, a: 2 }, totalIsLowerBound: false })
    expect(p1.total).toBe(4)
    expect(p2.nextAfterId).toBeUndefined()

    expect((await usedBy(payload, target, { excludeKinds: ['b'] })).rows.map((r) => r.kind)).toEqual(['a', 'a'])
    expect((await usedBy(payload, target, { kinds: ['b'] })).total).toBe(2)

    const capped = await usedBy(payload, target, { scanLimit: 2 })
    expect(capped.totalIsLowerBound).toBe(true)
    expect(capped.total).toBe(2)
    const exact = await usedBy(payload, target, { scanLimit: 5 })
    expect(exact.totalIsLowerBound).toBe(false)
  })

  it('shows nothing for a file nobody refers to', async () => {
    const lonely = await mk('ub/lonely.png')
    expect(await usedBy(payload, lonely)).toEqual({ total: 0, totalIsLowerBound: false, byKind: {}, rows: [] })
  })

  it('reads "unknown-target" when the stored target record no longer exists', async () => {
    const src = await mk('ut/a.scn')
    await payload.create({ collection: 'file-references', data: { sourceFileId: src, analyzer: 'one', kind: 'k', ordinal: 0, targetFileId: '99999999', targetPath: 'x', via: 'path' }, overrideAccess: true })
    expect((await usesOf(payload, src))[0]!.state).toBe('unknown-target')
  })
})

describe('the runner', () => {
  const access = {} as never
  const cache = { put: async () => undefined, delete: async () => undefined } as never
  let behaviour: () => Promise<AnalysisResult>
  let version = 1
  const stub = (): Analyzer => ({ id: 'stub', version, accepts: () => true, analyze: () => behaviour() })
  const run = (id: string) => runAnalysis({ payload, access, cache, analyzers: [stub()] }, id)

  it('stores what the analyzer reports, resolves it, keeps rows on undefined and on failure, replaces on an array, deletes on notApplicable', async () => {
    const target = await mk('run/t.png')
    const src = await mk('run/a.scn')
    version = 1
    behaviour = async () => ({ tags: [], metadata: {}, references: [{ kind: 'texture', targetPath: 'run/t.png' }, { kind: 'x', targetPath: '../bad' }], keys: [{ key: 'uid-run' }] })
    expect((await run(src)).ran).toEqual(['stub'])
    expect((await refs(src)).map((r) => [r.kind, r.targetFileId])).toEqual([['texture', target]])
    expect((await keyRows(src)).map((k) => [k.key, k.ownerFileId])).toEqual([['uid-run', src]])

    // A new analyzer version that does not emit the lists leaves the rows alone.
    version = 2
    behaviour = async () => ({ tags: [], metadata: {} })
    expect((await run(src)).ran).toEqual(['stub'])
    expect(await refs(src)).toHaveLength(1)
    expect(await keyRows(src)).toHaveLength(1)

    // A failed run keeps them.
    version = 3
    behaviour = async () => {
      throw new Error('boom')
    }
    expect((await run(src)).failed).toHaveLength(1)
    expect(await refs(src)).toHaveLength(1)

    // An empty array replaces; keys were not emitted, so they stay.
    version = 4
    behaviour = async () => ({ tags: [], metadata: {}, references: [] })
    await run(src)
    expect(await refs(src)).toHaveLength(0)
    expect(await keyRows(src)).toHaveLength(1)

    version = 5
    behaviour = async () => ({ tags: [], metadata: {}, references: [{ kind: 'texture', targetPath: 'run/t.png' }], keys: [] })
    await run(src)
    expect(await refs(src)).toHaveLength(1)
    expect(await keyRows(src)).toHaveLength(0)

    // Not this analyzer's kind of file after all: both lists go.
    version = 6
    behaviour = async () => ({ tags: [], metadata: {}, notApplicable: true })
    expect((await run(src)).removed).toEqual(['stub'])
    expect(await refs(src)).toHaveLength(0)
    expect(await keyRows(src)).toHaveLength(0)
  })

  it('resolves a reference to a key the same file declares', async () => {
    const src = await mk('run2/a.scn')
    version = 10
    behaviour = async () => ({ tags: [], metadata: {}, keys: [{ key: 'uid-self' }], references: [{ kind: 'self', targetKey: 'uid-self' }] })
    await run(src)
    expect((await refs(src))[0]).toMatchObject({ targetFileId: src, via: 'key' })
  })

  it('does not hand a FileDoc type problem to callers: the stub sees the record', async () => {
    const src = await mk('run3/a.scn')
    let seen: FileDoc | undefined
    version = 20
    behaviour = async () => ({ tags: [], metadata: {} })
    await runAnalysis({ payload, access, cache, analyzers: [{ id: 'peek', version: 1, accepts: (f) => ((seen = f), true), analyze: async () => ({ tags: [], metadata: {} }) }] }, src)
    expect(seen?.relPath).toBe('run3/a.scn')
  })
})

describe('byKind counts', () => {
  it('counts a kind named like an Object property as a number', async () => {
    const target = await mk('bk/target.png')
    const source = await mk('bk/source.txt')
    await replaceReferences(payload, { sourceFileId: source, analyzer: 'a', refs: [{ kind: 'constructor', targetPath: 'bk/target.png' }] })
    await resolveReferencesOf(payload, source)
    const u = await usedBy(payload, target)
    expect(u.byKind['constructor']).toBe(1)
  })
})

describe('keeping references fresh (items 1 to 7)', () => {
  const access = {} as never
  const cache = { put: async () => undefined, delete: async () => undefined } as never
  const setPath = (id: string, relPath: string) =>
    payload.update({ collection: 'files', id: Number(id), data: { relPath, name: relPath.split('/').pop(), identityKey: identityKey(relPath, false) } as never, overrideAccess: true })
  const metaRows = async (id: string) => (await payload.find({ collection: 'file-metadata', where: { fileRecordId: { equals: id } }, limit: 50, pagination: false })).docs
  const checksummed = (relPath: string, over: Record<string, unknown> = {}) => mk(relPath, { checksum: `sha256:${'ab'.repeat(32)}`, ...over })

  it('1: an analysis that writes a key resolves the references that waited for it', async () => {
    const scene = await mk('fr1/scene.scn')
    await replaceReferences(payload, { sourceFileId: scene, analyzer: 'a', refs: [{ kind: 'uses', targetKey: 'uid-fr1' }] })
    await resolveReferencesOf(payload, scene)
    expect((await refs(scene))[0]!.targetFileId ?? null).toBeNull()
    const owner = await checksummed('fr1/owner.png')
    const analyzer: Analyzer = { id: 'keyer', version: 1, accepts: () => true, analyze: async () => ({ tags: [], metadata: {}, keys: [{ key: 'uid-fr1' }] }) }
    await runAnalysis({ payload, access, cache, analyzers: [analyzer] }, owner)
    expect((await refs(scene))[0]).toMatchObject({ targetFileId: owner, via: 'key' })
  })

  it('1/3: resolveWaitingOn gives a new file the references written for its path, and a moved target is followed', async () => {
    const scene = await mk('fr3/scene.scn')
    const target = await mk('fr3/t.png')
    await replaceReferences(payload, { sourceFileId: scene, analyzer: 'a', refs: [{ kind: 'uses', targetPath: 'fr3/t.png', targetKey: 'uid-fr3' }] })
    await replaceKeys(payload, { writerFileId: target, analyzer: 'a', keys: [{ key: 'uid-fr3' }] })
    await resolveKeysOf(payload, target)
    await resolveReferencesOf(payload, scene)
    expect((await usesOf(payload, scene))[0]).toMatchObject({ state: 'ok' })

    // The target is renamed (same record): the row still points at it, but reads "moved", and is revisited.
    await setPath(target, 'fr3/moved/t.png')
    expect((await usesOf(payload, scene))[0]).toMatchObject({ state: 'moved' })
    await resolveWaitingOn(payload, { fileIds: [target] })
    expect((await refs(scene))[0]).toMatchObject({ targetFileId: target, via: 'key' })

    // A new file at the old path takes the reference over, although it was resolved by key.
    const fresh = await mk('fr3/t.png')
    await resolveWaitingOn(payload, { fileIds: [fresh] })
    expect((await refs(scene))[0]).toMatchObject({ targetFileId: fresh, via: 'path' })
    expect((await usesOf(payload, scene))[0]).toMatchObject({ state: 'ok' })
  })

  it('1: a file that appears at the path a key row names becomes that key owner, and its references follow', async () => {
    const sidecar = await mk('fr1b/a.png.uid')
    const scene = await mk('fr1b/s.scn')
    await replaceKeys(payload, { writerFileId: sidecar, analyzer: 'a', keys: [{ key: 'uid-fr1b', ownerPath: 'fr1b/a.png' }] })
    await replaceReferences(payload, { sourceFileId: scene, analyzer: 'a', refs: [{ kind: 'uses', targetKey: 'uid-fr1b' }] })
    await resolveKeysOf(payload, sidecar)
    await resolveReferencesOf(payload, scene)
    expect((await refs(scene))[0]!.targetFileId ?? null).toBeNull()
    const owner = await mk('fr1b/a.png')
    await resolveWaitingOn(payload, { fileIds: [owner] })
    expect((await keyRows(sidecar))[0]!.ownerFileId).toBe(owner)
    expect((await refs(scene))[0]).toMatchObject({ targetFileId: owner })
  })

  it('arrived: a reference resolved by case moves to the exact file when it arrives (a row that already has a target)', async () => {
    const mkCs = (relPath: string) => mk(relPath, { identityKey: identityKey(relPath, true) })
    const scene = await mkCs('arc/s.scn')
    const lower = await mkCs('arc/player.tscn')
    await replaceReferences(payload, { sourceFileId: scene, analyzer: 'a', refs: [{ kind: 'instances', targetPath: 'arc/Player.tscn' }] })
    await resolveReferencesOf(payload, scene)
    expect((await refs(scene))[0]).toMatchObject({ targetFileId: lower, via: 'case' })
    // The exact file arrives. relinkUnresolved only visits rows with no target, so the targeted pass is what fixes this.
    const exact = await mkCs('arc/Player.tscn')
    await relinkUnresolved(payload, {})
    expect((await refs(scene))[0]).toMatchObject({ targetFileId: lower })
    await resolveWaitingOn(payload, { fileIds: [exact] })
    expect((await refs(scene))[0]).toMatchObject({ targetFileId: exact, via: 'path' })
    expect((await usesOf(payload, scene))[0]).toMatchObject({ state: 'ok' })
  })

  it('3: usesOf reads "case" and "moved" from the target path it has now', async () => {
    const scene = await mk('fr3b/s.scn')
    const target = await mk('fr3b/Hero.png')
    await replaceReferences(payload, { sourceFileId: scene, analyzer: 'a', refs: [{ kind: 'uses', targetPath: 'fr3b/Hero.png' }] })
    await resolveReferencesOf(payload, scene)
    await setPath(target, 'fr3b/hero.png')
    expect((await usesOf(payload, scene))[0]!.state).toBe('case')
  })

  it('4: a file that moves with the same bytes is analysed again; one that did not move is skipped', async () => {
    const f = await checksummed('fr4/a.scn')
    let calls = 0
    const analyzer: Analyzer = {
      id: 'loc',
      version: 1,
      accepts: () => true,
      analyze: async ({ file }) => (calls++, { tags: [], metadata: {}, references: [{ kind: 'uses', targetPath: `${file.relPath}.dep` }] }),
    }
    const deps = { payload, access, cache, analyzers: [analyzer] }
    await runAnalysis(deps, f)
    expect((await runAnalysis(deps, f)).skipped).toEqual(['loc'])
    expect(calls).toBe(1)
    await setPath(f, 'fr4/b/a.scn')
    expect((await runAnalysis(deps, f)).ran).toEqual(['loc'])
    expect((await refs(f))[0]!.targetPath).toBe('fr4/b/a.scn.dep')
  })

  it('4: invalidateAnalyses makes the stored analyses of one analyzer run again', async () => {
    const f = await checksummed('fr4b/a.tscn', { ext: 'tscn' })
    const analyzer: Analyzer = { id: 'godotish', version: 1, accepts: () => true, analyze: async () => ({ tags: [], metadata: {} }) }
    const deps = { payload, access, cache, analyzers: [analyzer] }
    await runAnalysis(deps, f)
    expect((await runAnalysis(deps, f)).skipped).toEqual(['godotish'])
    expect(await invalidateAnalyses(deps, { sourceId: SRC, analyzer: 'godotish', exts: ['tscn'] })).toBeGreaterThanOrEqual(1)
    expect((await runAnalysis(deps, f)).ran).toEqual(['godotish'])
  })

  it('6: an analyzer that stops accepting a file loses its rows; a file that goes missing loses what it wrote', async () => {
    const f = await checksummed('fr6/a.tscn')
    let accepts = true
    const analyzer: Analyzer = {
      id: 'picky',
      version: 1,
      accepts: () => accepts,
      analyze: async () => ({ tags: [], metadata: {}, references: [{ kind: 'uses', targetPath: 'fr6/x.png' }], keys: [{ key: 'uid-fr6' }] }),
    }
    const deps = { payload, access, cache, analyzers: [analyzer] }
    await runAnalysis(deps, f)
    expect(await refs(f)).toHaveLength(1)
    accepts = false
    expect((await runAnalysis(deps, f)).removed).toEqual(['picky'])
    expect(await refs(f)).toHaveLength(0)
    expect(await keyRows(f)).toHaveLength(0)
    expect(await metaRows(f)).toHaveLength(0)

    accepts = true
    await runAnalysis(deps, f)
    expect(await refs(f)).toHaveLength(1)
    await setStatus(f, 'missing')
    await runAnalysis(deps, f)
    expect(await refs(f)).toHaveLength(0)
    expect(await keyRows(f)).toHaveLength(0)
    // It comes back: the analysis is not skipped as up to date.
    await setStatus(f, 'present')
    expect((await runAnalysis(deps, f)).ran).toEqual(['picky'])
    expect(await refs(f)).toHaveLength(1)
  })

  it('review 5: rows resolved through a key that loses its owner (analyzer stops accepting, file goes missing, key dropped) read as unresolved again', async () => {
    let accepts = true
    let keys = [{ key: 'uid-rv5' }, { key: 'uid-rv5b' }]
    const analyzer: Analyzer = { id: 'owner', version: 1, accepts: () => accepts, analyze: async () => ({ tags: [], metadata: {}, keys }) }
    const deps = { payload, access, cache, analyzers: [analyzer] }
    const owner = await checksummed('rv5/owner.tscn')
    const scene = await mk('rv5/scene.scn')
    await replaceReferences(payload, { sourceFileId: scene, analyzer: 'a', refs: [{ kind: 'uses', targetKey: 'uid-rv5' }, { kind: 'uses', targetKey: 'uid-rv5b' }] })
    await runAnalysis(deps, owner)
    expect((await refs(scene)).map((r) => r.targetFileId)).toEqual([owner, owner])

    // The analysis runs again and no longer declares one of the keys.
    keys = [{ key: 'uid-rv5' }]
    await invalidateAnalyses(deps, { sourceId: SRC, analyzer: 'owner', exts: ['tscn'] })
    await runAnalysis(deps, owner)
    expect((await refs(scene)).map((r) => r.targetFileId ?? null)).toEqual([owner, null])

    // The analyzer stops accepting the renamed file.
    accepts = false
    await runAnalysis(deps, owner)
    expect((await refs(scene)).map((r) => r.targetFileId ?? null)).toEqual([null, null])
    expect((await usesOf(payload, scene)).map((u) => u.state)).toEqual(['missing', 'missing'])

    // The file comes back, then goes missing.
    accepts = true
    keys = [{ key: 'uid-rv5' }]
    await runAnalysis(deps, owner)
    expect((await refs(scene))[0]!.targetFileId).toBe(owner)
    await setStatus(owner, 'missing')
    await runAnalysis(deps, owner)
    expect((await refs(scene))[0]!.targetFileId ?? null).toBeNull()
  })

  it('review 6: a row stored before the location marker existed is analysed again once its analyzer version is raised', async () => {
    const f = await checksummed('rv6/a.scn')
    const old: Analyzer = { id: 'oldref', version: 1, accepts: () => true, analyze: async ({ file }) => ({ tags: [], metadata: {}, references: [{ kind: 'uses', targetPath: `${file.relPath}.dep` }] }) }
    await runAnalysis({ payload, access, cache, analyzers: [old] }, f)
    // What an older build stored: no marker in the data.
    await payload.update({ collection: 'file-metadata', where: { fileRecordId: { equals: f } }, data: { data: {} }, overrideAccess: true })
    await setPath(f, 'rv6/b/a.scn')
    const next: Analyzer = { ...old, version: 2 }
    expect((await runAnalysis({ payload, access, cache, analyzers: [next] }, f)).ran).toEqual(['oldref'])
    expect((await refs(f))[0]!.targetPath).toBe('rv6/b/a.scn.dep')
  })

  it('review 2: resolveWaitingOn visits every waiting row, page by page, and stops on a cancel', async () => {
    const target = await mk('rv2/t.png')
    const scenes: string[] = []
    for (let i = 0; i < 5; i++) {
      const s = await mk(`rv2/s${i}.scn`)
      scenes.push(s)
      await replaceReferences(payload, { sourceFileId: s, analyzer: 'a', refs: [{ kind: 'uses', targetPath: 'rv2/t.png' }, { kind: 'uses', targetKey: 'uid-rv2' }] })
      await resolveReferencesOf(payload, s)
    }
    await replaceKeys(payload, { writerFileId: target, analyzer: 'a', keys: [{ key: 'uid-rv2' }] })
    await resolveKeysOf(payload, target)
    // The file is renamed (same record), and a new one takes the old path.
    await setPath(target, 'rv2/moved/t.png')
    const fresh = await mk('rv2/t.png')
    const ac = new AbortController()
    ac.abort()
    await expect(resolveWaitingOn(payload, { fileIds: [fresh], signal: ac.signal, pageSize: 2 })).rejects.toThrow()
    const r = await resolveWaitingOn(payload, { fileIds: [fresh], pageSize: 2 })
    expect(r.relinked).toBe(5)
    for (const s of scenes) expect((await refs(s))[0]).toMatchObject({ targetFileId: fresh, via: 'path' })
  })

  it('6: rows of missing sources do not use up the Used by cap', async () => {
    const target = await mk('fr6b/t.png')
    const gone: string[] = []
    for (let i = 0; i < 6; i++) gone.push(await mk(`fr6b/gone${i}.scn`, { status: 'missing' }))
    const live = await mk('fr6b/live.scn')
    for (const s of [...gone, live]) {
      await replaceReferences(payload, { sourceFileId: s, analyzer: 'a', refs: [{ kind: 'uses', targetPath: 'fr6b/t.png' }] })
      await resolveReferencesOf(payload, s)
    }
    // resolveReferencesOf needs a present source to resolve nothing wrong; point them by hand.
    for (const s of gone) await payload.update({ collection: 'file-references', where: { sourceFileId: { equals: s } }, data: { targetFileId: target }, overrideAccess: true })
    const u = await usedBy(payload, target, { scanLimit: 2 })
    expect(u.total).toBe(1)
    expect(u.rows.map((r) => r.source.id)).toEqual([live])
  })

  it('7: when storing the lists fails on a first analysis, the failure is recorded on the row that was created', async () => {
    const f = await checksummed('fr7/a.scn')
    const analyzer: Analyzer = { id: 'bad', version: 1, accepts: () => true, analyze: async () => ({ tags: [], metadata: {}, keys: [{ key: 'k' }], references: [{ kind: 'x', targetPath: 'a' }] }) }
    const holder = payload as unknown as { create: typeof payload.create }
    const orig = holder.create.bind(payload)
    holder.create = ((args: { collection: string }) => (args.collection === 'file-keys' ? Promise.reject(new Error('disk full')) : orig(args as never))) as typeof payload.create
    try {
      const report = await runAnalysis({ payload, access, cache, analyzers: [analyzer] }, f)
      expect(report.failed).toHaveLength(1)
    } finally {
      holder.create = orig
    }
    const rows = await metaRows(f)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.error).toContain('disk full')
    // The error row means the next pass tries again, and succeeds.
    expect((await runAnalysis({ payload, access, cache, analyzers: [analyzer] }, f)).ran).toEqual(['bad'])
    expect((await metaRows(f))[0]!.error ?? null).toBeNull()
  })

  it('9: on a case-sensitive root, files that differ only in case are an ambiguous match, and a lone one is found', async () => {
    const src = await mk('c9/a.scn')
    // A case-sensitive root stores the key with the case kept, so the three records have three different keys.
    const mkCs = (relPath: string) => mk(relPath, { identityKey: identityKey(relPath, true) })
    const one = await mkCs('c9art/Tex.png')
    const two = await mkCs('c9art/TEX.png')
    const solo = await mkCs('c9art/Solo Pack.png')
    await replaceReferences(payload, {
      sourceFileId: src,
      analyzer: 'one',
      refs: [
        { kind: 'uses', targetPath: 'c9art/tex.png' },
        { kind: 'uses', targetPath: 'c9art/Tex.png' },
        { kind: 'uses', targetPath: 'c9art/solo pack.png' },
        { kind: 'uses', targetPath: 'c9art/tex.png.bak' },
      ],
    })
    await resolveReferencesOf(payload, src, 'one')
    const rows = await refs(src)
    expect(rows.map((r) => [r.via ?? null, Boolean(r.ambiguous)])).toEqual([['case', true], ['path', false], ['case', false], [null, false]])
    expect([one, two]).toContain(rows[0]!.targetFileId)
    expect(rows[1]!.targetFileId).toBe(one)
    expect(rows[2]!.targetFileId).toBe(solo)
    expect((await usesOf(payload, src)).map((u) => u.state)).toEqual(['ambiguous', 'ok', 'case', 'missing'])
  })

  it('9b: unrelated paths that contain the written path do not crowd out the case-variant', async () => {
    const src = await mk('c9b/a.scn')
    for (let i = 0; i < 60; i++) await mk(`c9b/d${i}/zq9.png.import`, { identityKey: identityKey(`c9b/d${i}/zq9.png.import`, true) })
    const real = await mk('ZQ9.png', { identityKey: identityKey('ZQ9.png', true) })
    await replaceReferences(payload, { sourceFileId: src, analyzer: 'one', refs: [{ kind: 'uses', targetPath: 'zq9.png' }] })
    await resolveReferencesOf(payload, src, 'one')
    const rows = await refs(src)
    expect([rows[0]!.targetFileId, rows[0]!.via]).toEqual([real, 'case'])
  })

  it('8: a key resolves only inside its scope (a project folder), and the stored scope is not shown', async () => {
    const a = await mk('s8/projA/scene.scn')
    const b = await mk('s8/projB/scene.scn')
    const ownA = await mk('s8/projA/hero.png')
    const ownB = await mk('s8/projB/hero.png')
    for (const [f, scope] of [[ownA, 's8/projA'], [ownB, 's8/projB']] as const) {
      await replaceKeys(payload, { writerFileId: f, analyzer: 'one', keys: [{ key: 'uid://hero', scope }] })
      await resolveKeysOf(payload, f)
    }
    expect((await keyRows(ownA))[0]!.ownerFileId).toBe(ownA)
    for (const [f, scope] of [[a, 's8/projA'], [b, 's8/projB']] as const) {
      await replaceReferences(payload, { sourceFileId: f, analyzer: 'one', refs: [{ kind: 'uses', targetKey: 'uid://hero', scope }] })
      await resolveReferencesOf(payload, f, 'one')
    }
    expect((await refs(a))[0]).toMatchObject({ targetFileId: ownA, via: 'key', ambiguous: false })
    expect((await refs(b))[0]).toMatchObject({ targetFileId: ownB, via: 'key', ambiguous: false })
    // A reference with no scope, or another one, does not find a scoped owner.
    const c = await mk('s8/projC/scene.scn')
    await replaceReferences(payload, { sourceFileId: c, analyzer: 'one', refs: [{ kind: 'uses', targetKey: 'uid://hero', scope: 's8/projC' }, { kind: 'uses', targetKey: 'uid://hero' }] })
    await resolveReferencesOf(payload, c, 'one')
    expect((await refs(c)).map((r) => r.targetFileId ?? null)).toEqual([null, null])
    expect((await usesOf(payload, a))[0]!.targetKey).toBe('uid://hero')
    expect(validateReference({ kind: 'x', targetKey: 'k', scope: 'p/q' })?.targetKey).toBe(scopedKey('p/q', 'k'))
    expect(unscopedKey(scopedKey('p/q', 'k'))).toBe('k')
    expect(validateReference({ kind: 'x', targetKey: 'k', scope: '../x' })).toBeNull()
    expect(validateKey({ key: 'k', scope: 'a​b' })).toBeNull()
  })

  it('2: relinkUnresolved can be limited to one folder source', async () => {
    const a = await mk('fr2/a.scn')
    await replaceReferences(payload, { sourceFileId: a, analyzer: 'a', refs: [{ kind: 'uses', targetPath: 'fr2/late.png' }] })
    await resolveReferencesOf(payload, a)
    const late = await mk('fr2/late.png')
    expect((await relinkUnresolved(payload, { sourceId: 'another-source' })).relinked).toBe(0)
    expect((await refs(a))[0]!.targetFileId ?? null).toBeNull()
    expect((await relinkUnresolved(payload, { sourceId: SRC })).relinked).toBeGreaterThanOrEqual(1)
    expect((await refs(a))[0]!.targetFileId).toBe(late)
  })
})

describe('a result is not stored after the file, or what it was built from, changed meanwhile', () => {
  const access = {} as never
  const cache = { put: async () => undefined, delete: async () => undefined } as never
  const checksummed = (relPath: string, over: Record<string, unknown> = {}) => mk(relPath, { checksum: `sha256:${'cd'.repeat(32)}`, ...over })
  const metaRows = async (id: string) => (await payload.find({ collection: 'file-metadata', where: { fileRecordId: { equals: id } }, limit: 20, pagination: false, depth: 0, overrideAccess: true })).docs as unknown as { analyzer: string; analyzerVersion: number }[]
  /** An analyzer that stops inside analyze() until `release` is called. */
  function gated(id: string, refs: { kind: string; targetPath: string }[] = []) {
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const inside = new Promise<void>((r) => (entered = r))
    const analyzer: Analyzer = { id, version: 1, accepts: () => true, analyze: async () => (entered(), await gate, { tags: [], metadata: {}, references: refs }) }
    return { analyzer, release, inside }
  }

  it('a run that started before invalidateAnalyses is dropped and reported; the next run stores it', async () => {
    const f = await checksummed('inv1/proj/a.tscn', { sourceId: 'inv-src', ext: 'tscn' })
    const { analyzer, release, inside } = gated('inv-a', [{ kind: 'uses', targetPath: 'inv1/x.png' }])
    const deps = { payload, access, cache, analyzers: [analyzer] }
    const running = runAnalysis(deps, f)
    await inside
    await invalidateAnalyses(deps, { sourceId: 'inv-src', analyzer: 'inv-a', exts: ['tscn'], folders: ['inv1/proj'] })
    release()
    const report = await running
    expect(report.ran).toEqual([])
    expect(report.failed).toEqual([{ analyzer: 'inv-a', error: SUPERSEDED }])
    expect(await metaRows(f)).toEqual([])
    expect(await refs(f)).toHaveLength(0)
    expect((await runAnalysis({ payload, access, cache, analyzers: [{ ...analyzer, analyze: async () => ({ tags: [], metadata: {} }) }] }, f)).ran).toEqual(['inv-a'])
  })

  it('an invalidation of another folder does not touch the run, and invalidateAnalyses leaves other folders alone', async () => {
    const inside = await checksummed('inv2/in/a.tscn', { sourceId: 'inv-src2', ext: 'tscn' })
    const outside = await checksummed('inv2/out/b.tscn', { sourceId: 'inv-src2', ext: 'tscn' })
    const ok: Analyzer = { id: 'inv-b', version: 1, accepts: () => true, analyze: async () => ({ tags: [], metadata: {} }) }
    const deps = { payload, access, cache, analyzers: [ok] }
    await runAnalysis(deps, inside)
    expect(await invalidateAnalyses(deps, { sourceId: 'inv-src2', analyzer: 'inv-b', exts: ['tscn'], folders: ['inv2/in'] })).toBe(1) // not the file in the other folder
    expect((await metaRows(inside))[0]!.analyzerVersion).toBe(0)
    const g = gated('inv-b')
    const running = runAnalysis({ payload, access, cache, analyzers: [g.analyzer] }, outside)
    await g.inside
    await invalidateAnalyses(deps, { sourceId: 'inv-src2', analyzer: 'inv-b', exts: ['tscn'], folders: ['inv2/in'] })
    g.release()
    expect((await running).ran).toEqual(['inv-b']) // another folder's project moved: no reason to redo this one
    expect((await metaRows(outside))[0]!.analyzerVersion).toBe(1)
  })

  it('an invalidation between the check and the write leaves the stored row out of date', async () => {
    const f = await checksummed('inv3/proj/a.tscn', { sourceId: 'inv-src3', ext: 'tscn' })
    const analyzer: Analyzer = { id: 'inv-c', version: 1, accepts: () => true, analyze: async () => ({ tags: [], metadata: {}, references: [] }) }
    const late = new Proxy(payload, {
      get(target, name) {
        const v = Reflect.get(target, name) as unknown
        if (typeof v !== 'function') return v
        if (name !== 'create') return v.bind(target)
        return async (args: { collection: string }) => {
          const made = await (v as (a: unknown) => Promise<unknown>).call(target, args)
          if (args.collection === 'file-metadata') noteInvalidation('inv-src3', ['inv3/proj'])
          return made
        }
      },
    }) as Payload
    const report = await runAnalysis({ payload: late, access, cache, analyzers: [analyzer] }, f)
    expect(report.failed).toEqual([{ analyzer: 'inv-c', error: SUPERSEDED }])
    expect((await metaRows(f)).map((r) => r.analyzerVersion)).toEqual([0])
  })

  it('a file that went missing while its analysis ran gets no references or keys', async () => {
    const f = await checksummed('gone1/a.scn', { sourceId: 'gone-src' })
    const g = gated('gone-a', [{ kind: 'uses', targetPath: 'gone1/x.png' }])
    const running = runAnalysis({ payload, access, cache, analyzers: [g.analyzer] }, f)
    await g.inside
    await setStatus(f, 'missing')
    g.release()
    const report = await running
    expect(report.failed).toEqual([{ analyzer: 'gone-a', error: SUPERSEDED }])
    expect(await metaRows(f)).toEqual([])
    expect(await refs(f)).toHaveLength(0)
  })

  it('a file that goes missing just after the check is retired by the run itself', async () => {
    const f = await checksummed('gone2/a.scn', { sourceId: 'gone-src2' })
    const analyzer: Analyzer = { id: 'gone-b', version: 1, accepts: () => true, analyze: async () => ({ tags: [], metadata: {}, references: [{ kind: 'uses', targetPath: 'gone2/x.png' }], keys: [{ key: 'gone2-key' }] }) }
    const late = new Proxy(payload, {
      get(target, name) {
        const v = Reflect.get(target, name) as unknown
        if (typeof v !== 'function') return v
        if (name !== 'create') return v.bind(target)
        return async (args: { collection: string }) => {
          const made = await (v as (a: unknown) => Promise<unknown>).call(target, args)
          if (args.collection === 'file-metadata') await setStatus(f, 'missing')
          return made
        }
      },
    }) as Payload
    await runAnalysis({ payload: late, access, cache, analyzers: [analyzer] }, f)
    expect(await refs(f)).toHaveLength(0)
    expect(await keyRows(f)).toHaveLength(0)
  })

  it('deleteForFile names every analyzer with an analysis row, also those that wrote no references or keys', async () => {
    const f = await mk('del1/a.scn')
    for (const analyzer of ['del-one', 'del-two']) await payload.create({ collection: 'file-metadata', data: { fileRecordId: f, analyzer, analyzerVersion: 1, checksum: 'x', analyzedAt: new Date().toISOString() } as never, depth: 0 })
    await replaceReferences(payload, { sourceFileId: f, analyzer: 'del-one', refs: [{ kind: 'a', targetPath: 'p.png' }] })
    expect((await deleteForFile(payload, f)).sort()).toEqual(['del-one', 'del-two'])
    expect(await refs(f)).toHaveLength(0)
  })
})
