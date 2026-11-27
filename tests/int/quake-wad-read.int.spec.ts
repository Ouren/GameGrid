/**
 * Reading WAD textures in the browser by ranges (docs/engines/quake.md §1.2, §2.5, §6): what is
 * asked for, how every answer is checked, the caps, and hostile WADs. The raw route is the app's own
 * serveFileDoc; every WAD and palette is ours and plainly made up.
 */
import { describe, expect, it } from 'vitest'

import { QUAKE_LIMITS } from '@/engine/quake/limits'
import { placeholderPalette } from '@/engine/quake/palette'
import { TextureBudget } from '@/engine/quake/pixels'
import { coalesceRanges, contentRangeOf, WAD_READ_LIMITS, WadReadBudget } from '@/engine/quake/wadFetch'
import { foldName, readMapWadTextures, readWadSheet, wadWantedNames, type MapWadTextures, type WadReadOptions } from '@/engine/quake/wadTextures'

import { buildWad, concatBytes, miptexHeader, rawBytes, wadHeaderBytes } from '../helpers/fixturesQuake'
import { madeUpPaletteLmp, madeUpRgb, textureEntry, textureLump, textureWad, wad3Tail, type TextureSpec } from '../helpers/fixturesWad'
import { rawRoute, reanswer, type ServedFile } from '../helpers/rawRoute'

const A = '/files/1/raw'
const B = '/files/2/raw'
const PAL = '/files/9/raw'

const square = (name: string, index = 200, side = 16): TextureSpec => ({ name, width: side, height: side, index })
const palette: ServedFile = { bytes: madeUpPaletteLmp() }

type Tamper = Parameters<typeof rawRoute>[1]

async function read(files: Record<string, ServedFile>, names: string[], extra: Partial<WadReadOptions> = {}, tamper?: Tamper, paletteUrl: string | undefined = PAL) {
  const route = rawRoute({ [PAL]: palette, ...files }, tamper)
  const wads = Object.keys(files)
    .filter((url) => url !== PAL)
    .map((url) => ({ name: `${url.split('/')[2]}.wad`, url }))
  const got = await readMapWadTextures({ wads, paletteUrl }, names, { fetchImpl: route.fetchImpl, ...extra })
  return { got, asked: route.asked }
}

const byName = (got: MapWadTextures, name: string) => got.textures.find((t) => t.names.includes(name))
const firstPixel = (got: MapWadTextures, name: string) => [...(byName(got, name)?.rgba.subarray(0, 4) ?? [])]
const states = (got: MapWadTextures) => got.wads.map((w) => w.state)
const rangeOf = (range: string) => {
  const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range)!
  return { from: Number(from), length: Number(to) - Number(from) + 1 }
}
const ranged = (asked: { url: string; range: string | null }[], url = A) => asked.filter((a) => a.url === url).map((a) => rangeOf(a.range!))

// ------------------------------------------------------------------ the pure parts

describe('coalesceRanges', () => {
  const r = (offset: number, length: number) => ({ offset, length })

  it('joins ranges that touch, overlap or lie within the gap, in any order', () => {
    expect(coalesceRanges([r(100, 10), r(0, 10), r(10, 10), r(5, 20), r(40, 5)], 20, 1000)).toEqual([
      { offset: 0, length: 45, members: [1, 3, 2, 4] },
      { offset: 100, length: 10, members: [0] },
    ])
  })

  it('does not join past the largest request, and never splits or shortens a range', () => {
    expect(coalesceRanges([r(0, 60), r(60, 60), r(120, 500)], 0, 100).map((c) => [c.offset, c.length])).toEqual([
      [0, 60],
      [60, 60],
      [120, 500],
    ])
  })

  it('keeps a range inside another in the same request', () => {
    expect(coalesceRanges([r(0, 100), r(10, 5)], 0, 50)).toEqual([{ offset: 0, length: 100, members: [0, 1] }])
  })

  it('answers nothing for nothing', () => {
    expect(coalesceRanges([], 10, 10)).toEqual([])
  })
})

describe('contentRangeOf', () => {
  it('reads the one form the route sends', () => {
    expect(contentRangeOf('bytes 0-11/500')).toEqual({ start: 0, end: 11, total: 500 })
  })

  it.each([null, '', 'bytes */500', 'bytes 0-11/*', 'items 0-11/500', 'bytes 11-0/500', 'bytes 0-500/500', 'bytes 0-11/500, bytes 1-2/3', 'bytes -1-11/500', `bytes 0-1/${'9'.repeat(30)}`])('refuses %j', (value) => {
    expect(contentRangeOf(value)).toBeNull()
  })
})

