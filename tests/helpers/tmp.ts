/**
 * Temporary folders of a test run. The global setup of vitest and of Playwright (this file's default export) makes ONE
 * folder per run, <temp>/gg-run-<id>, and points TEMP, TMP and TMPDIR at it before any worker starts. So every
 * os.tmpdir() inside the run lands in that folder: fixtures, test databases, caches, the packaged app's userData, and
 * whatever a helper added tomorrow creates. Nothing has to remember to register it.
 *
 * The returned teardown removes that one folder and nothing else, so a run can never delete another run's files.
 * With GG_KEEP_TMP=1 the folder is kept when a test failed (tmpReporter.ts leaves a marker), and its path is printed.
 *
 * Files that must OUTLIVE a run (reports of the opt-in real-repository tests) go to systemTmp().
 */
import fs from 'fs'
import os from 'os'
import path from 'path'

const TEMP_VARS = ['TEMP', 'TMP', 'TMPDIR'] as const

/** The machine's temp folder, also from inside a run. */
export const systemTmp = (): string => process.env.GG_SYSTEM_TMP || os.tmpdir()

/** The marker that says a test of this run failed. */
export const failedMarker = (runDir: string): string => path.join(runDir, '.a-test-failed')

export function markRunFailed(): void {
  const runDir = process.env.GG_RUN_TMP
  if (runDir && fs.existsSync(runDir)) fs.writeFileSync(failedMarker(runDir), '')
}

export interface TestRun {
  dir: string
  /** Removes this run's folder (unless it is to be kept) and restores the environment. */
  end(): void
}

export function beginTestRun(): TestRun {
  const before = new Map([...TEMP_VARS, 'GG_RUN_TMP', 'GG_SYSTEM_TMP'].map((name) => [name, process.env[name]]))
  const parent = os.tmpdir() // for a run started inside another run, that run's folder
  const dir = fs.mkdtempSync(path.join(parent, `gg-run-${process.pid.toString(36)}${Date.now().toString(36)}-`))
  process.env.GG_SYSTEM_TMP ||= parent
  process.env.GG_RUN_TMP = dir
  for (const name of TEMP_VARS) process.env[name] = dir
  return {
    dir,
    end() {
      for (const [name, value] of before) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      const failed = fs.existsSync(failedMarker(dir))
      if (failed && process.env.GG_KEEP_TMP === '1') {
        console.log(`[tmp] a test failed and GG_KEEP_TMP=1: kept ${dir}`)
        return
      }
      try {
        // Windows can hold a database or a log for a moment after the process that used it has gone.
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
      } catch (e) {
        console.warn(`[tmp] could not remove ${dir}: ${(e as Error).message}`)
      }
    },
  }
}

/** Global setup for both runners; the function it returns is the global teardown. */
export default function globalSetup(): () => void {
  const run = beginTestRun()
  return () => run.end()
}
