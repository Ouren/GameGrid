/**
 * Persistent first-run Setup Wizard completion marker stored in Electron's userData directory
 * (`<userData>/setup-state.json`). Kept under `src/storage/` to honor the repo's fs boundary.
 */
import fs from 'node:fs'
import path from 'node:path'

import { readJsonFile, resolveUserDataDir, userDataPath, writeJsonFile } from './userDataFiles'

export { resolveUserDataDir }
export const SETUP_STATE_FILE = 'setup-state.json'

export interface SetupState {
  version: 1
  completed: boolean
  skipped?: boolean
  reason?: 'wizard' | 'skipped' | 'existing-workspace'
  createdAt?: string
  completedAt?: string
}

/** Absolute path to `<userData>/setup-state.json`, or `''` when userData is unset. */
export function setupStatePath(userDataDir?: string): string {
  return userDataPath(SETUP_STATE_FILE, userDataDir)
}

/** True when a SQLite workspace database already exists in `userDataDir`. */
export function workspaceHasDatabase(userDataDir?: string): boolean {
  const dir = resolveUserDataDir(userDataDir)
  return dir ? fs.existsSync(path.join(dir, 'gamegrid.db')) : false
}

/** Reads `<userData>/setup-state.json`, returning `null` if absent or malformed. */
export function readSetupState(userDataDir?: string): SetupState | null {
  const raw = readJsonFile(setupStatePath(userDataDir))
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  if (obj.version !== 1 || typeof obj.completed !== 'boolean') return null
  const out: SetupState = { version: 1, completed: obj.completed }
  if (typeof obj.skipped === 'boolean') out.skipped = obj.skipped
  if (obj.reason === 'wizard' || obj.reason === 'skipped' || obj.reason === 'existing-workspace') out.reason = obj.reason
  if (typeof obj.createdAt === 'string') out.createdAt = obj.createdAt
  if (typeof obj.completedAt === 'string') out.completedAt = obj.completedAt
  return out
}

/** Atomically writes `<userData>/setup-state.json`. Returns `false` if userData is unset or the write fails. */
export function writeSetupState(state: SetupState, userDataDir?: string): boolean {
  const file = setupStatePath(userDataDir)
  if (!file) return false
  return writeJsonFile(file, state)
}

/** Marks the first-run setup wizard as completed or skipped. */
export function markSetupCompleted(opts?: {
  skipped?: boolean
  reason?: 'wizard' | 'skipped' | 'existing-workspace'
  userDataDir?: string
}): { written: boolean; state: SetupState } {
  const prev = readSetupState(opts?.userDataDir)
  const skipped = Boolean(opts?.skipped)
  const state: SetupState = {
    version: 1,
    completed: true,
    skipped,
    reason: opts?.reason ?? (skipped ? 'skipped' : 'wizard'),
    ...(prev?.createdAt ? { createdAt: prev.createdAt } : {}),
    completedAt: new Date().toISOString(),
  }
  return { written: writeSetupState(state, opts?.userDataDir), state }
}
