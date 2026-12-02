/**
 * Create asset: the name and type the form fills in from the selected files (src/naming/assetFromFiles.ts). Index
 * data and the naming schema only; no file is opened. A project with no schema keeps the file's own name.
 */
import { describe, expect, it } from 'vitest'

import { baseName, sameNamedAsset, suggestAsset } from '@/naming/assetFromFiles'
import { emptySchema, parseNamingSchema } from '@/naming/schema'

const schemaOf = (...patterns: { pattern: string; extensions?: string[]; folders?: string[] }[]) => {
  const parsed = parseNamingSchema({
    schema: 1,
    rules: patterns.map((p, i) => ({ id: `r${i}`, description: p.pattern, scope: { folders: p.folders ?? ['**'], classes: [], extensions: p.extensions ?? [] }, pattern: p.pattern, chars: 'ascii-safe', maxLength: 64, severity: 'warning' })),
  })
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues))
  return parsed.schema
}
const file = (relPath: string, cls = 'asset') => ({ name: relPath.slice(relPath.lastIndexOf('/') + 1), relPath, class: cls })

describe('the name', () => {
  it('is the file’s base name as it is when no schema applies (not tidied)', () => {
    expect(suggestAsset([file('Art/rock cliff_v02.final.png')], emptySchema())).toMatchObject({ name: 'rock cliff_v02.final', bySchema: false })
    expect(baseName('.hidden')).toBe('.hidden')
    expect(baseName('archive.tar.gz')).toBe('archive.tar')
  })

  it('is what the schema marks as the asset, without its other parts', () => {
    const schema = schemaOf({ pattern: 'T_{asset:pascal}_{map:D|N|R}.{ext:png|tga}' })
    expect(suggestAsset([file('Art/T_RockCliff_D.png')], schema)).toMatchObject({ name: 'RockCliff', bySchema: true })
  })

  it('leaves out a version marker the schema names, when it marks no asset', () => {
    const schema = schemaOf({ pattern: 'Env_{area:pascal}_v{version:##}.{ext:fbx}' })
    expect(suggestAsset([file('Art/Env_Harbour_v02.fbx')], schema)).toMatchObject({ name: 'Env_Harbour', bySchema: true })
  })

  it('falls back to the file’s name when the file does not match the schema', () => {
    const schema = schemaOf({ pattern: 'T_{asset:pascal}_{map:D|N}.{ext:png}' })
    expect(suggestAsset([file('Art/holiday photo.png')], schema)).toMatchObject({ name: 'holiday photo', bySchema: false })
  })
})

describe('several files', () => {
  it('share the asset name the schema finds in all of them', () => {
    const schema = schemaOf({ pattern: 'T_{asset:pascal}_{map:D|N|R}.{ext:png}' })
    expect(suggestAsset([file('A/T_RockCliff_D.png'), file('A/T_RockCliff_N.png')], schema)).toMatchObject({ name: 'RockCliff', bySchema: true })
  })

  it('else share their common start, without the separator it ends on', () => {
    expect(suggestAsset([file('A/hero_idle.glb'), file('A/hero_run.glb')], emptySchema())).toMatchObject({ name: 'hero', bySchema: false })
  })

  it('else are named after the first file', () => {
    expect(suggestAsset([file('A/barrel.glb'), file('A/crate.glb')], emptySchema())).toMatchObject({ name: 'barrel' })
    expect(suggestAsset([file('A/ab_one.glb'), file('A/ab_two.glb')], emptySchema()).name).toBe('ab_one') // a start of two letters is too little to name an asset
  })

  it('are empty when none is selected', () => {
    expect(suggestAsset([], emptySchema())).toEqual({ name: '', type: 'other', bySchema: false })
  })
})

describe('the type', () => {
  it('is other when nothing says otherwise', () => {
    expect(suggestAsset([file('Art/thing.glb')], emptySchema()).type).toBe('other')
  })

  it('is audio for an audio file', () => {
    expect(suggestAsset([file('Sfx/step.wav')], emptySchema()).type).toBe('audio')
  })

  it('is the schema’s type token when it names one of the eight types', () => {
    const schema = schemaOf({ pattern: '{asset:pascal}_{type:prop|vfx|banana}.{ext:fbx}' })
    expect(suggestAsset([file('Art/Barrel_prop.fbx')], schema).type).toBe('prop')
    expect(suggestAsset([file('Art/Barrel_banana.fbx')], schema).type).toBe('other')
  })

  it('is the folder’s name only when it equals one of the types exactly', () => {
    expect(suggestAsset([file('Art/vfx/spark.png')], emptySchema()).type).toBe('vfx')
    expect(suggestAsset([file('Art/VFX/spark.png')], emptySchema()).type).toBe('vfx')
    expect(suggestAsset([file('Art/vfx-old/spark.png')], emptySchema()).type).toBe('other')
    expect(suggestAsset([file('Art/props/crate.png')], emptySchema()).type).toBe('other')
  })

  it('is one type for several files only when they agree', () => {
    expect(suggestAsset([file('S/a.wav'), file('S/b.wav')], emptySchema()).type).toBe('audio')
    expect(suggestAsset([file('S/a.wav'), file('S/b.glb')], emptySchema()).type).toBe('other')
  })
})

describe('an asset of that name', () => {
  const assets = [{ id: 1, name: 'RockCliff' }, { id: 2, name: 'Barrel' }]
  it('is found whatever the case or spacing, and not when the name is empty', () => {
    expect(sameNamedAsset(assets, ' rockcliff ')?.id).toBe(1)
    expect(sameNamedAsset(assets, 'Crate')).toBeUndefined()
    expect(sameNamedAsset(assets, '  ')).toBeUndefined()
  })
})
