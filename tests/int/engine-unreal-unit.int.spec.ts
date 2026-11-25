import { describe, expect, it } from 'vitest'

import { unrealAnalyzer } from '@/analysis/unreal'
import { EngineParseError } from '@/engine/errors'
import { LIMITS } from '@/engine/limits'
import { exportStride, readUassetSummary, UASSET_MAGIC, unrealClassTag } from '@/engine/unreal'

// Fixtures are built byte by byte here from the layout described in src/engine/unreal/summary.ts.
// No real engine files (decision A9 is still open), so these prove self-consistency and safety,
// not agreement with a real Unreal Engine.

class W {
  private parts: number[] = []
  get length() {
    return this.parts.length
  }
  i32(v: number) {
    const b = new DataView(new ArrayBuffer(4))
    b.setInt32(0, v, true)
    this.parts.push(...new Uint8Array(b.buffer))
    return this
  }
  u32(v: number) {
    return this.i32(v | 0)
  }
  u16(v: number) {
    this.parts.push(v & 0xff, (v >> 8) & 0xff)
    return this
  }
  i64(v: number) {
    return this.i32(v).i32(0)
  }
  zeros(n: number) {
    for (let i = 0; i < n; i++) this.parts.push(0)
    return this
  }
  fstring(s: string, utf16 = false) {
    if (s === '') return this.i32(0)
    if (utf16) {
      this.i32(-(s.length + 1))
      for (const ch of s) this.u16(ch.charCodeAt(0))
      return this.u16(0)
    }
    this.i32(s.length + 1)
    for (const ch of s) this.parts.push(ch.charCodeAt(0))
    this.parts.push(0)
    return this
  }
  bytes() {
    return Uint8Array.from(this.parts)
  }
}

interface ExportSpec {
  /** Negative: import (-1 = first import). Positive: export (1 = first export). */
  classIndex: number
  outer?: number
  isAsset?: boolean
  name?: string
}
interface Opts {
  legacy?: number
  ue4?: number
  ue5?: number
  filterEditorOnly?: boolean
  /** Class names of the class imports, in order. The first one is also the default export's class. */
  importClasses?: string[]
  /** Convenience for one class import. */
  assetClass?: string
  exports?: ExportSpec[]
  textures?: string[]
  utf16Name?: boolean
  longName?: boolean
  /** Declare more exports than the table holds. */
  extraExportCount?: number
  /** Move the depends-table offset away from the end of the export table (a layout the reader must not trust). */
  dependsDelta?: number
}

