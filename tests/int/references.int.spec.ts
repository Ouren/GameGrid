/**
 * The engine-neutral reference store (src/model/references.ts): validation, replace semantics, resolution
 * (path, case, key), relinking, the two reads, and the runner storing what an analyzer reports. No file is read:
 * records are written the way the indexer writes them, and the analyzer is a stub.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runAnalysis } from '@/analysis/runner'
import type { AnalysisResult, Analyzer, FileDoc } from '@/analysis/types'
import {
  REFERENCE_LIMITS,
  deleteForAnalyzer,
  deleteForFile,
  referenceKindLabels,
  registerReferenceKind,
  relinkUnresolved,
  replaceKeys,
  replaceReferences,
  resolveKeysOf,
  resolveReferencesOf,
  usedBy,
  usesOf,
  validateKey,
  validateKeys,
  validateReference,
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

  it('labels: a registered kind uses its wording, an unknown one is capitalised', () => {
    expect(referenceKindLabels('sub-resource')).toEqual({ uses: 'Sub resource', usedBy: 'Sub resource' })
    registerReferenceKind('scene-instance', { uses: 'Instances', usedBy: 'Instanced by' })
    expect(referenceKindLabels('scene-instance')).toEqual({ uses: 'Instances', usedBy: 'Instanced by' })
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
    expect(p2.total).toBe(4)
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
