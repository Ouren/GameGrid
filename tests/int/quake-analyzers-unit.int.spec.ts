/**
 * The quake-map and quake-wad analyzers against a fake FileAccess that records every openRead and
 * readBytes (docs/engines/quake.md §1.0, §5, §6): which files are opened, with which ranges, whether
 * each stream is drained, and that nothing from a path in a file ends up in a result or an error.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { quakeMapAnalyzer } from '@/analysis/quakeMap'
import { QUAKE_WAD_WHOLE_BYTES, quakeWadAnalyzer } from '@/analysis/quakeWad'
import type { Analyzer, FileDoc } from '@/analysis/types'
import { EngineParseError } from '@/engine/errors'
import { QUAKE_LIMITS, QUAKE_STORE_LIMITS } from '@/engine/quake'
import { isCodeFile } from '@/lib/codeFiles'
import { resolveRef, type FileAccess } from '@/storage/fileAccess'

import { boxBrush, buildWad, concatBytes, directoryBytes, mapText, miptexHeader, packedMipOffsets, sampleWad, simpleMap, utf8, wadHeaderBytes, worldspawn } from '../helpers/fixturesQuake'

const previousDir = process.env.GG_WORKER_DIR
beforeAll(() => void delete process.env.GG_WORKER_DIR)
afterAll(() => {
  if (previousDir !== undefined) process.env.GG_WORKER_DIR = previousDir
})

interface Open {
  id: unknown
  start: number
  end: number | undefined
  delivered: number
  ended: boolean
  cancelled: boolean
}

/**
 * One file whose bytes come from `read`, so a huge file needs no huge buffer. `siblings` are the root-relative
 * paths the index knows: only these answer resolveSiblings (the lookup of references; never a read).
 */
function fake(name: string, size: number, read: (start: number, end: number) => Uint8Array, siblings: readonly string[] = []) {
  const opens: Open[] = []
  const wholeReads: { id: unknown; max: number | undefined }[] = []
  const lookups: string[][] = []
  const others: string[] = []
  const refuse = (what: string) => async (): Promise<never> => {
    others.push(what)
    throw new Error(`${what} must not be used`)
  }
  const relPath = `maps/${name}`
  const access: FileAccess = {
    async openRead(id, range) {
      if (!range) throw new Error('a read without a range')
      const log: Open = { id, start: range.start, end: range.end, delivered: 0, ended: false, cancelled: false }
      opens.push(log)
      const bytes = read(range.start, range.end ?? size - 1)
      let at = 0
      return new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (at >= bytes.length) {
              log.ended = true
              controller.close()
              return
            }
            const part = bytes.slice(at, at + 1000)
            at += part.length
            log.delivered += part.length
            controller.enqueue(part)
          },
          cancel() {
            log.cancelled = true
          },
        },
        { highWaterMark: 0 },
      )
    },
    async readBytes(id, max) {
      wholeReads.push({ id, max })
      return read(0, size - 1)
    },
    get: refuse('get'),
    resolveSibling: refuse('resolveSibling'),
    async resolveSiblings(_id, refs) {
      lookups.push([...refs])
      return refs.map((ref) => {
        let rel: string
        try {
          rel = resolveRef(relPath, ref)
        } catch {
          return null
        }
        const at = siblings.indexOf(rel)
        return at < 0 ? null : ({ id: 100 + at, relPath: rel } as unknown as FileDoc)
      })
    },
    osPath: refuse('osPath'),
    close: async () => undefined,
  }
  const file = { id: 7, name, ext: name.slice(name.lastIndexOf('.') + 1), size, class: 'asset', status: 'present', relPath } as unknown as FileDoc
  return { access, file, opens, wholeReads, lookups, others }
}

const fromBytes = (name: string, bytes: Uint8Array, size = bytes.length, siblings: readonly string[] = []) => fake(name, size, (start, end) => bytes.slice(start, end + 1), siblings)

async function analyze(analyzer: Analyzer, world: ReturnType<typeof fake>, signal?: AbortSignal) {
  const result = await analyzer.analyze({ file: world.file, access: world.access, signal })
  expect(world.others).toEqual([])
  return result
}