describe('the caps', () => {
  it('are the ones the design names, and can only be lowered', () => {
    expect(WAD_READ_LIMITS).toMatchObject({ headersPerWad: 8192, requests: 4096, bytes: 128 * 1024 * 1024 })
    expect(WAD_READ_LIMITS.requestBytes).toBeGreaterThanOrEqual(QUAKE_LIMITS.texturePixels)
    const budget = new WadReadBudget({ requests: 1e9, bytes: 1e18 })
    expect([budget.maxRequests, budget.maxBytes]).toEqual([4096, 128 * 1024 * 1024])
    const low = new WadReadBudget({ requests: 2, bytes: 100 })
    expect(low.take(60)).toBe(true)
    expect(low.take(60), 'too many bytes').toBe(false)
    expect(low.take(40)).toBe(true)
    expect(low.take(0), 'too many requests').toBe(false)
    expect([low.requests, low.bytes]).toEqual([2, 100])
    expect(new WadReadBudget({ requests: Number.NaN, bytes: -1 }).take(0)).toBe(false)
  })
})

describe('which map names are looked up in WADs', () => {
  it('leaves out names that are never drawn with a picture, and names no WAD can hold', () => {
    const names = ['wall', '{fence', '*water', '+0button', '__TB_empty', '__gg_overflow', 'clip', 'special/trigger', 'sky1', 'x'.repeat(17), 'exactly16chars!!', '', '__proto__']
    expect(wadWantedNames(names)).toEqual(['wall', '{fence', '*water', '+0button', 'exactly16chars!!', '__proto__'])
  })

  it('folds ASCII case only', () => {
    expect(foldName('WaLl_{1')).toBe('wall_{1')
    expect(foldName('ÄÉ')).toBe('ÄÉ')
  })
})

// ------------------------------------------------------------------ reading

