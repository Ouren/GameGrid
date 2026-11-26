/**
 * The walk behind tests/int/real-quake.int.spec.ts, apart so that it can be tested on generated
 * folders. READ ONLY, and nothing it returns or throws holds a file name, a path or file content.
 */
import fs from 'node:fs'
import path from 'node:path'

import { expect } from 'vitest'

import { EngineParseError } from '@/engine/errors'
import { buildGeometry, drawThumbnail, mapStructure, parseMap, sniffMap, thumbnailHidden, type ThumbnailStatus } from '@/engine/quake'
import type { BrushDropReason, QuakeGeometry } from '@/engine/quake/geometryTypes'
import { QUAKE_LIMITS } from '@/engine/quake/limits'
import { isCodeFile } from '@/lib/codeFiles'

import { assertUnchanged, snapshotTree } from './readOnlyGuard'

const SKIP_DIRS = new Set(['node_modules', '.git', '.godot'])
const MAP_SUFFIX = '.map'

/**
 * Every file named *.map, links not followed. The source map of a code file can embed source code,
 * so it is skipped by name, before anything is read (docs/engines/quake.md §1.0).
 */
function findMaps(root: string): { files: string[]; skippedCodeMaps: number; unreadableFolders: number } {
  const files: string[] = []
  let skippedCodeMaps = 0
  let unreadableFolders = 0
  const todo = [root]
  while (todo.length) {
    const dir = todo.pop()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      unreadableFolders++
      continue
    }
    for (const e of entries) {
      // A link is neither a file nor a folder here, so it is never followed.
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name.toLowerCase())) todo.push(path.join(dir, e.name))
      } else if (e.isFile() && e.name.toLowerCase().endsWith(MAP_SUFFIX)) {
        if (isCodeFile(e.name.slice(0, -MAP_SUFFIX.length))) skippedCodeMaps++
        else files.push(path.join(dir, e.name))
      }
    }
  }
  return { files, skippedCodeMaps, unreadableFolders }
}

function readHead(file: string): Uint8Array {
  const fd = fs.openSync(file, 'r')
  try {
    const head = new Uint8Array(QUAKE_LIMITS.sniffBytes)
    let length = 0
    while (length < head.length) {
      const n = fs.readSync(fd, head, length, head.length - length, length)
      if (n === 0) break
      length += n
    }
    return head.subarray(0, length)
  } finally {
    fs.closeSync(fd)
  }
}

const bump = (m: Map<string, number>, k: string, by = 1) => m.set(k, (m.get(k) ?? 0) + by)
const table = (m: Map<string, number>) => Object.fromEntries([...m.entries()].sort((a, b) => b[1] - a[1]))
/** Content-free error key: parser reasons keep their text (digits masked), anything else collapses. */
const errorKey = (e: unknown): string => (e instanceof EngineParseError ? e.reason.replace(/\d+/g, 'N').slice(0, 80) : 'non-parser error')

/** Sums over every built map. Fixed keys and numbers only. */
function geometryTotals() {
  return {
    polygons: 0,
    vertices: 0,
    triangles: 0,
    batches: 0,
    droppedBrushes: { 'non-finite': 0, collinear: 0, 'out-of-bounds': 0, open: 0, 'too-few-faces': 0 } satisfies Record<BrushDropReason, number>,
    // The scan sets no `stop`, so a result is never partial because of time.
    partialResults: { work: 0, vertices: 0 } satisfies Record<Exclude<NonNullable<QuakeGeometry['partial']>, 'time'>, number>,
    maxWorkUsed: 0,
    buildMs: 0,
    approximateUvFaces: 0,
    badTexturingFaces: 0,
  }
}

function addGeometry(totals: ReturnType<typeof geometryTotals>, g: QuakeGeometry, ms: number): void {
  totals.polygons += g.polygons
  totals.vertices += g.positions.length / 3
  totals.triangles += g.indices.length / 3
  totals.batches += g.batches.length
  for (const reason of Object.keys(totals.droppedBrushes) as BrushDropReason[]) totals.droppedBrushes[reason] += g.droppedBrushes[reason]
  if (g.partial !== null && g.partial !== 'time') totals.partialResults[g.partial]++
  totals.maxWorkUsed = Math.max(totals.maxWorkUsed, g.workUsed)
  totals.buildMs += ms
  totals.approximateUvFaces += g.approximateUvFaces
  totals.badTexturingFaces += g.badTexturingFaces
}