/** Every stream was asked for an exact range, got all of it, was read to its end and never cancelled. */
function expectDrained(opens: Open[]) {
  for (const o of opens) {
    expect(o.end).toBeDefined()
    expect(o.delivered).toBe(o.end! - o.start + 1)
    expect(o.ended).toBe(true)
    expect(o.cancelled).toBe(false)
  }
}

const NOT_APPLICABLE = { notApplicable: true, tags: [], metadata: {} }

const SOURCE_MAP = JSON.stringify({ version: 3, sources: ['app.src'], sourcesContent: ['const secret = 1'], mappings: 'AAAA' })

describe('quake analyzers: what they accept', () => {
  const doc = (ext: string) => ({ ext, name: `a.${ext}` }) as unknown as FileDoc

  it('by extension, in any case', () => {
    expect(quakeMapAnalyzer).toMatchObject({ id: 'quake-map', version: 4 })
    expect(quakeWadAnalyzer).toMatchObject({ id: 'quake-wad', version: 2 })
    expect(quakeMapAnalyzer.accepts(doc('map'))).toBe(true)
    expect(quakeMapAnalyzer.accepts(doc('.MAP'))).toBe(true)
    expect(quakeWadAnalyzer.accepts(doc('WAD'))).toBe(true)
    for (const ext of ['png', 'bsp', 'shader', 'mapx']) {
      expect(quakeMapAnalyzer.accepts(doc(ext))).toBe(false)
      expect(quakeWadAnalyzer.accepts(doc(ext))).toBe(false)
    }
  })
})

