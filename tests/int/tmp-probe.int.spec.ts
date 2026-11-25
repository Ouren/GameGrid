/**
 * The "careless test" that tmp-cleanup.int.spec.ts runs in a nested vitest run: it makes temporary folders the ways
 * the suite does and never removes them. It does nothing in a normal run (GG_TMP_PROBE is unset).
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, expect, it } from 'vitest'

import { makeEnv } from '../helpers/indexMatchesDisk'
import { systemTmp } from '../helpers/tmp'

const mode = process.env.GG_TMP_PROBE

describe.runIf(Boolean(mode))('temp-folder probe', () => {
  it('leaves folders behind', () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-probe-plain-'))
    fs.writeFileSync(path.join(plain, 'left.txt'), 'x')
    const env = makeEnv('probe') // a shared helper; env.cleanup() is deliberately not called
    console.log(`PROBE ${JSON.stringify({ run: process.env.GG_RUN_TMP, tmpdir: os.tmpdir(), system: systemTmp(), made: [plain, env.root] })}`)
    expect(mode, 'asked to fail').not.toBe('fail')
  })
})
