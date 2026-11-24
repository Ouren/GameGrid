import fs from 'fs'
import os from 'os'
import path from 'path'
import { getPayload, Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { applyDerivedTags, effectiveTags, effectiveTagsMany, setTagOverride, targetKeyOf } from '@/model'
import type { TagTarget } from '@/model'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-tagsmany-'))
process.env.DATABASE_URL = `file:${path.join(tmp, 'test.db').replace(/\\/g, '/')}`
process.env.PAYLOAD_SECRET ||= 'test-secret'

let payload: Payload
/** Numbered targets resolve to real records (the relationship tables enforce foreign keys). */
const realIds: Record<string, number> = {}
const T = (n: number, relationTo: TagTarget['relationTo'] = 'files'): TagTarget => ({ relationTo, value: realIds[`${relationTo}:${n}`] ?? 900000 + n })
const K = (n: number, relationTo: TagTarget['relationTo'] = 'files') => targetKeyOf(T(n, relationTo))

beforeAll(async () => {
  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config: await config })
  for (let n = 1; n <= 6; n++) {
    const f = await payload.create({
      collection: 'files',
      data: { sourceId: 's', relPath: `f${n}.png`, identityKey: `f${n}.png`, name: `f${n}.png`, kind: 'file', class: 'asset', assetType: 'png', size: 1, mtimeMs: 1, status: 'present', firstSeenAt: 'x', lastSeenAt: 'x' },
    })
    realIds[`files:${n}`] = f.id as number
  }
  const project = await payload.create({ collection: 'projects', data: { name: 'p' } })
  const asset = await payload.create({ collection: 'assets', data: { project: project.id, name: 'a', assetType: 'other', status: 'todo' } })
  realIds['assets:1'] = asset.id as number
  // 1: derived by two analyzers. 2: derived + 'remove' override. 3: derived + 'add' of a derived tag + manual add.
  // 4: only manual. 5: only a remove override (nothing derived). 6: nothing at all.
  await applyDerivedTags(payload, T(1), 'image', ['image', 'alpha'])
  await applyDerivedTags(payload, T(1), 'gltf', ['alpha', 'animated'])
  await applyDerivedTags(payload, T(2), 'image', ['image', 'oversize'])
  await setTagOverride(payload, T(2), 'oversize', 'remove')
  await applyDerivedTags(payload, T(3), 'image', ['image'])
  await setTagOverride(payload, T(3), 'image', 'add')
  await setTagOverride(payload, T(3), 'Hero', 'add')
  await setTagOverride(payload, T(4), 'prop', 'add')
  await setTagOverride(payload, T(5), 'image', 'remove')
  // a different target type sharing a numeric id must not mix
  await applyDerivedTags(payload, T(1, 'assets'), 'image', ['other-kind'])
})
afterAll(async () => {
  await payload?.destroy?.()
})

describe('effectiveTagsMany', () => {
  const targets = () => [T(1), T(2), T(3), T(4), T(5), T(6), T(1, 'assets')]

  it('gives exactly what effectiveTags gives, target by target', async () => {
    const many = await effectiveTagsMany(payload, targets())
    for (const t of targets()) expect(many.get(targetKeyOf(t)), targetKeyOf(t)).toEqual(await effectiveTags(payload, t))
  })

  it('applies the rule: derived + add - remove, sorted, with analyzers and the overridden flag', async () => {
    const many = await effectiveTagsMany(payload, targets())
    const names = (t: TagTarget) => many.get(targetKeyOf(t))!.map((e) => e.name)
    expect(many.get(K(1))).toEqual([
      { name: 'alpha', source: 'derived', analyzers: ['gltf', 'image'], overridden: false },
      { name: 'animated', source: 'derived', analyzers: ['gltf'], overridden: false },
      { name: 'image', source: 'derived', analyzers: ['image'], overridden: false },
    ])
    expect(names(T(2))).toEqual(['image']) // 'oversize' removed
    expect(many.get(K(3))).toEqual([
      { name: 'hero', source: 'manual', analyzers: [], overridden: true },
      { name: 'image', source: 'derived', analyzers: ['image'], overridden: true },
    ])
    expect(many.get(K(4))).toEqual([{ name: 'prop', source: 'manual', analyzers: [], overridden: true }])
    expect(names(T(5))).toEqual([]) // removing a tag nothing derived: still nothing
    expect(names(T(1, 'assets'))).toEqual(['other-kind']) // not mixed with files:1
  })

  it('has an entry for every requested target, empty when it has no tags, and handles duplicates and nothing', async () => {
    const many = await effectiveTagsMany(payload, [T(6), T(6), T(999)])
    expect([...many.keys()].sort()).toEqual([K(6), K(999)].sort())
    expect(many.get(K(6))).toEqual([])
    expect((await effectiveTagsMany(payload, [])).size).toBe(0)
  })

  it('uses a fixed number of queries however many targets there are', async () => {
    const counts: Record<string, number> = {}
    const holder = payload as unknown as { find: typeof payload.find }
    const orig = holder.find.bind(payload)
    holder.find = ((args: { collection: string }) => {
      counts[args.collection] = (counts[args.collection] ?? 0) + 1
      return orig(args as never)
    }) as typeof payload.find
    try {
      await effectiveTagsMany(payload, Array.from({ length: 300 }, (_, i) => T(i + 1)))
      expect(counts['tag-assignments']).toBe(1)
      expect(counts['tag-overrides']).toBe(1)
    } finally {
      holder.find = orig as typeof payload.find
    }
  })

  it('chunks very large requests but still returns every target', async () => {
    const many = await effectiveTagsMany(payload, Array.from({ length: 1000 }, (_, i) => T(i + 1)))
    expect(many.size).toBe(1000)
    expect(many.get(K(1))!.map((e) => e.name)).toEqual(['alpha', 'animated', 'image'])
    expect(many.get(K(4))!.map((e) => e.name)).toEqual(['prop'])
  })
})
