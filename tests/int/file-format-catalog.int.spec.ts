import { describe, expect, it } from 'vitest'

import { AUDIO_EXTS } from '@/analysis/audio'
import { CODE_FILE_EXTENSIONS } from '@/lib/codeFiles'
import {
  ASSET_TYPES,
  ENGINE_BINARY_TYPES,
  FILE_FORMATS,
  TEXT_EXT_TO_LANGUAGE,
  fileKindForExt,
  openPolicyForExt,
  textLanguageForExt,
} from '@/lib/fileFormats'

describe('File Format Catalog invariants', () => {
  it('stays completely disjoint from CODE_FILE_EXTENSIONS', () => {
    for (const ext of Object.keys(FILE_FORMATS)) {
      expect(CODE_FILE_EXTENSIONS.has(`.${ext}`), ext).toBe(false)
    }
  })

  it('blocks XML/XSL/XSLT/SVG/HTML from OS launch while keeping XML previewable in-app', () => {
    for (const ext of ['xml', 'xsd', 'xsl', 'xslt']) {
      expect(openPolicyForExt(ext), ext).toBe('blocked')
      expect(textLanguageForExt(ext), ext).toBe('xml')
    }
    for (const ext of ['svg', 'svgz', 'html', 'htm']) {
      expect(openPolicyForExt(ext), ext).toBe('blocked')
      expect(textLanguageForExt(ext), ext).toBeNull()
    }
  })

  it('marks DCC and engine project files as script-capable', () => {
    for (const ext of ['blend', 'ma', 'mb', 'max', 'uproject', 'uplugin', 'godot']) {
      expect(openPolicyForExt(ext), ext).toBe('script-capable')
    }
  })

  it('keeps every audio analyzer format safe to open', () => {
    for (const ext of AUDIO_EXTS) {
      expect(openPolicyForExt(ext), ext).toBe('safe')
    }
  })

  it('omits unreachable textLanguage entries for formats owned by specialized previewers', () => {
    for (const ext of ['yy', 'unity', 'prefab', 'mat']) {
      expect(textLanguageForExt(ext), ext).toBeNull()
      expect(Object.hasOwn(TEXT_EXT_TO_LANGUAGE, ext), ext).toBe(false)
    }
  })

  it('derives ASSET_TYPES, ENGINE_BINARY_TYPES, and fileKindForExt consistently', () => {
    expect(ENGINE_BINARY_TYPES).toEqual({ uasset: 'uasset', umap: 'umap', locres: 'localization' })
    expect(ASSET_TYPES.png).toBe('png')
    expect(ASSET_TYPES.uasset).toBeUndefined()
    expect(fileKindForExt('json')).toBe('data')
    expect(fileKindForExt('tscn')).toBe('scene')
    expect(openPolicyForExt('nonexistent')).toBe('blocked')
    expect(openPolicyForExt('doc')).toBe('blocked')
    expect(openPolicyForExt('docx')).toBe('blocked')
    expect(openPolicyForExt('zip')).toBe('blocked')
  })
})
