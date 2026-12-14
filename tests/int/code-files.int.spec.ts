/**
 * The one list of code files GameGrid tracks but never reads (src/lib/codeFiles.ts): the Unity extensions
 * that are code or code-adjacent source join it, and real assets stay out.
 */
import { describe, expect, it } from 'vitest'

import { CODE_FILE_EXTENSIONS, isCodeFile } from '@/lib/codeFiles'

describe('code file extensions', () => {
  it.each(['Assets/Shaders/Blur.compute', 'Assets/FX/Smoke.vfx', 'Assets/Scripts/Game.asmdef', 'Assets/Plugins/Editor.asmref', 'a/B.COMPUTE', 'c/D.AsmDef'])(
    'treats %s as code, in any case',
    (path) => {
      expect(isCodeFile(path)).toBe(true)
    },
  )

  it('keeps the earlier extensions and lists every Unity one', () => {
    for (const ext of ['.gd', '.cs', '.glsl', '.hlsl', '.shadergraph', '.compute', '.vfx', '.asmdef', '.asmref']) expect(CODE_FILE_EXTENSIONS.has(ext), ext).toBe(true)
  })

  it('does not take Unity or Godot assets for code', () => {
    // Godot shaders are visual assets read by our own reader; Unity metadata and assets are data.
    for (const name of ['Hero.prefab', 'Level.unity', 'Skin.mat', 'Hero.fbx', 'Smoke.vfx.meta', 'Blur.compute.meta', 'Game.asmdef.meta', 'sky.gdshader', 'sky.gdshaderinc', 'vfx', 'compute']) {
      expect(isCodeFile(name), name).toBe(false)
    }
  })
})
