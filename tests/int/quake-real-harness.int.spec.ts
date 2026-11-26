/**
 * Tests the walk and the guard of real-quake.int.spec.ts on folders generated in the OS temp folder.
 * It never looks at GG_REAL_QUAKE.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildGeometry, parseMap, sniffMap } from '@/engine/quake'

import { mapText, simpleMap, worldspawn } from '../helpers/fixturesQuake'
import { assertUnchanged, snapshotTree } from '../helpers/readOnlyGuard'
import { expectCheckedRun, readOnlyRun, scanMaps } from '../helpers/realQuakeScan'

const made: string[] = []
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function folder(files: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-quake-harness-'))
  made.push(dir)
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text)
  return dir
}

/** The error `fn` throws. */
function thrown(fn: () => unknown): Error {
  try {
    fn()
  } catch (e) {
    return e as Error
  }
  throw new Error('expected an error')
}

describe('real-project walk', () => {
  it('passes on a folder with a good map', () => {
    const report = scanMaps(folder({ 'a.map': simpleMap() }))
    expect(report).toMatchObject({ mapNamedFiles: 1, parsed: 1, unreadableFiles: 0 })
    expectCheckedRun(report)
  })

  it('adds up the geometry of every map, as numbers only', () => {
    // simpleMap has two box brushes.
    const report = scanMaps(folder({ 'SECRET_ONE.map': simpleMap(), 'SECRET_TWO.map': simpleMap('standard') }))
    const { buildMs, maxWorkUsed, ...counts } = report.geometry
    expect(counts).toEqual({
      polygons: 24,
      vertices: 96,
      triangles: 48,
      // Per map: wall as normal and door as moving.
      batches: 4,
      droppedBrushes: { 'non-finite': 0, collinear: 0, 'out-of-bounds': 0, open: 0, 'too-few-faces': 0 },
      partialResults: { work: 0, vertices: 0 },
      approximateUvFaces: 12,
      badTexturingFaces: 0,
    })
    // The larger of the two maps' work, not their sum.
    const one = scanMaps(folder({ 'a.map': simpleMap() })).geometry.maxWorkUsed
    expect(one).toBeGreaterThan(0)
    expect(maxWorkUsed).toBe(one)
    expect(buildMs).toBeGreaterThanOrEqual(0)
    // No file name, texture name, classname or key value.
    expect(JSON.stringify(report)).not.toMatch(/SECRET|wall|door|func_|Test Room|one\.wad/)
  })

  it('counts dropped brushes and partial results', () => {
    const open = '{\n( 0 0 0 ) ( 0 1 0 ) ( 1 0 0 ) t 0 0 0 1 1\n}'
    const dropped = scanMaps(folder({ 'a.map': mapText([worldspawn([open])]) }))
    expect(dropped.geometry).toMatchObject({ polygons: 0, droppedBrushes: { open: 1 } })
    const limited = scanMaps(folder({ 'a.map': simpleMap() }), { sniffMap, parseMap, buildGeometry: (map, structure) => buildGeometry(map, structure, { workBudget: 0 }) })
    expect(limited.geometry.partialResults).toEqual({ work: 1, vertices: 0 })
  })

  it('fails the run, without the message, when the geometry builder throws', () => {
    const throwing = (): never => {
      throw new Error('SECRET_TEXTURE')
    }
    const report = scanMaps(folder({ 'a.map': simpleMap() }), { sniffMap, parseMap, buildGeometry: throwing })
    expect(report.parseFailures).toEqual({ 'geometry builder threw': 1 })
    expect(JSON.stringify(report)).not.toContain('SECRET')
    expect(() => expectCheckedRun(report)).toThrow()
  })

  it('skips the source map of a code file before reading it', () => {
    const heads: number[] = []
    const spy = (head: Uint8Array) => {
      heads.push(head.length)
      return sniffMap(head)
    }
    const report = scanMaps(folder({ 'a.map': simpleMap(), 'app.min.js.map': '{"version":3}', 'x.TS.MAP': '{}' }), { sniffMap: spy, parseMap })
    expect(report).toMatchObject({ mapNamedFiles: 1, skippedCodeMaps: 2, sniffedAs: { 'quake-map': 1 } })
    expect(heads).toHaveLength(1)
  })

  it.each<[string, () => ReturnType<typeof scanMaps>]>([
    ['finds no map file', () => scanMaps(folder({ 'notes.txt': 'x' }))],
    ['parses nothing because every map is refused by the sniffer', () => scanMaps(folder({ 'a.map': simpleMap() }), { sniffMap: () => 'not-map', parseMap })],
    [
      'cannot read a file',
      () => {
        let calls = 0
        const failsOnce = (head: Uint8Array) => {
          if (calls++ === 0) throw new Error('unreadable')
          return sniffMap(head)
        }
        return scanMaps(folder({ 'a.map': simpleMap(), 'b.map': simpleMap() }), { sniffMap: failsOnce, parseMap })
      },
    ],
    ['reads no face', () => scanMaps(folder({ 'a.map': '{\n"classname" "worldspawn"\n}\n' }))],
  ])('fails a run that %s', (_name, scan) => {
    const report = scan()
    expect(() => expectCheckedRun(report)).toThrow()
  })
})

describe('read-only guard around the walk', () => {
  const SECRET = 'SECRET_LEVEL_NAME'
  const isContentFree = (error: Error, root: string) => {
    const shown = `${error.message}\n${error.stack}`
    expect(shown).not.toContain(SECRET)
    expect(shown).not.toContain(path.basename(root))
    expect(error.cause).toBeUndefined()
  }

  it('returns the result when nothing changed', () => {
    expect(readOnlyRun(folder({ 'a.map': simpleMap() }), () => 7)).toBe(7)
  })

  it('reports an outside change by count only', () => {
    const root = folder()
    const error = thrown(() => readOnlyRun(root, () => fs.writeFileSync(path.join(root, `${SECRET}.autosave`), 'x')))
    expect(error.message).toBe('read-only check failed: 1 difference(s)')
    isContentFree(error, root)
  })

  it('still checks the folder when the scan throws', () => {
    const root = folder()
    const error = thrown(() =>
      readOnlyRun(root, () => {
        fs.writeFileSync(path.join(root, `${SECRET}.autosave`), 'x')
        throw new Error(`ENOENT ${path.join(root, SECRET)}`)
      }),
    )
    expect(error.message).toBe('read-only check failed: 1 difference(s)')
    isContentFree(error, root)
  })

  it('hides the message of a scan error', () => {
    const root = folder()
    const error = thrown(() =>
      readOnlyRun(root, () => {
        throw new Error(`ENOENT ${path.join(root, SECRET)}`)
      }),
    )
    isContentFree(error, root)
  })

  it.each(['snapshotTree', 'assertUnchanged'] as const)('hides the message of a file system error in %s', (step) => {
    const root = folder()
    const fail = (): never => {
      throw new Error(`EPERM: lstat '${path.join(root, SECRET)}'`)
    }
    const error = thrown(() => readOnlyRun(root, () => 1, { snapshotTree, assertUnchanged, [step]: fail }))
    expect(error.message).toMatch(/^read-only check failed/)
    isContentFree(error, root)
  })
})
