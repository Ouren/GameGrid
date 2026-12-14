import { describe, expect, it } from 'vitest'

import { isOpenable } from '../../electron/openable'
import { unityAnalyzer } from '@/analysis/unity'
import { unityMetaAnalyzer } from '@/analysis/unityMeta'
import { unityProjectAnalyzer } from '@/analysis/unityProject'
import type { FileDoc } from '@/analysis/types'
import { unityFacts } from '@/components/app/unityFactsView'
import { parseUnityMeta } from '@/engine/unity/meta'
import { parseUnityManifest, parseUnityProjectVersion } from '@/engine/unity/project'
import { isUnityYamlText, parseUnityYaml } from '@/engine/unity/yaml'
import { deriveEngineSubtype, extractFileSpecs } from '@/model/fileSpecs'
import { OffLimitsRefError, type FileAccess } from '@/storage/fileAccess'

function fakeUnityFs(files: Record<string, string | Uint8Array>): FileAccess {
  const pathById = new Map<number, string>()
  const idByPath = new Map<string, number>()
  let nextId = 1
  for (const p of Object.keys(files)) {
    const id = nextId++
    pathById.set(id, p)
    idByPath.set(p, id)
  }

  const toBytes = (v: string | Uint8Array): Uint8Array => (typeof v === 'string' ? new TextEncoder().encode(v) : v)
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\/+/, '')

  const resolveRel = (fromRel: string, ref: string): string => {
    const baseParts = norm(fromRel).split('/').slice(0, -1)
    for (const seg of ref.replace(/\\/g, '/').split('/')) {
      if (!seg || seg === '.') continue
      if (seg === '..') {
        if (baseParts.length === 0) throw new OffLimitsRefError(ref, 'escapes project root')
        baseParts.pop()
      } else {
        baseParts.push(seg)
      }
    }
    return baseParts.join('/')
  }

  return {
    async readBytes(id: string | number, maxBytes?: number) {
      const p = typeof id === 'number' ? pathById.get(id) : String(id)
      const val = p !== undefined ? files[p] : undefined
      if (val === undefined) throw new Error(`missing ${id}`)
      const bytes = toBytes(val)
      return maxBytes !== undefined ? bytes.subarray(0, maxBytes) : bytes
    },
    async resolveSibling(id: string | number, ref: string) {
      const from = (typeof id === 'number' ? pathById.get(id) : String(id)) ?? ''
      const target = resolveRel(from, ref)
      const targetId = idByPath.get(target)
      if (targetId === undefined) return null
      return { id: targetId, relPath: target, name: target.split('/').pop() ?? target } as unknown as FileDoc
    },
  } as unknown as FileAccess
}

function fileDoc(files: Record<string, string | Uint8Array>, relPath: string, size?: number): FileDoc {
  const keys = Object.keys(files)
  const idx = keys.indexOf(relPath)
  if (idx < 0) throw new Error(`unknown test file ${relPath}`)
  const name = relPath.split('/').pop() ?? relPath
  const dot = name.lastIndexOf('.')
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : ''
  return { id: idx + 1, relPath, name, ext, size } as unknown as FileDoc
}