function build(o: Opts): Uint8Array {
  const legacy = o.legacy ?? -8
  const ue4 = o.ue4 ?? 522
  const ue5 = o.ue5 ?? 1009
  const filter = o.filterEditorOnly ?? true
  const flags = filter ? 0x80000000 : 0

  const names: string[] = []
  const name = (s: string) => {
    const at = names.indexOf(s)
    if (at >= 0) return at
    names.push(s)
    return names.length - 1
  }
  name('/Script/CoreUObject')
  const classN = name('Class')
  const packageN = name('Package')
  const texN = name('Texture2D')
  const classes = o.importClasses ?? [o.assetClass ?? 'Material']
  const imports: { cls: number; outer: number; obj: number }[] = classes.map((c) => ({ cls: classN, outer: 0, obj: name(c) }))
  for (const t of o.textures ?? []) {
    const pkg = name(t)
    const obj = name(`Tex_${t}`)
    imports.push({ cls: packageN, outer: 0, obj: pkg })
    imports.push({ cls: texN, outer: -imports.length, obj })
  }
  const exportSpecs: ExportSpec[] = o.exports ?? [{ classIndex: -1, outer: 0, isAsset: true }]
  const exportNames = exportSpecs.map((e) => name(e.name ?? 'Asset'))
  const pkgName = o.longName ? '/Game/' + 'x'.repeat(5000) : '/Game/Test/Asset'

  const nameTable = (() => {
    const w = new W()
    for (const n of names) w.fstring(n).u16(0).u16(0)
    return w.bytes()
  })()
  const importTable = (() => {
    const w = new W()
    for (const im of imports) {
      w.i32(0).i32(0) // class package
      w.i32(im.cls).i32(0) // class name
      w.i32(im.outer) // outer
      w.i32(im.obj).i32(0) // object name
      if (!filter && ue4 >= 520) w.zeros(8) // PackageName FName
      if (ue5 >= 1003) w.i32(0) // bImportOptional
    }
    return w.bytes()
  })()
  const exportTable = (() => {
    const w = new W()
    exportSpecs.forEach((e, i) => {
      w.i32(e.classIndex).i32(0).i32(0).i32(e.outer ?? 0) // class, super, template, outer
      w.i32(exportNames[i]!).i32(0) // object name
      w.u32(0) // object flags
      w.i64(0).i64(0) // serial size, offset
      w.i32(0).i32(0).i32(0) // forced export, not for client, not for server
      if (ue5 < 1005) w.zeros(16) // package guid
      if (ue5 >= 1006) w.i32(0) // is inherited instance
      w.u32(0) // package flags
      w.i32(0) // not always loaded for editor game
      w.i32(e.isAsset ? 1 : 0) // is asset
      if (ue5 >= 1003) w.i32(0) // generate public hash
      if (ue5 >= 1010) w.zeros(16) // script serialization start/end offsets
      w.zeros(20) // preload dependencies
    })
    return w.bytes()
  })()

  const header = (nameOffset: number, importOffset: number, exportOffset: number, dependsOffset: number, total: number) => {
    const w = new W()
    w.u32(UASSET_MAGIC).i32(legacy).i32(0).i32(ue4).i32(ue5).i32(0)
    w.i32(1).zeros(16).i32(3) // one custom version
    w.i32(total)
    w.fstring(pkgName, o.utf16Name)
    w.u32(flags)
    w.i32(names.length).i32(nameOffset)
    if (ue5 >= 1008) w.i32(0).i32(0)
    if (!filter && ue4 >= 516) w.fstring('loc')
    w.i32(0).i32(0) // gatherable text
    w.i32(exportSpecs.length + (o.extraExportCount ?? 0)).i32(exportOffset)
    w.i32(imports.length).i32(importOffset)
    w.i32(dependsOffset)
    return w.bytes()
  }
  const headLen = header(0, 0, 0, 0, 0).length
  const nameOffset = headLen
  const importOffset = nameOffset + nameTable.length
  const exportOffset = importOffset + importTable.length
  const total = exportOffset + exportTable.length
  const dependsOffset = total + (o.dependsDelta ?? 0)
  const out = new Uint8Array(total)
  out.set(header(nameOffset, importOffset, exportOffset, dependsOffset, total), 0)
  out.set(nameTable, nameOffset)
  out.set(importTable, importOffset)
  out.set(exportTable, exportOffset)
  return out
}

/** xorshift32, seeded. */
function rng(seed: number) {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s >>>= 0
    s ^= s >>> 17
    s ^= s << 5
    s >>>= 0
    return s / 0x100000000
  }
}

function settles(bytes: Uint8Array) {
  const t = Date.now()
  try {
    readUassetSummary(bytes)
  } catch (e) {
    expect(e).toBeInstanceOf(EngineParseError)
  }
  expect(Date.now() - t).toBeLessThan(2000)
}

const cls = (bytes: Uint8Array) => {
  const s = readUassetSummary(bytes)
  expect(s.supported).toBe(true)
  return s.supported ? s.assetClass : undefined
}