describe('quake-map analyzer', () => {
  it('sniffs an exact drained range, then reads the whole file once', async () => {
    const bytes = utf8(simpleMap())
    const world = fromBytes('level.map', bytes)
    const result = await analyze(quakeMapAnalyzer, world)
    expect(world.opens).toHaveLength(1)
    expect(world.opens[0]).toMatchObject({ id: 7, start: 0, end: bytes.length - 1 })
    expectDrained(world.opens)
    expect(world.wholeReads).toEqual([{ id: 7, max: QUAKE_LIMITS.mapBytes }])
    expect(result.metadata).toMatchObject({ kind: 'quake-map', format: 'valve220', brushes: 2, ranIn: 'inline' })
    expect(result.tags).toContain('valve220')
    expect(result.metadata.thumbnail).toBe('drawn')
    expect(result.thumbnail!.byteLength).toBeGreaterThan(0)
    expect(result.notApplicable).toBeUndefined()
  })

  it('never sniffs more than the sniff limit', async () => {
    const world = fromBytes('big.map', utf8(simpleMap() + `// ${'x'.repeat(200_000)}\n`))
    await analyze(quakeMapAnalyzer, world)
    expect(world.opens[0]).toMatchObject({ start: 0, end: QUAKE_LIMITS.sniffBytes - 1 })
    expectDrained(world.opens)
  })

  it.each(['app.js.map', 'app.min.JS.map', 'types.d.ts.map', 'shader.glsl.map', 'water.shader.map', 'game.qc.MAP'])('never opens %s, a map of a code file', async (name) => {
    expect(isCodeFile(name.slice(0, -4))).toBe(true)
    // Even real map text behind such a name is not opened.
    const world = fromBytes(name, utf8(simpleMap()))
    expect(await analyze(quakeMapAnalyzer, world)).toEqual(NOT_APPLICABLE)
    expect(world.opens).toEqual([])
    expect(world.wholeReads).toEqual([])
  })

  it.each([
    ['a JSON source map', 'bundle.map', SOURCE_MAP],
    ['a pretty-printed source map', 'styles.css.map', '{\n  "version": 3,\n  "mappings": ""\n}\n'],
    ['a linker map', 'game.map', 'Archive member included to satisfy reference\n'],
    ['another JSON file', 'world.map', '{ "classname": "x" }'],
    ['binary data', 'blob.map', '\u0000\u0001\u0002'],
  ])('says %s is not applicable, after the sniff only', async (_what, name, text) => {
    const world = fromBytes(name, utf8(text))
    expect(await analyze(quakeMapAnalyzer, world)).toEqual(NOT_APPLICABLE)
    expect(world.wholeReads).toEqual([])
    expectDrained(world.opens)
  })

  it('says an empty file is not applicable without opening it', async () => {
    const world = fromBytes('empty.map', new Uint8Array(0))
    expect(await analyze(quakeMapAnalyzer, world)).toEqual(NOT_APPLICABLE)
    expect(world.opens).toEqual([])
  })

  it('a huge file that is not a map is not applicable, not "too large"', async () => {
    const head = utf8(SOURCE_MAP.padEnd(QUAKE_LIMITS.sniffBytes, ' '))
    const world = fake('huge.map', QUAKE_LIMITS.mapBytes + 10, (start, end) => head.slice(start, end + 1))
    expect(await analyze(quakeMapAnalyzer, world)).toEqual(NOT_APPLICABLE)
    expect(world.wholeReads).toEqual([])
  })

  it('a map over the cap gets the tooLarge row without being read whole', async () => {
    const head = utf8(simpleMap().padEnd(QUAKE_LIMITS.sniffBytes, ' '))
    const world = fake('huge.map', QUAKE_LIMITS.mapBytes + 1, (start, end) => head.slice(start, end + 1))
    const result = await analyze(quakeMapAnalyzer, world)
    expect(result.metadata).toEqual({ kind: 'quake-map', tooLarge: true })
    expect(result.tags).toEqual(['quake', 'quake-map'])
    expect(world.wholeReads).toEqual([])
    expectDrained(world.opens)
  })

  it('reports a Doom 3 map as an unsupported dialect, and still skips a code-file name first', async () => {
    const doom = utf8('Version 2\n{\n"classname" "worldspawn"\n}\n')
    await expect(analyze(quakeMapAnalyzer, fromBytes('d3.map', doom))).rejects.toMatchObject({ name: 'EngineParseError', reason: 'unsupported map dialect' })
    const named = fromBytes('d3.js.map', doom)
    expect(await analyze(quakeMapAnalyzer, named)).toEqual(NOT_APPLICABLE)
    expect(named.opens).toEqual([])
  })

  it('a broken map throws EngineParseError without any text or path from the file', async () => {
    const world = fromBytes('broken.map', utf8('{\n"classname" "worldspawn"\n"wad" "C:/Users/SecretPerson/a.wad"\n{\n( 1 2 SecretPerson'))
    const error = await analyze(quakeMapAnalyzer, world).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(EngineParseError)
    expect((error as Error).message).not.toContain('SecretPerson')
  })

  it('stores wad file names only, and never looks for the wad or a shader', async () => {
    const text = mapText([worldspawn([boxBrush({ texture: 'textures/base/wall' })], [['wad', 'C:\\Users\\SecretPerson\\q\\base.wad;../up/other.wad'], ['_tb_def', 'external:C:/Users/SecretPerson/q.fgd']])])
    const world = fromBytes('level.map', utf8(text))
    const result = await analyze(quakeMapAnalyzer, world)
    expect(JSON.stringify(result)).not.toContain('SecretPerson')
    expect(result.metadata.wads).toEqual(['base.wad', 'other.wad'])
    expect([...world.opens, ...world.wholeReads].every((o) => o.id === 7)).toBe(true)
    // Only the index is asked, and a reference never holds the path that was written in the map.
    expect(world.lookups.flat().join('|')).not.toContain('SecretPerson')
  })

  const referenceMap = mapText([
    worldspawn(
      [boxBrush({ texture: 'e1u1/wall' }), boxBrush({ texture: 'sky1', min: [100, 0, 0], max: [164, 64, 64] }), boxBrush({ texture: 'clip', min: [200, 0, 0], max: [264, 64, 64] }), boxBrush({ texture: 'gone', min: [300, 0, 0], max: [364, 64, 64] })],
      [['wad', 'base.wad;other.wad;missing.wad;../up/skipped.png']],
    ),
  ])

  it('reports the WADs and loose textures found beside the map as references, nearest first, and opens nothing', async () => {
    const world = fromBytes('level.map', utf8(referenceMap), undefined, [
      'maps/wads/base.wad',
      'base.wad', // farther: the map's own folder wins
      'textures/other.wad',
      'textures/e1u1/wall.png',
      'maps/textures/e1u1/wall.png', // nearer
      'maps/textures/e1u1/wall.jpg', // same folder, a later extension
    ])
    const result = await analyze(quakeMapAnalyzer, world)
    expect(result.references).toEqual([
      { kind: 'wad', targetPath: 'maps/wads/base.wad' },
      { kind: 'wad', targetPath: 'textures/other.wad' },
      { kind: 'texture', targetPath: 'maps/textures/e1u1/wall.png' },
    ])
    // Sky and tool surfaces are never pictures; a name that is not a plain .wad file name is never asked for.
    const asked = world.lookups.flat().join('|')
    expect(asked).toContain('missing.wad')
    expect(asked).not.toMatch(/sky1|clip|skipped/)
    expect(world.opens).toHaveLength(1)
    expect(world.wholeReads).toEqual([{ id: 7, max: QUAKE_LIMITS.mapBytes }])
  })

  it('reports no reference for what is not in the folder source, and does not guess a path', async () => {
    const result = await analyze(quakeMapAnalyzer, fromBytes('level.map', utf8(referenceMap)))
    expect(result.references).toEqual([])
  })

  it('keeps the map result and leaves the stored references alone when the index cannot be asked', async () => {
    const world = fromBytes('level.map', utf8(referenceMap))
    world.access.resolveSiblings = async () => {
      throw new Error('the index is down')
    }
    const result = await analyze(quakeMapAnalyzer, world)
    expect(result.references).toBeUndefined()
    expect(result.metadata).toMatchObject({ kind: 'quake-map', brushes: 4 })
    expect(result.thumbnail!.byteLength).toBeGreaterThan(0)
  })

  it('does not swallow a cancel that comes during the lookup', async () => {
    const world = fromBytes('level.map', utf8(referenceMap))
    const ctrl = new AbortController()
    world.access.resolveSiblings = async () => {
      ctrl.abort()
      throw new Error('stopped')
    }
    await expect(analyze(quakeMapAnalyzer, world, ctrl.signal)).rejects.toThrow()
  })

  it('stops after the sniff when cancelled during it, with the stream drained', async () => {
    const world = fromBytes('level.map', utf8(simpleMap()))
    const ctrl = new AbortController()
    const open = world.access.openRead.bind(world.access)
    world.access.openRead = async (id, range) => {
      ctrl.abort()
      return open(id, range)
    }
    await expect(analyze(quakeMapAnalyzer, world, ctrl.signal)).rejects.toThrow()
    expect(world.wholeReads).toEqual([])
    expectDrained(world.opens)
  })
})

