import { describe, expect, it } from 'vitest'

import { glbImportClipNames, MAX_IMPORT_BYTES } from '@/engine/godot/glbImport'

// A made-up .glb.import in Godot's text form: one clip saved to its own resource, one not saved, one with slices.
const sample = `[remap]

importer="scene"

[params]

animation/import=true
_subresources={
"animations": {
"Take 001|BaseLayer": {
"save_to_file/enabled": true,
"save_to_file/fallback_path": "res://anims/hero_swing.anim",
"save_to_file/path": "uid://abc",
"slice_1/end_frame": 0,
"slice_1/name": "",
"slice_1/save_to_file/enabled": false,
"slice_1/save_to_file/fallback_path": "res://anims/ignored.anim"
},
"Quiet": {
"save_to_file/enabled": false,
"save_to_file/fallback_path": "res://anims/not_saved.anim"
},
"Spin \\"fast\\"": {
"save_to_file/enabled": true,
"save_to_file/fallback_path": "res://a/b/hero_spin.anim"
}
},
"meshes": {
"Body": {
"save_to_file/enabled": true,
"save_to_file/fallback_path": "res://meshes/body.res"
}
}
}
`

describe('.glb.import clip names', () => {
  it('maps each saved clip to the resource name, ignoring slices, unsaved clips and meshes', () => {
    expect(glbImportClipNames(sample)).toEqual({ 'Take 001|BaseLayer': 'hero_swing', 'Spin "fast"': 'hero_spin' })
  })

  it('says nothing for text without animations, odd text or a huge file', () => {
    expect(glbImportClipNames('[remap]\nimporter="scene"\n')).toEqual({})
    expect(glbImportClipNames('"animations": {\n"A": {\n"save_to_file/fallback_path": "res://x.anim"')).toEqual({})
    expect(glbImportClipNames('x'.repeat(MAX_IMPORT_BYTES + 1))).toEqual({})
  })
})