describe('reading the textures a map uses', () => {
  it('decodes WAD2 textures with the palette file, and WAD3 textures with their own', async () => {
    const { got } = await read(
      {
        [A]: { bytes: textureWad('WAD2', [square('floor', 200)]) },
        [B]: { bytes: textureWad('WAD3', [{ ...square('pillar', 7), tail: wad3Tail({ 7: [1, 2, 3] }) }]) },
      },
      ['floor', 'pillar', 'nowhere'],
    )
    expect(firstPixel(got, 'floor')).toEqual([...madeUpRgb(200), 255])
    expect(firstPixel(got, 'pillar')).toEqual([1, 2, 3, 255])
    expect(byName(got, 'floor')).toMatchObject({ width: 16, height: 16, wad: 0, colours: 'palette' })
    expect(byName(got, 'pillar')).toMatchObject({ wad: 1, colours: 'embedded' })
    expect(byName(got, 'nowhere')).toBeUndefined()
    expect(states(got)).toEqual(['read', 'read'])
    expect(got.palette).toBe('used')
    expect(got.decodedBytes).toBe(2 * 16 * 16 * 4)
  })

  it('asks for every WAD byte by range, past the browser cache, and for the palette only when a WAD2 texture needs it', async () => {
    const two = await read({ [A]: { bytes: textureWad('WAD2', [square('floor')]) } }, ['floor'])
    for (const a of two.asked.filter((x) => x.url === A)) expect(a.range).toMatch(/^bytes=\d+-\d+$/)
    for (const a of two.asked) expect(a.cache).toBe('no-store')
    expect(two.asked.filter((x) => x.url === PAL)).toHaveLength(1)
    const three = await read({ [A]: { bytes: textureWad('WAD3', [square('floor')]) } }, ['floor'])
    expect(three.asked.filter((x) => x.url === PAL)).toHaveLength(0)
    expect(three.got.palette).toBe('not-needed')
  })

  it('reads the header, the directory, then only what the map uses', async () => {
    const specs = [square('unused_a', 1, 64), square('wanted', 2, 16), square('unused_b', 3, 64)]
    const bytes = textureWad('WAD2', specs)
    const { got, asked } = await read({ [A]: { bytes } }, ['wanted'], { limits: { coalesceGap: 0 } })
    expect(byName(got, 'wanted')).toBeDefined()
    const first = 12 + textureLump(specs[0]!).length
    expect(ranged(asked)).toEqual([
      { from: 0, length: 12 },
      { from: bytes.length - 3 * 32, length: 3 * 32 },
      { from: first, length: 40 },
      { from: first + 40, length: 256 },
    ])
  })

  it('joins neighbouring reads into one request, and takes nothing twice', async () => {
    const specs = Array.from({ length: 40 }, (_, i) => square(`t${i}`, i))
    const { got, asked } = await read({ [A]: { bytes: textureWad('WAD2', specs) } }, specs.map((s) => s.name))
    expect(got.textures).toHaveLength(40)
    // The header, the directory, one request that spans every miptex header (and so all pixels but the
    // last texture's, which lie past it) and one for those.
    const reads = ranged(asked).sort((x, y) => x.from - y.from)
    expect(reads).toHaveLength(4)
    for (let i = 1; i < reads.length; i++) expect(reads[i]!.from).toBeGreaterThanOrEqual(reads[i - 1]!.from + reads[i - 1]!.length)
    for (let i = 0; i < 40; i++) expect(firstPixel(got, `t${i}`)).toEqual([...madeUpRgb(i), 255])
  })

  it('opens no WAD it does not need, and asks for nothing without names', async () => {
    const files = { [A]: { bytes: textureWad('WAD2', [square('floor')]) }, [B]: { bytes: textureWad('WAD2', [square('floor', 3)]) } }
    const found = await read(files, ['floor'])
    expect(found.asked.some((a) => a.url === B)).toBe(false)
    expect(states(found.got)).toEqual(['read', 'not-needed'])
    const none = await read(files, [])
    expect(none.asked).toEqual([])
  })

  it('lets the first WAD in list order win', async () => {
    const { got } = await read({ [A]: { bytes: textureWad('WAD2', [square('floor', 10)]) }, [B]: { bytes: textureWad('WAD2', [square('floor', 20), square('wall', 30)]) } }, ['floor', 'wall'])
    expect(firstPixel(got, 'floor')).toEqual([...madeUpRgb(10), 255])
    expect(firstPixel(got, 'wall')).toEqual([...madeUpRgb(30), 255])
    expect(byName(got, 'wall')!.wad).toBe(1)
  })

  it('matches names without ASCII case, first entry of a WAD winning, and flags duplicates', async () => {
    const bytes = textureWad('WAD2', [square('Wall', 11), square('WALL', 22), square('wall', 33), square('Äpfel', 44)])
    const { got } = await read({ [A]: { bytes } }, ['wall', 'WAll', 'äpfel', 'Äpfel'])
    expect(byName(got, 'wall')!.names).toEqual(['wall', 'WAll'])
    expect(firstPixel(got, 'wall')).toEqual([...madeUpRgb(11), 255])
    expect(byName(got, 'äpfel')).toBeUndefined()
    expect(byName(got, 'Äpfel')).toBeDefined()
    expect(got.wads[0]).toMatchObject({ duplicates: 2, duplicateNames: ['WALL', 'wall'] })
    expect(got.decodedBytes, 'one picture for both spellings').toBe(2 * 16 * 16 * 4)
  })

  it('takes names such as __proto__ as ordinary names', async () => {
    const { got } = await read({ [A]: { bytes: textureWad('WAD2', [square('__proto__', 9), square('constructor', 8)]) } }, ['__proto__', 'constructor', 'toString'])
    expect(got.textures.map((t) => t.names)).toEqual([['__proto__'], ['constructor']])
  })

  it('bleeds the colour of a cut-out texture under its see-through texels', async () => {
    const bars: TextureSpec = { name: '{bars', width: 16, height: 16, index: (x) => (x % 4 === 0 ? 200 : 255) }
    const { got } = await read({ [A]: { bytes: textureWad('WAD2', [bars]) } }, ['{bars'])
    const t = byName(got, '{bars')!
    expect(t.cutout).toBe(true)
    for (let i = 0; i < 256; i++) expect([...t.rgba.subarray(i * 4, i * 4 + 4)]).toEqual([...madeUpRgb(200), i % 4 === 0 ? 255 : 0])
  })
})