describe('quake-wad analyzer', () => {
  it.each(['WAD2', 'WAD3'] as const)('reads the %s magic with an exact range, then the whole small file', async (kind) => {
    const world = fromBytes('base.wad', sampleWad(kind))
    const result = await analyze(quakeWadAnalyzer, world)
    expect(world.opens).toHaveLength(1)
    expect(world.opens[0]).toMatchObject({ start: 0, end: 11 })
    expectDrained(world.opens)
    expect(world.wholeReads).toEqual([{ id: 7, max: QUAKE_WAD_WHOLE_BYTES }])
    expect(result.metadata).toMatchObject({ kind: 'quake-wad', flavour: kind, entries: 4, truncated: false })
    expect(result.tags.sort()).toEqual(['quake', 'quake-wad', kind.toLowerCase()].sort())
  })

  it.each([
    ['a Doom IWAD', concatBytes(wadHeaderBytes('IWAD', 1, 12), new Uint8Array(16))],
    ['a Doom PWAD', wadHeaderBytes('PWAD', 0, 12)],
    ['text', utf8('just some notes, long enough')],
    ['a short file', utf8('WAD2')],
    ['an empty file', new Uint8Array(0)],
  ])('says %s is not applicable and reads no more than the header', async (_what, bytes) => {
    const world = fromBytes('doom.wad', bytes)
    expect(await analyze(quakeWadAnalyzer, world)).toEqual(NOT_APPLICABLE)
    expect(world.wholeReads).toEqual([])
    expect(world.opens.length).toBeLessThanOrEqual(1)
    expectDrained(world.opens)
  })

  it('a large Doom WAD is not applicable too', async () => {
    const head = wadHeaderBytes('IWAD', 1, 12)
    const world = fake('doom.wad', QUAKE_WAD_WHOLE_BYTES + 100, (start, end) => head.slice(start, end + 1))
    expect(await analyze(quakeWadAnalyzer, world)).toEqual(NOT_APPLICABLE)
    expect(world.wholeReads).toEqual([])
  })

  it('a WAD2 with a broken directory throws EngineParseError', async () => {
    const world = fromBytes('bad.wad', concatBytes(wadHeaderBytes('WAD2', 5000, 12), new Uint8Array(64)))
    await expect(analyze(quakeWadAnalyzer, world)).rejects.toBeInstanceOf(EngineParseError)
  })

  /** A WAD over the whole-read limit, made up on demand: `count` miptex entries, directory at the end. */
  function largeWad(count: number) {
    const lumpBytes = 200
    const size = QUAKE_WAD_WHOLE_BYTES + 5000 + count * 32
    const directoryOffset = size - count * 32
    const header = wadHeaderBytes('WAD2', count, directoryOffset)
    const directory = directoryBytes(Array.from({ length: count }, (_, i) => ({ offset: 12 + i * lumpBytes, diskSize: lumpBytes, type: 0x44, name: `big${i}` })))
    const read = (start: number, end: number) => {
      const out = new Uint8Array(end - start + 1)
      if (start === 0) out.set(header.subarray(0, out.length))
      else if (start === directoryOffset) out.set(directory.subarray(0, out.length))
      else out.set(miptexHeader({ name: `big${(start - 12) / lumpBytes}`, width: 8, height: 8, offsets: packedMipOffsets(8, 8) }).subarray(0, out.length))
      return out
    }
    return { ...fake('large.wad', size, read), directoryOffset, count, lumpBytes }
  }

  it('reads a WAD over 64 MiB with exact ranges only, and flags it truncated', async () => {
    const world = largeWad(3)
    const result = await analyze(quakeWadAnalyzer, world)
    expect(world.wholeReads).toEqual([])
    expect(world.opens.map((o) => [o.start, o.end])).toEqual([
      [0, 11],
      [world.directoryOffset, world.directoryOffset + 3 * 32 - 1],
      [12, 12 + 39],
      [212, 212 + 39],
      [412, 412 + 39],
    ])
    expectDrained(world.opens)
    expect(result.metadata).toMatchObject({ entries: 3, truncated: true, texturesTruncated: false })
    expect(result.metadata.textures).toHaveLength(3)
  })

  it('bounds the number of miptex headers it reads from a large WAD', async () => {
    const world = largeWad(QUAKE_STORE_LIMITS.rangedMiptexHeaders + 50)
    const result = await analyze(quakeWadAnalyzer, world)
    expect(world.opens).toHaveLength(2 + QUAKE_STORE_LIMITS.rangedMiptexHeaders)
    expectDrained(world.opens)
    expect(result.metadata).toMatchObject({ truncated: true, texturesTruncated: true })
  })

  it('stops between reads when cancelled', async () => {
    const world = largeWad(20)
    const ctrl = new AbortController()
    const open = world.access.openRead.bind(world.access)
    world.access.openRead = async (id, range) => {
      if (world.opens.length === 4) ctrl.abort()
      return open(id, range)
    }
    await expect(analyze(quakeWadAnalyzer, world, ctrl.signal)).rejects.toThrow()
    expect(world.opens.length).toBeLessThanOrEqual(5)
    expectDrained(world.opens)
  })

  it('an empty WAD2 has no textures', async () => {
    const result = await analyze(quakeWadAnalyzer, fromBytes('none.wad', buildWad('WAD2', [])))
    expect(result.metadata).toMatchObject({ entries: 0, textures: [] })
  })
})
