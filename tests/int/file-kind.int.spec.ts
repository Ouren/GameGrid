/**
 * The icon of a file in the Files list comes from what the index knows (asset type and name), and the kinds a game team
 * sees most each have their own icon. Modules under test: src/lib/fileKind.ts, TypeIcon.tsx.
 */
import fs from 'node:fs'
import path from 'node:path'

import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { classify } from '@/storage'
import { fileKind } from '@/lib/fileKind'
import type { FileKind } from '@/lib/fileKind'
import { TypeIcon } from '@/components/app/TypeIcon'

/** What the classifier stores for a name, then the kind that gives. */
const kindOf = (name: string) => fileKind(classify(name).assetType, name)

describe('the kind of a file', () => {
  const cases: [string, FileKind][] = [
    ['hero.png', 'image'], ['wall.dds', 'image'], ['icon.svg', 'image'],
    ['grunt.glb', 'model3d'], ['crate.fbx', 'model3d'], ['rock.obj', 'model3d'],
    ['hit.wav', 'audio'], ['theme.ogg', 'audio'],
    ['intro.mp4', 'video'], ['trailer.webm', 'video'],
    ['ui.ttf', 'font'], ['body.woff2', 'font'],
    ['main.tscn', 'scene'], ['arena.umap', 'scene'],
    ['stone.mtl', 'material'], ['metal.sbsar', 'material'],
    ['run.anim', 'animation'], ['walk.bvh', 'animation'],
    ['assets.zip', 'archive'], ['pak0.pk3', 'archive'],
    ['readme.md', 'document'], ['design.pdf', 'document'],
    ['settings.json', 'data'], ['config.toml', 'data'],
    ['player.yy', 'engine'], ['game.uproject', 'engine'], ['mat.tres', 'engine'], ['id1.wad', 'engine'],
    ['player.gd', 'code'], ['lit.hlsl', 'code'], ['mod.qc', 'code'],
    ['notes', 'other'], ['mystery.zzz', 'other'], ['e1m1.map', 'other'], ['bundle.js.map', 'other'],
  ]
  it.each(cases)('%s is %s', (name, kind) => {
    // A scene file wins over the generic engine kind when a name is both (.tscn, .umap).
    expect(kindOf(name)).toBe(kind)
  })

  it('takes code files from the code helper, one kind for all of them', () => {
    expect(new Set(['a.gd', 'b.gml', 'c.cpp', 'd.glsl', 'e.cs'].map(kindOf))).toEqual(new Set(['code']))
  })

  it('falls back to the stored asset type when the name has no extension', () => {
    expect(fileKind('png')).toBe('image')
    expect(fileKind('audio')).toBe('audio')
    expect(fileKind('other')).toBe('other')
  })
})

describe('the icons', () => {
  const kinds: FileKind[] = ['image', 'model3d', 'audio', 'video', 'font', 'scene', 'material', 'animation', 'archive', 'document', 'data', 'engine', 'code', 'other']
  const dir = path.join(process.cwd(), 'src/components/app/icons')

  it('each kind has its own icon file, and every file is credited', () => {
    for (const k of kinds) expect(fs.existsSync(path.join(dir, `${k}.svg`)), k).toBe(true)
    const credits = fs.readFileSync(path.join(dir, 'CREDITS.md'), 'utf8')
    for (const k of kinds) expect(credits, k).toMatch(new RegExp(String.raw`\b${k}\b`))
  })

  it('draws a decorative image tagged with its group', () => {
    const html = renderToStaticMarkup(React.createElement(TypeIcon, { type: 'png', name: 'ui.ttf' }))
    expect(html).toContain('data-group="font"')
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain('alt=""')
  })
})