/** The thumbnail of every built map: fixed keys and numbers only. */
function thumbnailTotals() {
  return { statuses: { drawn: 0, 'nothing-to-draw': 0, budget: 0, error: 0 } satisfies Record<ThumbnailStatus, number>, maxPixelTests: 0, maxDrawMs: 0 }
}

/** Counts only. `readers` is replaced by the harness tests. */
export function scanMaps(root: string, readers: { sniffMap: typeof sniffMap; parseMap: typeof parseMap; buildGeometry?: typeof buildGeometry } = { sniffMap, parseMap }) {
  const build = readers.buildGeometry ?? buildGeometry
  const geometry = geometryTotals()
  const thumbnails = thumbnailTotals()
  const sniffed = new Map<string, number>()
  const dialects = new Map<string, number>()
  const warnings = new Map<string, number>()
  const failures = new Map<string, number>()
  const totals = { entities: 0, brushes: 0, faces: 0, patches: 0, brushPrimitives: 0 }
  let unreadableFiles = 0
  let tooLarge = 0
  let parsed = 0

  const { files, skippedCodeMaps, unreadableFolders } = findMaps(root)
  for (const file of files) {
    let bytes: Uint8Array
    try {
      const kind = readers.sniffMap(readHead(file))
      bump(sniffed, kind)
      if (kind !== 'quake-map') continue
      if (fs.statSync(file).size > QUAKE_LIMITS.mapBytes) {
        tooLarge++
        continue
      }
      bytes = fs.readFileSync(file)
    } catch {
      // File system messages hold paths: count only.
      unreadableFiles++
      continue
    }
    try {
      const map = readers.parseMap(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
      const structure = mapStructure(map)
      parsed++
      totals.entities += map.entities.length
      totals.brushes += map.brushCount
      totals.faces += map.faceCount
      totals.patches += map.patchCount
      totals.brushPrimitives += map.primitiveCount
      bump(dialects, map.dialect)
      for (const w of map.warnings) bump(warnings, w.kind, w.count)
      try {
        const started = performance.now()
        const built = build(map, structure)
        addGeometry(geometry, built, performance.now() - started)
        const drawStarted = performance.now()
        const picture = drawThumbnail(built, { hiddenEntities: thumbnailHidden(map, structure) })
        thumbnails.maxDrawMs = Math.max(thumbnails.maxDrawMs, Math.round(performance.now() - drawStarted))
        thumbnails.statuses[picture.status]++
        thumbnails.maxPixelTests = Math.max(thumbnails.maxPixelTests, picture.pixelTests)
      } catch {
        // The builder must never throw. Its message is not kept.
        bump(failures, 'geometry builder threw')
      }
    } catch (e) {
      bump(failures, errorKey(e))
    }
  }

  return {
    mapNamedFiles: files.length,
    skippedCodeMaps,
    sniffedAs: table(sniffed),
    parsed,
    tooLarge,
    unreadableFiles,
    unreadableFolders,
    totals,
    dialects: table(dialects),
    warnings: table(warnings),
    parseFailures: table(failures),
    geometry: { ...geometry, buildMs: Math.round(geometry.buildMs) },
    thumbnails,
  }
}

export type RealQuakeReport = ReturnType<typeof scanMaps>

/** No parse may fail, and the run must really have checked something. */
export function expectCheckedRun(report: RealQuakeReport): void {
  expect(report.parseFailures).toEqual({})
  expect(report.unreadableFiles, 'unreadable files').toBe(0)
  expect(report.mapNamedFiles, 'map files found').toBeGreaterThan(0)
  expect(report.parsed, 'maps parsed').toBeGreaterThan(0)
  expect(report.totals.faces, 'faces read').toBeGreaterThan(0)
}

/**
 * Runs `body` between a snapshot of the tree and a check that it is unchanged. The shared guard's
 * messages, and file system errors, hold paths and file names, so every error is replaced by a fixed
 * one with no cause.
 */
export function readOnlyRun<T>(root: string, body: () => T, guard = { snapshotTree, assertUnchanged }): T {
  let before: ReturnType<typeof snapshotTree>
  try {
    before = guard.snapshotTree(root)
  } catch {
    throw new Error('read-only check failed: could not snapshot the folder')
  }
  try {
    return body()
  } catch {
    throw new Error('the scan failed (details withheld: they can hold paths)')
  } finally {
    // Checked even when the scan fails. A failed check replaces the scan's error.
    try {
      guard.assertUnchanged(root, before)
    } catch (e) {
      const count = /(\d+) difference\(s\)/.exec(e instanceof Error ? e.message : '')?.[1]
      throw new Error(count ? `read-only check failed: ${count} difference(s)` : 'read-only check failed')
    }
  }
}
