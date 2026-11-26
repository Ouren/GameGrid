import { describe, expect, it } from 'vitest'

import { CODE_FILE_EXTENSIONS } from '@/lib/codeFiles'
import { classify } from '@/storage/classify'

describe('classify', () => {
  it.each([
    ['chars/hero.glb', 'asset', 'gltf'],
    ['chars/HERO.GLB', 'asset', 'gltf'],
    ['a/b/tex.PNG', 'asset', 'png'],
    ['scene.tscn', 'asset', 'tscn'],
    ['spr/idle.yy', 'asset', 'yy'],
    ['Content/Hero.uasset', 'engine-binary', 'uasset'],
    ['Maps/Level.UMAP', 'engine-binary', 'umap'],
    ['notes.xyz', 'asset', 'other'],
    ['README', 'asset', 'other'],
    ['.gamegridignore', 'asset', 'other'],
    ['archive.tar.gz', 'asset', 'other'],
    ['a.b.png', 'asset', 'png'],
    ['maps/start.map', 'asset', 'map'],
    ['wads/BASE.WAD', 'asset', 'wad'],
    // A source map of a script keeps the class every .map has: the name alone never makes it code.
    ['web/app.js.map', 'asset', 'map'],
  ])('%s -> %s / %s', (rel, cls, type) => {
    expect(classify(rel)).toEqual({ class: cls, assetType: type })
  })

  it('treats every extension in codeFiles.ts as code, in any case, and never as an asset', () => {
    for (const ext of CODE_FILE_EXTENSIONS) {
      expect(classify(`dir/file${ext}`).class).toBe('code')
      expect(classify(`dir/FILE${ext.toUpperCase()}`).class).toBe('code')
    }
  })

  it('knows the shader extensions added in step 3', () => {
    for (const ext of ['.comp', '.fx', '.shadergraph', '.shadersubgraph']) expect(CODE_FILE_EXTENSIONS.has(ext)).toBe(true)
  })

  it('does not look at folder names', () => {
    expect(classify('scripts/hero.png').class).toBe('asset')
  })

  it('is safe with odd keys', () => {
    expect(classify('constructor').assetType).toBe('other')
    expect(classify('x.__proto__').assetType).toBe('other')
  })
})