describe('without a usable palette', () => {
  const files = { [A]: { bytes: textureWad('WAD2', [square('floor', 200)]) } }
  const placeholder = (name: string, index: number) => [...placeholderPalette(name).rgb.subarray(index * 3, index * 3 + 3), 255]

  it('draws placeholder colours when there is no palette, and they differ from the palette colours', async () => {
    const { got } = await read(files, ['floor'], {}, undefined, '')
    expect(got.palette).toBe('none')
    expect(byName(got, 'floor')!.colours).toBe('placeholder')
    expect(firstPixel(got, 'floor')).toEqual(placeholder('floor', 200))
    expect(firstPixel(got, 'floor')).not.toEqual([...madeUpRgb(200), 255])
  })

  it.each<[string, Uint8Array]>([
    ['767 bytes', madeUpPaletteLmp().subarray(0, 767)],
    ['769 bytes', concatBytes(madeUpPaletteLmp(), new Uint8Array(1))],
    ['a megabyte', new Uint8Array(1 << 20)],
  ])('does not use a palette file of %s', async (_, bytes) => {
    const { got } = await read({ ...files, [PAL]: { bytes } }, ['floor'])
    expect(got.palette).toBe('unusable')
    expect(firstPixel(got, 'floor')).toEqual(placeholder('floor', 200))
    expect(states(got)).toEqual(['read'])
  })

  it('goes on when the palette file cannot be fetched', async () => {
    const { got } = await read(files, ['floor'], {}, undefined, '/files/404/raw')
    expect(got.palette).toBe('unusable')
    expect(byName(got, 'floor')).toBeDefined()
  })
})

// ------------------------------------------------------------------ hostile WADs

