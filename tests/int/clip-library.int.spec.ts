import { describe, expect, it } from 'vitest'

import type { RigIndex } from '@/analysis/gltfRig'
import { rigIndex } from '@/analysis/gltfRig'
import { clipFileLabel, commonTag, isUsed, MATCH, matchClips, score, type RigFile } from '@/preview/clipLibrary'

const names = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`)
const rig = (over: Partial<RigIndex>): RigIndex => ({ joints: [], animated: [], clips: [], hasMesh: false, ...over })
const file = (id: string, folder: string, name: string, r: RigIndex): RigFile => ({ id, sourceId: '1', folder, name, rig: r })
const clip = { name: 'Take 001', length: 1, tracks: 5 }

describe('matching clip files to a model', () => {
  const model = rig({ joints: names('j', 10), hasMesh: true })

  it('scores exact, suggested and no match', () => {
    expect(score(model, rig({ animated: names('j', 10), clips: [clip] }))).toMatchObject({ kind: 'exact', hit: 1, cover: 1 })
    // 9 of 10 animated nodes are joints, 9 of 10 joints covered: suggested.
    expect(score(model, rig({ animated: [...names('j', 9), 'other'], clips: [clip] }))).toMatchObject({ kind: 'suggested' })
    expect(score(model, rig({ animated: names('x', 10), clips: [clip] }))).toBeNull()
    // covers less than 80 % of the model
    expect(score(model, rig({ animated: names('j', 7), clips: [clip] }))).toBeNull()
  })

  it('needs enough nodes, and clips', () => {
    expect(MATCH.minAnimated).toBe(4)
    expect(score(rig({ joints: names('j', 3) }), rig({ animated: names('j', 3), clips: [clip] }))).toBeNull()
    expect(score(model, rig({ animated: names('j', 10), clips: [] }))).toBeNull()
  })

  it('orders exact first and skips the model itself', () => {
    const m = file('m', 'a', 'Model.glb', model)
    const exact = file('e', 'a', 'E.glb', rig({ animated: names('j', 10), clips: [clip] }))
    const near = file('n', 'b', 'N.glb', rig({ animated: [...names('j', 9), 'other'], clips: [clip] }))
    const out = matchClips(m, [near, m, exact])
    expect(out.map((x) => x.file.id)).toEqual(['e', 'n'])
    expect(out[0].sameFolder).toBe(true)
    expect(out[1].sameFolder).toBe(false)
  })

  it('uses an exact match in the model folder, unless the user or the project says otherwise', () => {
    const m = file('m', 'a', 'M.glb', model)
    const [hit] = matchClips(m, [file('e', 'a', 'E.glb', rig({ animated: names('j', 10), clips: [clip] }))])
    const [far] = matchClips(m, [file('f', 'b', 'F.glb', rig({ animated: names('j', 10), clips: [clip] }))])
    expect(isUsed(hit, undefined, true)).toBe(true)
    expect(isUsed(hit, undefined, false)).toBe(false)
    expect(isUsed(hit, 'reject', true)).toBe(false)
    expect(isUsed(far, undefined, true)).toBe(false)
    expect(isUsed(far, 'use', false)).toBe(true)
  })
})

describe('names of clip files', () => {
  it('takes a tag off only when every offered file shares it', () => {
    const files = ['_ANIM_Grunt_AttackMelee.glb', '_ANIM_Grunt_Walk.glb']
    expect(commonTag(files)).toBe('_ANIM_')
    expect(clipFileLabel(files[0], '_ANIM_', 'Take 001', 1)).toBe('Grunt AttackMelee')
    expect(commonTag(['_ANIM_Grunt_Walk.glb', 'Run.glb'])).toBe('')
    expect(clipFileLabel('Run.glb', '', 'Take 001', 1)).toBe('Run')
    expect(clipFileLabel('Pack.glb', '', 'Walk', 3)).toBe('Pack: Walk')
  })
})

describe('the skeleton and clip index', () => {
  const json = {
    nodes: [{ name: 'Armature' }, { name: ' root ' }, { name: 'hip' }, {}],
    skins: [{ joints: [1, 2, 3] }],
    meshes: [{}],
    accessors: [{ max: [2.5] }, { max: [1] }],
    animations: [
      { name: 'Walk', samplers: [{ input: 0 }, { input: 1 }], channels: [{ target: { node: 1 } }, { target: { node: 2 } }, { target: { node: 2 } }] },
      { samplers: [{ input: 1 }], channels: [{ target: { node: 99 } }] },
    ],
  }
  it('lists joint and animated names once, trimmed, with clip lengths', () => {
    expect(rigIndex(json)).toEqual({
      joints: ['root', 'hip'],
      animated: ['root', 'hip'],
      clips: [
        { name: 'Walk', length: 2.5, tracks: 3 },
        { name: 'Clip 2', length: 1, tracks: 1 },
      ],
      hasMesh: true,
    })
  })
  it('is null without a skin or clip, and says when a list was cut', () => {
    expect(rigIndex({ nodes: [], meshes: [{}] })).toBeNull()
    const many = Array.from({ length: 600 }, (_, i) => ({ name: `n${i}` }))
    const out = rigIndex({ nodes: many, skins: [{ joints: many.map((_, i) => i) }] })
    expect(out?.joints.length).toBe(512)
    expect(out?.truncated).toBe(true)
  })
})
