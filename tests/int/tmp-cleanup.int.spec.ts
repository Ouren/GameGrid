/**
 * A test run must leave no temporary folders behind, and must never remove another run's (tests/helpers/tmp.ts).
 * Each case starts a REAL nested vitest run with the project's own config, inside a sandbox that stands in for the
 * machine's temp folder, over a probe spec that makes folders and never removes them.
 */
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { systemTmp } from '../helpers/tmp'

let sandbox: string
/** A folder that looks like another run in progress: no run may touch it. */
const OTHER = 'gg-run-someone-else'

beforeAll(() => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-sandbox-'))
  fs.mkdirSync(path.join(sandbox, OTHER, 'gg-theirs'), { recursive: true })
  fs.writeFileSync(path.join(sandbox, OTHER, 'gg-theirs', 'keep.txt'), 'not yours')
})
afterAll(() => {
  fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

function nestedRun(mode: 'pass' | 'fail', keep: boolean) {
  const env: Record<string, string | undefined> = { ...process.env, TEMP: sandbox, TMP: sandbox, TMPDIR: sandbox, GG_TMP_PROBE: mode, GG_KEEP_TMP: keep ? '1' : '' }
  // A separate run: it must not inherit this one's folders or this worker's identity.
  for (const name of Object.keys(env)) if (name === 'GG_RUN_TMP' || name === 'GG_SYSTEM_TMP' || name.startsWith('VITEST')) delete env[name]
  const r = spawnSync(process.execPath, [path.resolve('node_modules/vitest/vitest.mjs'), 'run', '--config', './vitest.config.mts', 'tests/int/tmp-probe'], {
    env: env as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: 150_000,
  })
  const out = `${r.stdout}\n${r.stderr}`
  const line = /PROBE (\{.*\})/.exec(out)
  expect(line, `the probe ran:\n${out.slice(-2000)}`).not.toBeNull()
  return { status: r.status, out, probe: JSON.parse(line![1]!) as { run: string; tmpdir: string; system: string; made: string[] } }
}

const ggEntries = () => fs.readdirSync(sandbox).filter((n) => n.startsWith('gg-')).sort()
const same = (a: string, b: string) => fs.realpathSync.native(a).toLowerCase() === fs.realpathSync.native(b).toLowerCase()

describe('temporary folders of a test run', () => {
  it('inside this very run, temp folders land in the run folder', () => {
    expect(path.basename(process.env.GG_RUN_TMP!)).toMatch(/^gg-run-/)
    expect(same(os.tmpdir(), process.env.GG_RUN_TMP!)).toBe(true)
    expect(same(path.dirname(process.env.GG_RUN_TMP!), systemTmp())).toBe(true)
  })

  it('a passing run leaves no gg-* folder behind, and leaves another run alone', () => {
    const { status, out, probe } = nestedRun('pass', false)
    expect(status, out.slice(-1500)).toBe(0)
    // The folders really were made, inside a folder of that run.
    expect(path.basename(probe.run)).toMatch(/^gg-run-/)
    for (const dir of probe.made) expect(dir.toLowerCase().startsWith(probe.run.toLowerCase()), dir).toBe(true)
    for (const dir of probe.made) expect(fs.existsSync(dir), `${dir} is gone`).toBe(false)
    expect(ggEntries()).toEqual([OTHER])
    expect(fs.readFileSync(path.join(sandbox, OTHER, 'gg-theirs', 'keep.txt'), 'utf8')).toBe('not yours')
  }, 180_000)

  it('GG_KEEP_TMP=1 does not keep anything when everything passed', () => {
    expect(nestedRun('pass', true).status).toBe(0)
    expect(ggEntries()).toEqual([OTHER])
  }, 180_000)

  it('a failing run is cleaned up too, unless GG_KEEP_TMP=1', () => {
    expect(nestedRun('fail', false).status).not.toBe(0)
    expect(ggEntries()).toEqual([OTHER])
  }, 180_000)

  it('a failing run with GG_KEEP_TMP=1 keeps its folder and says where it is', () => {
    const { status, out, probe } = nestedRun('fail', true)
    expect(status).not.toBe(0)
    expect(out).toContain('GG_KEEP_TMP=1: kept')
    for (const dir of probe.made) expect(fs.existsSync(dir), `${dir} is kept`).toBe(true)
    expect(ggEntries()).toEqual([path.basename(probe.run), OTHER].sort())
  }, 180_000)
})