describe('lying directories and headers', () => {
  const lumps = (diskSize?: number) => buildWad('WAD2', [{ ...textureEntry('WAD2', square('floor')), diskSize }, textureEntry('WAD2', square('filler', 1, 64))])

  it('never sizes a request from a directory size', async () => {
    const claimed = 5000
    const { got, asked } = await read({ [A]: { bytes: lumps(claimed) } }, ['floor'], { limits: { coalesceGap: 0 } })
    expect(byName(got, 'floor')).toBeDefined()
    expect(ranged(asked).map((r) => r.length)).toEqual([12, 64, 40, 256])
  })

  it('refuses a lump too short for what its header says, before asking for pixels', async () => {
    const { got, asked } = await read({ [A]: { bytes: lumps(100) } }, ['floor'], { limits: { coalesceGap: 0 } })
    expect(got.textures).toEqual([])
    expect(got.wads[0]).toMatchObject({ state: 'read', unusable: 1 })
    expect(ranged(asked).map((r) => r.length)).toEqual([12, 64, 40])
  })

  it('refuses a header that claims a size its lump cannot hold, or too large, without reading it', async () => {
    for (const [width, height] of [
      [4096, 4096],
      [0xffffffff, 2],
      [0, 16],
      [8192, 8],
    ] as const) {
      const bytes = buildWad('WAD2', [{ name: 'floor', type: 0x44, data: concatBytes(miptexHeader({ name: 'floor', width, height }), new Uint8Array(64)) }])
      const { got, asked } = await read({ [A]: { bytes } }, ['floor'])
      expect(got.textures).toEqual([])
      expect(got.wads[0]!.unusable).toBe(1)
      for (const r of ranged(asked)) expect(r.length).toBeLessThanOrEqual(bytes.length)
    }
  })

  it('leaves out a lump that is outside the file, and one too short for a header', async () => {
    const bytes = buildWad('WAD2', [
      { ...textureEntry('WAD2', square('floor')), offset: 100_000 },
      { name: 'wall', type: 0x44, data: new Uint8Array(10) },
    ])
    const { got, asked } = await read({ [A]: { bytes } }, ['floor', 'wall'])
    expect(got.textures).toEqual([])
    expect(ranged(asked).map((r) => r.length)).toEqual([12, 64])
  })

  it('reads overlapping lumps, charging the budget for each', async () => {
    const data = textureLump(square('floor'))
    const bytes = buildWad('WAD2', [
      { name: 'floor', type: 0x44, data },
      { name: 'wall', type: 0x44, data: new Uint8Array(0), offset: 12, diskSize: data.length },
    ])
    const { got } = await read({ [A]: { bytes } }, ['floor', 'wall'])
    expect(got.textures).toHaveLength(2)
    expect(got.decodedBytes).toBe(2 * 1024)
  })

  it('stops at the decoded budget however many names alias one lump, and asks for no pixels past it', async () => {
    const data = textureLump(square('big', 5, 64))
    const bytes = buildWad(
      'WAD2',
      Array.from({ length: 100 }, (_, i) => ({ name: `a${i}`, type: 0x44, data: i === 0 ? data : new Uint8Array(0), offset: 12, diskSize: data.length })),
    )
    const budget = new TextureBudget(10 * 64 * 64 * 4)
    const { got } = await read({ [A]: { bytes } }, Array.from({ length: 100 }, (_, i) => `a${i}`), { budget })
    expect(got.textures).toHaveLength(10)
    expect(got.overBudget).toHaveLength(90)
    expect(got.decodedBytes).toBe(budget.limit)
  })

  it.each<[string, Uint8Array]>([
    ['a huge count', concatBytes(wadHeaderBytes('WAD2', 0x7fffffff, 12), new Uint8Array(64))],
    ['a count past the cap', concatBytes(wadHeaderBytes('WAD2', 70_000, 12), new Uint8Array(70_000 * 32))],
    ['a negative count', concatBytes(wadHeaderBytes('WAD2', -1, 12), new Uint8Array(64))],
    ['a directory outside the file', concatBytes(wadHeaderBytes('WAD2', 1, 9999), new Uint8Array(64))],
    ['a directory that does not fit', concatBytes(wadHeaderBytes('WAD2', 5, 12), new Uint8Array(64))],
    ['another magic', concatBytes(rawBytes('IWAD'), new Uint8Array(60))],
    ['fewer bytes than a header', rawBytes('WAD2')],
    ['nothing at all', new Uint8Array(0)],
  ])('gives up on a WAD with %s, and costs only its textures', async (_, bad) => {
    const { got, asked } = await read({ [A]: { bytes: bad }, [B]: { bytes: textureWad('WAD2', [square('floor', 4)]) } }, ['floor'])
    expect(states(got)).toEqual(['failed', 'read'])
    expect(firstPixel(got, 'floor')).toEqual([...madeUpRgb(4), 255])
    expect(asked.filter((a) => a.url === A).length).toBeLessThanOrEqual(2)
  })

  it('draws no WAD3 texture whose own palette is broken, and keeps the others', async () => {
    const short = new Uint8Array([0, 2, 1, 2, 3])
    const { got } = await read({ [A]: { bytes: textureWad('WAD3', [{ ...square('broken'), tail: short }, square('fine')]) } }, ['broken', 'fine'])
    expect(got.textures.map((t) => t.names[0])).toEqual(['fine'])
    expect(got.wads[0]).toMatchObject({ state: 'read', unusable: 1 })
  })
})

