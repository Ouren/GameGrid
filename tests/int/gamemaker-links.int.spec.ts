/** An object's sprite is shown linked by the reference store alone, with its state, even when the path no longer matches exactly. */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { GAMEMAKER_KINDS } from '@/analysis/gamemakerKinds'
import { referenceKindLabels, replaceReferences, resolveReferencesOf, usesOf } from '@/model/references'
import { identityKey } from '@/storage/paths'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-gm-links-')
let payload: Payload

const mk = (relPath: string) =>
  mkFile(payload, { sourceId: 'gm-1', relPath, name: relPath.split('/').pop(), identityKey: identityKey(relPath, false), assetType: 'other' }).then((f) => String(f.id))

beforeAll(async () => {
  payload = await boot()
})
afterAll(async () => {
  await payload?.destroy?.()
})

describe('GameMaker links come from the store', () => {
  it('shows a case-mismatched sprite as linked, with its state', async () => {
    const obj = await mk('p/objects/o_a/o_a.yy')
    const spr = await mk('p/sprites/S_Hero/S_Hero.yy')
    await replaceReferences(payload, { sourceFileId: obj, analyzer: 'gamemaker', refs: [{ kind: 'sprite', targetPath: 'p/sprites/s_hero/s_hero.yy' }, { kind: 'parent-object', targetPath: 'p/objects/o_none/o_none.yy' }] })
    await resolveReferencesOf(payload, obj, 'gamemaker')
    const uses = await usesOf(payload, obj)
    expect(uses.map((u) => [u.kind, u.state])).toEqual([['sprite', 'case'], ['parent-object', 'missing']])
    expect(uses[0]!.target).toMatchObject({ id: spr, relPath: 'p/sprites/S_Hero/S_Hero.yy' })
  })

  it('has readable labels for every GameMaker kind', () => {
    expect(Object.keys(GAMEMAKER_KINDS).sort()).toEqual([
      'asset-sprite',
      'background',
      'collision',
      'font-atlas',
      'instance',
      'mask',
      'parent-object',
      'parent-room',
      'particle-sprite',
      'path',
      'room-order',
      'sequence',
      'sound',
      'sound-file',
      'sprite',
      'sprite-frame',
      'sprite-layer-frame',
      'tileset',
      'tileset-sprite',
    ])
    for (const [k, want] of Object.entries(GAMEMAKER_KINDS)) expect(referenceKindLabels(k), k).toEqual(want)
  })
})