describe('readUassetSummary', () => {
  it.each([
    ['StaticMesh', 'ue-static-mesh'],
    ['SkeletalMesh', 'ue-skeletal-mesh'],
    ['Texture2D', 'ue-texture'],
    ['Material', 'ue-material'],
    ['MaterialInstanceConstant', 'ue-material-instance'],
    ['Blueprint', 'ue-blueprint'],
    ['WidgetBlueprint', 'ue-blueprint'],
    ['AnimBlueprint', 'ue-blueprint'],
    ['BlueprintFunctionLibrary', 'ue-other'],
    ['NiagaraSystem', 'ue-niagara'],
    ['AnimSequence', 'ue-animation'],
    ['SoundWave', 'ue-sound'],
    ['DataTable', 'ue-other'],
  ])('reads the asset class %s from the export table', (c, tag) => {
    const s = readUassetSummary(build({ assetClass: c }))
    expect(s.supported).toBe(true)
    if (!s.supported) return
    expect(s.assetClass).toBe(c)
    expect(s.packageName).toBe('/Game/Test/Asset')
    expect(s.exports).toBe(1)
    expect(s.fileVersionUE5).toBe(1009)
    expect(unrealClassTag(s.assetClass)).toBe(tag)
  })

  it('takes the class from the export, not from the most common import (reviewer proof case)', () => {
    // Two Material imports, one StaticMesh import, and a StaticMesh export.
    const bytes = build({ importClasses: ['Material', 'Material', 'StaticMesh'], exports: [{ classIndex: -3, outer: 0, isAsset: true }] })
    expect(cls(bytes)).toBe('StaticMesh')
    expect(unrealClassTag(cls(bytes) ?? null)).toBe('ue-static-mesh')
  })

  it('prefers the export flagged bIsAsset over the first export with outer 0', () => {
    const bytes = build({
      importClasses: ['Material', 'StaticMesh'],
      exports: [
        { classIndex: -1, outer: 0, isAsset: false },
        { classIndex: -2, outer: 0, isAsset: true },
      ],
    })
    expect(cls(bytes)).toBe('StaticMesh')
  })

  it('falls back to the first export with outer 0 when none is flagged, and ignores nested exports', () => {
    const bytes = build({
      importClasses: ['Material', 'StaticMesh'],
      exports: [
        { classIndex: -1, outer: 1 },
        { classIndex: -2, outer: 0 },
      ],
    })
    expect(cls(bytes)).toBe('StaticMesh')
  })

  it('resolves a positive ClassIndex through the export table', () => {
    const bytes = build({
      importClasses: ['BlueprintGeneratedClass'],
      exports: [
        { classIndex: 2, outer: 0, isAsset: true, name: 'BP_Hero' },
        { classIndex: -1, outer: 0, name: 'BP_Hero_C' },
      ],
    })
    expect(cls(bytes)).toBe('BP_Hero_C')
  })

  it('returns assetClass null instead of guessing', () => {
    // class index out of range
    expect(cls(build({ importClasses: ['Material'], exports: [{ classIndex: -9, outer: 0, isAsset: true }] }))).toBeNull()
    expect(cls(build({ importClasses: ['Material'], exports: [{ classIndex: 7, outer: 0, isAsset: true }] }))).toBeNull()
    expect(cls(build({ importClasses: ['Material'], exports: [{ classIndex: 0, outer: 0, isAsset: true }] }))).toBeNull()
    // export table runs past the end of the header
    expect(cls(build({ assetClass: 'Material', extraExportCount: 5 }))).toBeNull()
    // no export at all that is the asset
    expect(cls(build({ importClasses: ['Material'], exports: [{ classIndex: -1, outer: 3 }] }))).toBeNull()
  })

  it('export record sizes match what the owner\'s real files showed (counts only), plus the 1010 step', () => {
    // From the real project: distance export table -> depends table / export count.
    expect(exportStride(1004)).toBe(108)
    expect(exportStride(1007)).toBe(96)
    expect(exportStride(1009)).toBe(96)
    // 1013 measured 112 (96 + 16); the reader applies the +16 from 1010 (start version not verified).
    expect(exportStride(1010)).toBe(112)
    expect(exportStride(1012)).toBe(112)
  })

  it('reads the class of multi-export packages at every supported version (stride matters)', () => {
    for (const ue5 of [1000, 1004, 1007, 1009, 1010, 1012, 1013]) {
      const bytes = build({
        ue5,
        importClasses: ['Material', 'StaticMesh'],
        exports: [
          { classIndex: -1, outer: 7, isAsset: false },
          { classIndex: -1, outer: 7, isAsset: false },
          { classIndex: -2, outer: 0, isAsset: true },
        ],
      })
      expect(cls(bytes), `ue5=${ue5}`).toBe('StaticMesh')
    }
  })

  it('does not read the export table when its size disagrees with the depends table', () => {
    for (const delta of [4, -4, 16, 100]) {
      expect(cls(build({ assetClass: 'StaticMesh', dependsDelta: delta }))).toBeNull()
    }
    // and the same package with a consistent depends offset resolves
    expect(cls(build({ assetClass: 'StaticMesh', dependsDelta: 0 }))).toBe('StaticMesh')
  })

  it('collects imported texture packages of a material', () => {
    const s = readUassetSummary(build({ assetClass: 'Material', textures: ['/Game/T/Albedo', '/Game/T/Normal'] }))
    expect(s.supported && s.textureRefs).toEqual(['/Game/T/Albedo', '/Game/T/Normal'])
  })

  it('handles UTF-16 package names and every supported UE5 version, with and without editor-only data', () => {
    for (const ue5 of [1000, 1003, 1005, 1006, 1008, 1010, 1012, 1013]) {
      for (const filterEditorOnly of [true, false]) {
        const bytes = build({ assetClass: 'Texture2D', ue5, filterEditorOnly, utf16Name: ue5 % 2 === 0 })
        expect(cls(bytes)).toBe('Texture2D')
        expect(exportStride(ue5)).toBeGreaterThan(80)
      }
    }
  })

  it('follows the UE4 version gates for LocalizationId (516) and import PackageName (520)', () => {
    for (const ue4 of [504, 515, 516, 519, 520, 522, 600]) {
      const bytes = build({ assetClass: 'Material', ue4, filterEditorOnly: false, textures: ['/Game/T/A'] })
      const s = readUassetSummary(bytes)
      expect(s.supported && s.assetClass, `ue4=${ue4}`).toBe('Material')
      expect(s.supported && s.textureRefs).toEqual(['/Game/T/A'])
    }
  })

  it('truncates very long names instead of failing', () => {
    const s = readUassetSummary(build({ assetClass: 'Material', longName: true }))
    expect(s.supported && s.packageName.length).toBe(4096)
    expect(s.supported && s.assetClass).toBe('Material')
  })

  it.each([
    ['unknown legacy version', { legacy: -3, assetClass: 'Material' }],
    ['legacy version of a UE4 package', { legacy: -7, assetClass: 'Material' }],
    ['legacy version -9 (not verified)', { legacy: -9, assetClass: 'Material' }],
    ['UE5 version above the supported range', { ue5: 1014, assetClass: 'Material' }],
    ['UE5 version from the future', { ue5: 5000, assetClass: 'Material' }],
    ['UE5 version of zero', { ue5: 0, assetClass: 'Material' }],
    ['UE4 version out of range', { ue4: 3, assetClass: 'Material' }],
  ])('returns supported:false for %s', (_name, opts) => {
    const s = readUassetSummary(build(opts as Opts))
    expect(s.supported).toBe(false)
  })

  it('rejects a bad magic, empty and tiny input', () => {
    const good = build({ assetClass: 'Material' })
    const bad = good.slice()
    bad[0] ^= 0xff
    for (const b of [bad, new Uint8Array(0), new Uint8Array(3), new Uint8Array(64)]) {
      expect(() => readUassetSummary(b)).toThrow(EngineParseError)
    }
  })

  it('throws EngineParseError for huge counts, offsets and string lengths', () => {
    const good = build({ assetClass: 'Material' })
    const dv = (b: Uint8Array) => new DataView(b.buffer)
    // name count: after magic..licensee (24), custom count + one entry (24), total size (4),
    // package name FString (4 + 16), flags (4) = offset 76
    const nameCountAt = 24 + 24 + 4 + 20 + 4
    for (const v of [0x7fffffff, -1, 0x00ffffff]) {
      const b = good.slice()
      dv(b).setInt32(nameCountAt, v, true)
      expect(() => readUassetSummary(b)).toThrow(EngineParseError)
    }
    const b = good.slice()
    dv(b).setInt32(nameCountAt + 4, 0x7fffff00, true) // name offset
    expect(() => readUassetSummary(b)).toThrow(EngineParseError)
    const c = good.slice()
    dv(c).setInt32(24 + 24 + 4, -0x80000000, true) // FString length INT_MIN
    expect(() => readUassetSummary(c)).toThrow(EngineParseError)
    const d = good.slice()
    dv(d).setInt32(24, 0x7fffffff, true) // custom version count
    expect(() => readUassetSummary(d)).toThrow(EngineParseError)
  })

  it('rejects table offsets inside the summary or past totalHeaderSize', () => {
    const good = build({ assetClass: 'Material' })
    const nameOffsetAt = 24 + 24 + 4 + 20 + 4 + 4
    const inside = good.slice()
    new DataView(inside.buffer).setInt32(nameOffsetAt, 8, true)
    expect(() => readUassetSummary(inside)).toThrow(EngineParseError)
    const small = good.slice()
    new DataView(small.buffer).setInt32(24 + 24, 20, true) // totalHeaderSize smaller than the summary
    expect(() => readUassetSummary(small)).toThrow(EngineParseError)
    const cut = good.slice()
    new DataView(cut.buffer).setInt32(24 + 24, good.length - 10, true) // declared header ends inside the export table
    expect(cls(cut)).toBeNull()
  })

  it('never reads more than LIMITS.unrealHeaderBytes', () => {
    const good = build({ assetClass: 'Material' })
    const big = new Uint8Array(LIMITS.unrealHeaderBytes + 1024)
    big.set(good, 0)
    expect(readUassetSummary(big).supported).toBe(true)
  })

  it('fuzz: truncation at every offset returns a result or EngineParseError', () => {
    const good = build({ assetClass: 'Material', textures: ['/Game/T/A'] })
    for (let n = 0; n < good.length; n++) settles(good.subarray(0, n))
  })

  it('fuzz: 400 seeded byte flips and 100 random-byte inputs', () => {
    const good = build({ assetClass: 'Material', textures: ['/Game/T/A', '/Game/T/B'], filterEditorOnly: false })
    const rand = rng(0xc0ffee)
    for (let i = 0; i < 400; i++) {
      const b = good.slice()
      const flips = 1 + Math.floor(rand() * 6)
      for (let f = 0; f < flips; f++) b[Math.floor(rand() * b.length)] = Math.floor(rand() * 256)
      settles(b)
    }
    for (let i = 0; i < 100; i++) {
      const b = new Uint8Array(Math.floor(rand() * 600))
      for (let k = 0; k < b.length; k++) b[k] = Math.floor(rand() * 256)
      if (b.length >= 4 && i % 2 === 0) new DataView(b.buffer).setUint32(0, UASSET_MAGIC, true)
      settles(b)
    }
  })
})