describe('Unity engine parsers', () => {
  it('parses Unity .meta GUIDs and TextureImporter settings', () => {
    const meta = [
      'fileFormatVersion: 2',
      'guid: a1b2c3d4e5f60718293a4b5c6d7e8f90',
      'TextureImporter:',
      '  textureType: 1',
      '  spriteMode: 2',
      '  isReadable: 1',
      '  crunchedCompression: 1',
      '  platformSettings:',
      '    - serializedVersion: 3',
      '      maxTextureSize: 1024',
    ].join('\n')

    const parsed = parseUnityMeta(meta)
    expect(parsed).not.toBeNull()
    expect(parsed?.guid).toBe('a1b2c3d4e5f60718293a4b5c6d7e8f90')
    expect(parsed?.importer).toBe('TextureImporter')
    expect(parsed?.textureType).toBe('Normal map')
    expect(parsed?.spriteMode).toBe('Multiple')
    expect(parsed?.maxTextureSize).toBe(1024)
    expect(parsed?.isReadable).toBe(true)
    expect(parsed?.crunchCompression).toBe(true)
  })

  it('parses ProjectVersion.txt and Packages/manifest.json for URP/HDRP/Built-in', () => {
    const ver = parseUnityProjectVersion('m_EditorVersion: 6000.0.23f1\nm_EditorVersionWithRevision: 6000.0.23f1 (abc123)\n')
    expect(ver).toEqual({ editorVersion: '6000.0.23f1', editorRevision: '6000.0.23f1 (abc123)' })

    const urp = parseUnityManifest(JSON.stringify({ dependencies: { 'com.unity.render-pipelines.universal': '17.0.3', 'com.unity.inputsystem': '1.11.0' } }))
    expect(urp?.renderPipeline).toBe('URP')
    expect(urp?.packageCount).toBe(2)

    const hdrp = parseUnityManifest(JSON.stringify({ dependencies: { 'com.unity.render-pipelines.high-definition': '17.0.3' } }))
    expect(hdrp?.renderPipeline).toBe('HDRP')
  })

  it('parses Force-Text YAML scene counts, external GUIDs, and skips built-in zero GUIDs', () => {
    const yaml = [
      '%YAML 1.1',
      '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &1000',
      'GameObject:',
      '  m_Name: Player',
      '--- !u!1001 &2000',
      'PrefabInstance:',
      '  m_SourcePrefab: {fileID: 100100000, guid: 11111111111111111111111111111111, type: 3}',
      '--- !u!23 &3000',
      'MeshRenderer:',
      '  m_Materials:',
      '  - {fileID: 2100000, guid: 22222222222222222222222222222222, type: 2}',
      '  - {fileID: 10303, guid: 0000000000000000f000000000000000, type: 0}',
      '--- !u!114 &4000',
      'MonoBehaviour:',
      '  m_Script: {fileID: 11500000, guid: 33333333333333333333333333333333, type: 3}',
      '--- !u!108 &5000',
      'Light:',
    ].join('\n')

    expect(isUnityYamlText(new TextEncoder().encode(yaml))).toBe(true)
    const info = parseUnityYaml(yaml, 'unity')
    expect(info.assetKind).toBe('scene')
    expect(info.gameObjects).toBe(1)
    expect(info.prefabInstances).toBe(1)
    expect(info.meshRenderers).toBe(1)
    expect(info.lights).toBe(1)
    expect(info.monoBehaviours).toBe(1)
    expect(info.references).toEqual([
      { guid: '11111111111111111111111111111111', kind: 'prefab' },
      { guid: '22222222222222222222222222222222', kind: 'material' },
      { guid: '33333333333333333333333333333333', kind: 'script' },
    ])
  })
})