describe('answers that are not the range asked for', () => {
  const good = { bytes: textureWad('WAD2', [square('floor', 1)]) }
  const files = { [A]: { bytes: textureWad('WAD2', [square('floor', 200), square('other', 2)]) }, [B]: good }
  /** Tampers with the nth request for the first WAD. */
  const on = (nth: number, change: (r: Response) => Response | Promise<Response>): Tamper => {
    let seen = 0
    return (response, url) => (url === A && ++seen === nth ? change(response) : response)
  }
  const outcome = async (tamper: Tamper) => {
    const { got } = await read(files, ['floor'], { limits: { coalesceGap: 0 } }, tamper)
    return { states: states(got), floor: firstPixel(got, 'floor') }
  }
  const fromSecond = [...madeUpRgb(1), 255]

  for (const nth of [1, 2, 3, 4]) {
    it.each<[string, (r: Response) => Response | Promise<Response>]>([
      ['200 instead of 206', async (r) => reanswer(r, { status: 200, body: await r.arrayBuffer() })],
      ['a 416', (r) => reanswer(r, { status: 416 })],
      ['no Content-Range', (r) => reanswer(r, { headers: { 'content-range': null } })],
      ['another start', (r) => reanswer(r, { headers: { 'content-range': r.headers.get('content-range')!.replace(/^bytes (\d+)-/, (_, n) => `bytes ${Number(n) + 1}-`) } })],
      ['another end', (r) => reanswer(r, { headers: { 'content-range': r.headers.get('content-range')!.replace(/-(\d+)\//, (_, n) => `-${Number(n) - 1}/`) } })],
      ['fewer bytes than it says', async (r) => reanswer(r, { body: (await r.arrayBuffer()).slice(1) })],
      ['more bytes than it says', async (r) => reanswer(r, { body: new Uint8Array([...new Uint8Array(await r.arrayBuffer()), 0]) })],
      [
        'a broken stream',
        (r) =>
          reanswer(r, {
            body: new ReadableStream({
              pull(c) {
                c.error(new Error('C:/Users/someone/secret'))
              },
            }),
          }),
      ],
    ])(`aborts the WAD on ${'%s'} (request ${nth})`, async (_, change) => {
      expect(await outcome(on(nth, change))).toEqual({ states: ['failed', 'read'], floor: fromSecond })
    })
  }

  for (const nth of [2, 3, 4]) {
    it.each<[string, (r: Response) => Response]>([
      ['the ETag changes', (r) => reanswer(r, { headers: { etag: '"sha256:bb"' } })],
      ['the ETag goes away', (r) => reanswer(r, { headers: { etag: null } })],
      ['the file size changes', (r) => reanswer(r, { headers: { 'content-range': r.headers.get('content-range')!.replace(/\/(\d+)$/, (_, n) => `/${Number(n) + 4}`) } })],
    ])(`aborts the WAD when ${'%s'} before request ${nth}`, async (_, change) => {
      expect(await outcome(on(nth, change))).toEqual({ states: ['changed', 'read'], floor: fromSecond })
    })
  }

  it('aborts the WAD when an ETag appears that was not there at first', async () => {
    const bare = { [A]: { ...files[A], checksum: null }, [B]: good }
    const { got } = await read(bare, ['floor'], {}, on(2, (r) => reanswer(r, { headers: { etag: '"x"' } })))
    expect(states(got)).toEqual(['changed', 'read'])
  })

  it('reads a file whose record has no checksum, while no answer carries an ETag', async () => {
    const { got } = await read({ [A]: { ...files[A], checksum: null } }, ['floor'])
    expect(states(got)).toEqual(['read'])
  })

  it('gives the WAD up when the request itself fails', async () => {
    const { got } = await read({ [B]: good }, ['floor'], {}, undefined)
    const route = rawRoute({ [PAL]: palette, [B]: good })
    const failing = (async (url: string, init?: RequestInit) => {
      if (String(url) === A) throw new TypeError('network')
      return route.fetchImpl(url, init)
    }) as typeof fetch
    const both = await readMapWadTextures({ wads: [{ name: 'a.wad', url: A }, { name: 'b.wad', url: B }], paletteUrl: PAL }, ['floor'], { fetchImpl: failing })
    expect(states(both)).toEqual(['failed', 'read'])
    expect(states(got)).toEqual(['read'])
  })

  it('keeps no texture of a WAD that changed part way, even one whose bytes had arrived', async () => {
    const bytes = textureWad('WAD2', [square('floor', 200), square('filler', 0, 64), square('wall', 3)])
    let seen = 0
    const { got } = await read({ [A]: { bytes } }, ['floor', 'wall'], { limits: { coalesceGap: 0 } }, (r) => (++seen === 6 ? reanswer(r, { headers: { etag: '"new"' } }) : r))
    expect(states(got)).toEqual(['changed'])
    expect(got.textures).toEqual([])
    expect(got.decodedBytes).toBe(0)
  })
})

describe('the request and byte caps', () => {
  const specs = Array.from({ length: 20 }, (_, i) => square(`t${i}`, i, 32))
  const names = specs.map((s) => s.name)
  const files = { [A]: { bytes: textureWad('WAD2', specs) }, [B]: { bytes: textureWad('WAD2', [square('later')]) } }

  it('asks for no more requests than the cap, keeps what it read and says so', async () => {
    const { got, asked } = await read(files, [...names, 'later'], { limits: { coalesceGap: 0, requests: 25, concurrency: 1 } })
    expect(asked.length).toBeLessThanOrEqual(25)
    expect(states(got)).toEqual(['limit', 'limit'])
    expect(got.textures.length).toBeGreaterThan(0)
    expect(got.textures.length).toBeLessThan(20)
  })

  it('asks for no more bytes than the cap', async () => {
    const { got, asked } = await read(files, [...names, 'later'], { limits: { coalesceGap: 0, bytes: 8000 } })
    expect(asked.filter((a) => a.range).reduce((n, a) => n + rangeOf(a.range!).length, 0)).toBeLessThanOrEqual(8000)
    expect(states(got)[0], 'what still fits of the next WAD may be read').toBe('limit')
    expect(got.textures.length).toBeLessThan(20)
  })

  it('reads no more miptex headers of one WAD than the cap', async () => {
    const { got, asked } = await read(files, [...names, 'later'], { limits: { coalesceGap: 0, headersPerWad: 5 } })
    expect(got.textures.map((t) => t.names[0])).toEqual(['t0', 't1', 't2', 't3', 't4', 'later'])
    expect(states(got)).toEqual(['limit', 'read'])
    expect(ranged(asked).filter((r) => r.length === 40)).toHaveLength(5)
  })

  it('stops at its time limit, even when a request never answers', async () => {
    const hanging = ((_: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted'))))) as unknown as typeof fetch
    const started = Date.now()
    const got = await readMapWadTextures({ wads: [{ name: 'a.wad', url: A }, { name: 'b.wad', url: B }] }, ['floor'], { fetchImpl: hanging, totalMs: 40 })
    expect(states(got)).toEqual(['time', 'time'])
    expect(Date.now() - started).toBeLessThan(3000)
  })

  it('stops at its time limit even when a fetch ignores the signal', async () => {
    const deaf = (() => new Promise(() => {})) as unknown as typeof fetch
    const got = await readMapWadTextures({ wads: [{ name: 'a.wad', url: A }] }, ['floor'], { fetchImpl: deaf, totalMs: 40 })
    expect(states(got)).toEqual(['time'])
  })
})

// ------------------------------------------------------------------ a WAD's own sheet

describe('reading a whole WAD for its texture sheet', () => {
  const sheet = async (bytes: Uint8Array, extra: Partial<WadReadOptions> = {}, paletteUrl: string | undefined = PAL) => {
    const route = rawRoute({ [A]: { bytes }, [PAL]: palette })
    return { got: await readWadSheet({ wad: { name: 'a.wad', url: A }, paletteUrl }, { fetchImpl: route.fetchImpl, ...extra }), asked: route.asked }
  }

  it('lists every texture in directory order, with the name a map would use', async () => {
    const bytes = buildWad('WAD2', [
      textureEntry('WAD2', square('floor', 1)),
      { name: 'picture', type: 0x42, data: new Uint8Array(24) },
      textureEntry('WAD2', { ...square('', 2), headerName: 'from_header' }),
      textureEntry('WAD2', square('FLOOR', 3)),
      { name: 'bad', type: 0x44, data: new Uint8Array(10) },
      { ...textureEntry('WAD2', square('packed')), compression: 1 },
    ])
    const { got } = await sheet(bytes)
    expect(got).toMatchObject({ flavour: 'WAD2', state: 'read', palette: 'used', otherLumps: 2, omitted: 0 })
    expect(got.entries.map((e) => [e.name, e.width, e.duplicate, e.problem])).toEqual([
      ['floor', 16, false, null],
      ['from_header', 16, false, null],
      ['FLOOR', 16, true, null],
      ['bad', null, false, 'bad'],
    ])
    expect([...got.entries[2]!.pixels!.rgba.subarray(0, 4)]).toEqual([...madeUpRgb(3), 255])
    expect(got.decodedBytes).toBe(3 * 1024)
  })

  it('keeps the slot of a texture over the decoded budget, and of one past a read cap', async () => {
    const bytes = textureWad('WAD2', [square('a', 1), square('b', 2), square('c', 3)])
    const over = await sheet(bytes, { budget: new TextureBudget(2048) })
    expect(over.got.entries.map((e) => e.problem)).toEqual([null, null, 'over-budget'])
    const capped = await sheet(bytes, { limits: { requests: 2 } })
    expect(capped.got).toMatchObject({ state: 'limit' })
    expect(capped.got.entries.map((e) => [e.name, e.problem])).toEqual([
      ['a', 'not-read'],
      ['b', 'not-read'],
      ['c', 'not-read'],
    ])
  })

  it('reads headers and pixels batch by batch, so that a cap leaves the first textures their pictures', async () => {
    const bytes = textureWad('WAD2', Array.from({ length: 20 }, (_, i) => square(`t${i}`, i)))
    const { got } = await sheet(bytes, { limits: { coalesceGap: 0, requests: 22, concurrency: 1, batch: 5 } })
    expect(got.state).toBe('limit')
    expect(got.entries.slice(0, 5).every((e) => e.pixels !== null)).toBe(true)
    expect(got.entries.at(-1)!.problem).toBe('not-read')
  })

  it('gives the room of a texture that cannot be decoded to the ones after it', async () => {
    // Two WAD3 textures whose palette says 300 colours, then a good one; room for two textures.
    const broken = new Uint8Array(2 + 300 * 3)
    broken.set([300 & 255, 300 >> 8])
    const bytes = textureWad('WAD3', [{ ...square('bad_a'), tail: broken }, { ...square('bad_b'), tail: broken }, { ...square('good', 7), tail: wad3Tail({ 7: [1, 2, 3] }) }])
    for (const batch of [1, 256]) {
      const { got } = await sheet(bytes, { budget: new TextureBudget(2048), limits: { batch } })
      expect(got.entries.map((e) => e.problem)).toEqual(['bad', 'bad', null])
      expect(got.decodedBytes).toBe(1024)
    }
  })

  it('says how many textures lie past the header cap', async () => {
    const bytes = textureWad('WAD2', Array.from({ length: 12 }, (_, i) => square(`t${i}`)))
    const { got } = await sheet(bytes, { limits: { headersPerWad: 10 } })
    expect(got.entries).toHaveLength(10)
    expect(got.omitted).toBe(2)
  })

  it('uses the WAD3 palette, placeholders without a palette, and bleeds cut-outs', async () => {
    const three = await sheet(textureWad('WAD3', [{ ...square('a', 7), tail: wad3Tail({ 7: [9, 8, 7] }) }]))
    expect([...three.got.entries[0]!.pixels!.rgba.subarray(0, 3)]).toEqual([9, 8, 7])
    expect(three.asked.some((a) => a.url === PAL)).toBe(false)
    const bare = await sheet(textureWad('WAD2', [{ name: '{x', width: 16, height: 16, index: (x) => (x === 0 ? 100 : 255) }]), {}, '')
    expect(bare.got.palette).toBe('none')
    const t = bare.got.entries[0]!.pixels!
    expect([...t.rgba.subarray(4, 8)]).toEqual([...placeholderPalette('{x').rgb.subarray(300, 303), 0])
  })

  it('reports a bad WAD by its state, with no entries', async () => {
    const { got } = await sheet(rawBytes('not a wad at all'))
    expect(got).toMatchObject({ state: 'failed', entries: [], flavour: null })
  })
})

// ------------------------------------------------------------------ fuzz

describe('broken WADs, seeded', () => {
  let seed = 0x1b3
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed >>> 8) % n
  }

  it.each(['WAD2', 'WAD3'] as const)('never throws and stays inside its caps (%s, 300 cases)', async (kind) => {
    const whole = textureWad(kind, [square('floor'), square('{bars', 255), square('wall', 3, 32)])
    for (let n = 0; n < 300; n++) {
      let bytes = Uint8Array.from(whole)
      for (let flips = 1 + random(6); flips > 0; flips--) {
        // Mostly the header, the directory and the first lump header, where lengths live.
        const where = [random(12), bytes.length - 96 + random(96), 12 + random(40), random(bytes.length)][random(4)]!
        bytes[where] = [0, 0xff, 0x7f, random(256)][random(4)]!
      }
      if (random(5) === 0) bytes = bytes.subarray(0, random(bytes.length))
      const route = rawRoute({ [A]: { bytes }, [PAL]: palette })
      const options = { fetchImpl: route.fetchImpl, limits: { requests: 40 } }
      const map = await readMapWadTextures({ wads: [{ name: 'a.wad', url: A }], paletteUrl: PAL }, ['floor', '{bars', 'wall'], options)
      const sheet = await readWadSheet({ wad: { name: 'a.wad', url: A }, paletteUrl: PAL }, options)
      expect(route.asked.length).toBeLessThanOrEqual(80)
      for (const t of [...map.textures, ...sheet.entries.flatMap((e) => (e.pixels ? [e.pixels] : []))]) expect(t.rgba.length).toBe(t.width * t.height * 4)
    }
  })
})