describe('unrealAnalyzer', () => {
  function access(bytes: Uint8Array, calls: { start: number; end?: number }[] = []) {
    return {
      async openRead(_id: string | number, range?: { start: number; end?: number }) {
        calls.push(range ?? { start: 0 })
        const slice = bytes.subarray(range?.start ?? 0, range?.end === undefined ? undefined : range.end + 1)
        return new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(slice)
            c.close()
          },
        })
      },
      async readBytes(_id: string | number, max?: number) {
        whole.push(max)
        return bytes.subarray(0, max)
      },
    }
  }
  /** Caps passed to readBytes (whole-file reads). */
  const whole: (number | undefined)[] = []
  const run = (bytes: Uint8Array, calls?: { start: number; end?: number }[], size?: number) =>
    unrealAnalyzer.analyze({ file: { id: 1, ext: 'uasset', size } as never, access: access(bytes, calls) as never })

  it('accepts .uasset only, not .umap', () => {
    expect(unrealAnalyzer.accepts({ ext: 'uasset' } as never)).toBe(true)
    expect(unrealAnalyzer.accepts({ ext: '.UASSET' } as never)).toBe(true)
    expect(unrealAnalyzer.accepts({ ext: 'umap' } as never)).toBe(false)
    expect(unrealAnalyzer.accepts({ ext: 'uexp' } as never)).toBe(false)
  })

  it('tags and describes a material with a ranged read of the header only', async () => {
    const calls: { start: number; end?: number }[] = []
    const r = await run(build({ assetClass: 'Material', textures: ['/Game/T/A'] }), calls)
    expect(r.tags).toEqual(['unreal', 'ue-material'])
    expect(r.metadata).toMatchObject({ supported: true, assetClass: 'Material', textureRefs: ['/Game/T/A'], imports: 3 })
    expect(calls).toEqual([{ start: 0, end: LIMITS.unrealHeaderBytes - 1 }])
  })

  it('reads a file that fits the header cap whole (capped), and a larger one as a ranged stream', async () => {
    const bytes = build({ assetClass: 'Material' })
    whole.length = 0
    const calls: { start: number; end?: number }[] = []
    const small = await run(bytes, calls, bytes.length)
    expect(small.tags).toEqual(['unreal', 'ue-material'])
    expect(whole).toEqual([LIMITS.unrealHeaderBytes])
    expect(calls).toEqual([])
    whole.length = 0
    const big = await run(bytes, calls, LIMITS.unrealHeaderBytes + 1)
    expect(big.tags).toEqual(['unreal', 'ue-material'])
    expect(whole).toEqual([])
    expect(calls).toEqual([{ start: 0, end: LIMITS.unrealHeaderBytes - 1 }])
  })

  it('tags ue-other when the class cannot be determined', async () => {
    const r = await run(build({ assetClass: 'Material', extraExportCount: 5 }))
    expect(r.tags).toEqual(['unreal', 'ue-other'])
    expect(r.metadata).toMatchObject({ assetClass: null })
  })

  it('succeeds with an unsupported-version tag', async () => {
    const r = await run(build({ assetClass: 'Material', ue5: 5000 }))
    expect(r.tags).toEqual(['unreal', 'unreal-unsupported-version'])
    expect(r.metadata).toMatchObject({ supported: false, fileVersionUE5: 5000 })
  })

  it('throws EngineParseError for a file that is not a package', async () => {
    await expect(run(new Uint8Array(100))).rejects.toBeInstanceOf(EngineParseError)
  })
})