describe('Unity analyzers, fileSpecs, and open allowlist', () => {
  it('analyzes ProjectVersion + manifest, .meta key emission, and Unity scenes', async () => {
    const files: Record<string, string | Uint8Array> = {
      'ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 2022.3.40f1\n',
      'Packages/manifest.json': JSON.stringify({ dependencies: { 'com.unity.render-pipelines.universal': '14.0.11' } }),
      'Assets/Tex/Hero.png': new Uint8Array([1, 2, 3]),
      'Assets/Tex/Hero.png.meta': 'fileFormatVersion: 2\nguid: abcdefabcdefabcdefabcdefabcdef12\nTextureImporter:\n  maxTextureSize: 2048\n',
      'Assets/Materials/Hero.mat': [
        '%YAML 1.1',
        '%TAG !u! tag:unity3d.com,2011:',
        '--- !u!21 &2100000',
        'Material:',
        '  m_Name: HeroMat',
        '  m_Shader: {fileID: 4800000, guid: 99999999999999999999999999999999, type: 3}',
        '  m_SavedProperties:',
        '    m_TexEnvs:',
        '    - _MainTex:',
        '        m_Texture: {fileID: 2800000, guid: abcdefabcdefabcdefabcdefabcdef12, type: 3}',
      ].join('\n'),
    }
    const access = fakeUnityFs(files)

    const projRes = await unityProjectAnalyzer.analyze({
      file: fileDoc(files, 'ProjectSettings/ProjectVersion.txt'),
      access,
    })
    expect('notApplicable' in projRes).toBe(false)
    if (!('notApplicable' in projRes)) {
      expect(projRes.metadata.renderPipeline).toBe('URP')
      expect(projRes.tags).toContain('unity-urp')
    }

    const metaRes = await unityMetaAnalyzer.analyze({
      file: fileDoc(files, 'Assets/Tex/Hero.png.meta'),
      access,
    })
    expect('notApplicable' in metaRes).toBe(false)
    if (!('notApplicable' in metaRes)) {
      expect(metaRes.keys).toEqual([{ key: 'abcdefabcdefabcdefabcdefabcdef12', ownerPath: 'Assets/Tex/Hero.png' }])
      expect(metaRes.references).toEqual([{ kind: 'meta-of', targetPath: 'Assets/Tex/Hero.png' }])
    }

    const matRes = await unityAnalyzer.analyze({
      file: fileDoc(files, 'Assets/Materials/Hero.mat'),
      access,
    })
    expect('notApplicable' in matRes).toBe(false)
    if (!('notApplicable' in matRes)) {
      expect(matRes.metadata.assetKind).toBe('material')
      expect(matRes.metadata.textureSlotCount).toBe(1)
      expect(matRes.references).toContainEqual({ kind: 'texture', targetKey: 'abcdefabcdefabcdefabcdefabcdef12' })
    }
  })

  it('ignores binary MATLAB .mat files outside a Unity project', async () => {
    const matlabBytes = new Uint8Array([0x4d, 0x41, 0x54, 0x4c, 0x41, 0x42, 0x20, 0x35, 0x2e, 0x30])
    const files = { 'data/weights.mat': matlabBytes }
    const access = fakeUnityFs(files)
    const res = await unityAnalyzer.analyze({
      file: fileDoc(files, 'data/weights.mat', matlabBytes.byteLength),
      access,
    })
    expect('notApplicable' in res && res.notApplicable).toBe(true)
  })

  it('reports binary Unity assets cleanly with Force Text hint in UnityFacts', async () => {
    const binaryBytes = new Uint8Array([0x00, 0x00, 0x00, 0x14, 0x55, 0x6e, 0x69, 0x74, 0x79, 0x46, 0x53])
    const files = {
      'ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 6000.0.1f1\n',
      'Assets/Scenes/Main.unity': binaryBytes,
    }
    const access = fakeUnityFs(files)
    const res = await unityAnalyzer.analyze({
      file: fileDoc(files, 'Assets/Scenes/Main.unity', binaryBytes.byteLength),
      access,
    })
    expect('notApplicable' in res).toBe(false)
    if (!('notApplicable' in res)) {
      expect(res.metadata.serialized).toBe('binary')
      const facts = unityFacts('unity', res.metadata)
      expect(facts?.title).toBe('Unity scene')
      expect(facts?.warnings[0]).toContain('Force Text')
    }
  })

  it('wires fileSpecs, subtype labels, and Electron open allowlist for Unity extensions', () => {
    const meta = new Map<string, Record<string, unknown>>([
      ['unity', { assetKind: 'scene', gameObjects: 42, meshRenderers: 9 }],
    ])
    const subtype = deriveEngineSubtype(meta)
    expect(subtype.subtypeLabel).toBe('Unity scene')

    const specs = extractFileSpecs({ ext: 'unity', assetType: 'scene', size: 1200 }, [
      { analyzer: 'unity', data: { assetKind: 'scene', gameObjects: 42, meshRenderers: 9 } },
    ])
    expect(specs.entityCount).toBe(42)

    for (const ext of ['unity', 'prefab', 'mat', 'asset', 'anim', 'controller', 'psb', 'ase', 'ttf']) {
      expect(isOpenable(`sample.${ext}`)).toBe(true)
    }

    expect(
      unityProjectAnalyzer.accepts({ id: 1, relPath: 'ProjectSettings/ProjectVersion.txt', name: 'ProjectVersion.txt', ext: 'txt' } as unknown as FileDoc),
    ).toBe(true)
    expect(
      unityProjectAnalyzer.accepts({ id: 2, relPath: 'Sub/ProjectSettings/ProjectVersion.txt', name: 'ProjectVersion.txt', ext: 'txt' } as unknown as FileDoc),
    ).toBe(true)
    expect(
      unityProjectAnalyzer.accepts({ id: 3, relPath: 'MyProjectSettings/ProjectVersion.txt', name: 'ProjectVersion.txt', ext: 'txt' } as unknown as FileDoc),
    ).toBe(false)
  })
})
