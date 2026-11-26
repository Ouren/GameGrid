/**
 * Real-project check of the Quake .map reader. Skips unless GG_REAL_QUAKE is a folder.
 *
 * THE OWNER'S RULE: READ ONLY. This test only reads. It snapshots the tree before and asserts it is
 * unchanged after (tests/helpers/readOnlyGuard.ts), never runs git there and writes nothing. No file
 * content, file name or path is printed or stored: only counts and digit-masked parser reasons.
 *
 * Every file named *.map is looked at (links are not followed; node_modules, .git and .godot are
 * skipped), except the source maps of code files, which are only counted. Only a bounded head is read
 * unless that head sniffs as a Quake map. The walk is in tests/helpers/realQuakeScan.ts.
 */
import fs from 'node:fs'
import path from 'node:path'

import { describe, it } from 'vitest'

import { expectCheckedRun, readOnlyRun, scanMaps } from '../helpers/realQuakeScan'

const REAL = process.env.GG_REAL_QUAKE
const isFolder = (p: string | undefined): boolean => {
  if (!p) return false
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

describe.skipIf(!isFolder(REAL))('real Quake maps (read-only)', () => {
  it(
    'parses every file that sniffs as a map, without changing the folder',
    () => {
      const root = path.resolve(REAL!)
      const report = readOnlyRun(root, () => scanMaps(root))

      console.log(JSON.stringify(report, null, 1))

      expectCheckedRun(report)
    },
    10 * 60_000,
  )
})
