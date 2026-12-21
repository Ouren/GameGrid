import { describe, expect, it } from 'vitest'

import { parseAlembicHeader } from '@/analysis/alembic'
import { parseGettextPo, parseUnrealLocres } from '@/analysis/localization'
import { estimateUnrealTextureVram, parseAssetRegistryData } from '@/engine/unreal/assetRegistry'
import { formatFactsBlock } from '@/model/facts'
import { extractFileSpecs } from '@/model/fileSpecs'

function fstring(s: string): Buffer {
  const b = Buffer.from(s + '\0', 'ascii')
  const out = Buffer.alloc(4 + b.byteLength)
  out.writeInt32LE(b.byteLength, 0)
  b.copy(out, 4)
  return out
}

describe('Alembic (.abc) parser & facts', () => {
  it('parses Ogawa header, root children, schema types, and app metadata', () => {
    const metaStr = Buffer.from(
      '\0AbcGeom_PolyMesh_v1\0AbcGeom_Camera_v1\0_ai_Application=Blender 4.2\0_ai_AlembicVersion=1.8.6\0',
      'ascii',
    )
    const header = Buffer.alloc(16 + 8)
    header.write('Ogawa', 0, 'ascii')
    header[5] = 0xff // frozen
    header.writeUInt16LE(1, 6) // version
    header.writeUInt32LE(16, 8) // root offset low
    header.writeUInt32LE(0, 12) // root offset high
    header.writeUInt32LE(3, 16) // 3 root children
    header.writeUInt32LE(0, 20)

    const bytes = new Uint8Array(Buffer.concat([header, metaStr]))
    const meta = parseAlembicHeader(bytes)
    expect(meta.supported).toBe(true)
    expect(meta.container).toBe('ogawa')
    expect(meta.frozen).toBe(true)
    expect(meta.rootChildren).toBe(3)
    expect(meta.schemaTypes).toEqual(expect.arrayContaining(['PolyMesh', 'Camera']))
    expect(meta.application).toBe('Blender 4.2')

    const block = formatFactsBlock('alembic', meta)
    expect(block?.title).toBe('Alembic cache')
    expect(block?.rows.some((r) => r.label === 'Container' && r.value === 'Ogawa')).toBe(true)
  })

  it('parses HDF5 magic and rejects unknown headers safely', () => {
    const hdf5 = Buffer.concat([
      Buffer.from([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a, 2]),
      Buffer.from('\0SubD\0', 'ascii'),
    ])
    const ok = parseAlembicHeader(new Uint8Array(hdf5))
    expect(ok.supported).toBe(true)
    expect(ok.container).toBe('hdf5')
    expect(ok.schemaTypes).toContain('SubD')

    const bad = parseAlembicHeader(new Uint8Array(Buffer.from('NOT_ALEMBIC_FILE')))
    expect(bad.supported).toBe(false)
    expect(bad.container).toBe('unknown')
  })
})

describe('Unreal 5 deep AssetRegistry specs & VRAM', () => {
  it('estimates texture VRAM accurately across BC/DXT and uncompressed formats', () => {
    expect(estimateUnrealTextureVram(1024, 1024, 'PF_DXT1', 1)).toBe(524_288)
    expect(estimateUnrealTextureVram(1024, 1024, 'PF_BC7', 1)).toBe(1_048_576)
    expect(estimateUnrealTextureVram(1024, 1024, 'PF_FloatRGBA', 1)).toBe(8_388_608)
    const withMips = estimateUnrealTextureVram(1024, 1024, 'PF_DXT5', 11)!
    expect(withMips).toBeGreaterThan(1_048_576)
  })

  it('parses deep StaticMesh and Texture2D tags and surfaces them in FactsBlock and FileSpecs', () => {
    const tags: [string, string][] = [
      ['Triangles', '42000'],
      ['NumLODs', '4'],
      ['NumMaterials', '3'],
      ['NumUVChannels', '2'],
      ['LightMapResolution', '256'],
      ['CollisionPrims', '2'],
      ['NaniteEnabled', 'True'],
      ['NaniteTriangles', '250000'],
      ['HasVertexColors', 'True'],
      ['Dimensions', '2048x2048'],
      ['Format', 'PF_BC7'],
      ['CompressionSettings', 'TC_Default'],
      ['NumMips', '12'],
      ['NeverStream', 'True'],
    ]
    const parts: Buffer[] = [Buffer.alloc(4)]
    parts[0]!.writeInt32LE(1, 0)
    parts.push(fstring('/Game/Test/T_Hero'), fstring('Texture2D'))
    const cnt = Buffer.alloc(4)
    cnt.writeInt32LE(tags.length, 0)
    parts.push(cnt)
    for (const [k, v] of tags) parts.push(fstring(k), fstring(v))

    const ar = parseAssetRegistryData(new Uint8Array(Buffer.concat(parts)))
    expect(ar).not.toBeNull()
    expect(ar!.specs).toMatchObject({
      triangles: 42000,
      lods: 4,
      materials: 3,
      uvChannels: 2,
      lightMapResolution: 256,
      collisionPrimitives: 2,
      naniteEnabled: true,
      naniteTriangles: 250000,
      hasVertexColors: true,
      numMips: 12,
      neverStream: true,
    })
    expect(ar!.specs.estimatedVramBytes).toBeGreaterThan(4 * 1024 * 1024)

    const block = formatFactsBlock('unreal', {
      supported: true,
      assetClass: 'StaticMesh',
      packageName: '/Game/Test/SM_Hero',
      fileVersionUE5: 1013,
      names: 10,
      imports: 2,
      exports: 1,
      specs: ar!.specs,
    })
    expect(block?.rows.some((r) => r.label === 'UV channels' && r.value === '2')).toBe(true)
    expect(block?.rows.some((r) => r.label === 'Lightmap resolution' && r.value === '256')).toBe(true)

    const fs = extractFileSpecs({ ext: 'uasset', size: 100 }, [
      { analyzer: 'unreal', data: { supported: true, assetClass: 'Texture2D', specs: ar!.specs } },
    ])
    expect(fs.estimatedVramBytes).toBe(ar!.specs.estimatedVramBytes)
  })
})

describe('Localization (.po / .pot / .locres)', () => {
  it('detects missing keys, fuzzy entries, placeholder mismatches, and length overflows in .po files', () => {
    const po = [
      'msgid ""',
      'msgstr ""',
      '"Language: de\\n"',
      '',
      'msgid "Hello {name}"',
      'msgstr "Hallo {name}"',
      '',
      '#, fuzzy',
      'msgid "Press %s to start"',
      'msgstr "Drücke %d"',
      '',
      'msgid "Exit"',
      'msgstr ""',
      '',
      'msgid "Go"',
      'msgstr "Dies ist eine extrem lange Uebersetzung die weit ueber das Ziel hinausschiesst und abgeschnitten wird"',
    ].join('\n')

    const meta = parseGettextPo(po, 'po')
    expect(meta.supported).toBe(true)
    expect(meta.language).toBe('de')
    expect(meta.totalKeys).toBe(4)
    expect(meta.translatedKeys).toBe(3)
    expect(meta.missingKeys).toBe(1)
    expect(meta.fuzzyKeys).toBe(1)
    expect(meta.placeholderMismatches).toBe(1)
    expect(meta.lengthOverflows).toBe(1)

    const block = formatFactsBlock('localization', meta)
    expect(block?.title).toBe('Localization')
    expect(block?.rows.some((r) => r.label === 'Language' && r.value === 'de')).toBe(true)
  })

  it('parses valid binary Unreal .locres v2 and rejects invalid magic', () => {
    const magic = Buffer.from([
      0x0e, 0x14, 0x74, 0x75, 0x67, 0x4a, 0x03, 0xfc, 0x4a, 0x15, 0x90, 0x9d, 0xc3, 0x37, 0x7f, 0x1b,
    ])
    const version = Buffer.from([2])
    const nsBody = Buffer.concat([
      Buffer.alloc(4), // totalEntries placeholder
      Buffer.alloc(4), // nsCount placeholder
    ])
    nsBody.writeUInt32LE(2, 0)
    nsBody.writeUInt32LE(1, 4)
    const nsHash = Buffer.alloc(4)
    const nsName = fstring('UI')
    const keyCount = Buffer.alloc(4)
    keyCount.writeUInt32LE(2, 0)
    const k1 = Buffer.concat([Buffer.alloc(4), fstring('Play'), Buffer.alloc(8)])
    const k2 = Buffer.concat([Buffer.alloc(4), fstring('Quit'), Buffer.alloc(8)])
    const beforeStrings = Buffer.concat([magic, version, Buffer.alloc(8), nsBody, nsHash, nsName, keyCount, k1, k2])
    const strOffset = beforeStrings.byteLength
    beforeStrings.writeUInt32LE(strOffset, 17)
    beforeStrings.writeUInt32LE(0, 21)

    const strCount = Buffer.alloc(4)
    strCount.writeInt32LE(2, 0)
    const s1 = Buffer.concat([fstring('Play Game'), Buffer.alloc(4)])
    const s2 = Buffer.concat([fstring(''), Buffer.alloc(4)])
    const buf = new Uint8Array(Buffer.concat([beforeStrings, strCount, s1, s2]))

    const meta = parseUnrealLocres(buf)
    expect(meta.supported).toBe(true)
    expect(meta.version).toBe(2)
    expect(meta.namespaceCount).toBe(1)
    expect(meta.totalKeys).toBe(2)
    expect(meta.translatedKeys).toBe(1)
    expect(meta.missingKeys).toBe(1)
    expect(meta.sampleKeys).toEqual(['UI:Play', 'UI:Quit'])

    expect(parseUnrealLocres(new Uint8Array(32)).supported).toBe(false)
  })
})
