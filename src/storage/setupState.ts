/**
 * Persistent first-run Setup Wizard completion marker stored in Electron's userData directory
 * (`<userData>/setup-state.json`). Kept under `src/storage/` to honor the repo's fs boundary.
 */
import fs from 'node:fs'
import path from 'node:path'

export const SETUP_STATE_FILE = 'setup-state.json'

export interface SetupState {
  version: 1
  completed: boolean
  skipped?: boolean
  reason?: 'wizard' | 'skipped' | 'existing-workspace'
  createdAt?: string
  completedAt?: string
}

/** Resolves the workspace userData directory, if configured. */
export function resolveUserDataDir(userDataDir?: string): string {
  const raw = userDataDir ?? process.env.GG_USER_DATA_DIR ?? process.env.GG_USER_DATA ?? ''
  const trimmed = raw.trim()
  return trimmed ? path.resolve(trimmed) : ''
}

/** Absolute path to `<userData>/setup-state.json`, or `''` when userData is unset. */
export function setupStatePath(userDataDir?: string): string {
  const dir = resolveUserDataDir(userDataDir)
  return dir ? path.join(dir, SETUP_STATE_FILE) : ''
}

/** True when a SQLite workspace database already exists in `userDataDir`. */
export function workspaceHasDatabase(userDataDir?: string): boolean {
  const dir = resolveUserDataDir(userDataDir)
  return dir ? fs.existsSync(path.join(dir, 'gamegrid.db')) : false
}

/** Reads `<userData>/setup-state.json`, returning `null` if absent or malformed. */
export function readSetupState(userDataDir?: string): SetupState | null {
  const file = setupStatePath(userDataDir)
  if (!file || !fs.existsSync(file)) return null
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const obj = raw as Record<string, unknown>
    if (obj.version !== 1 || typeof obj.completed !== 'boolean') return null
    const out: SetupState = { version: 1, completed: obj.completed }
    if (typeof obj.skipped === 'boolean') out.skipped = obj.skipped
    if (obj.reason === 'wizard' || obj.reason === 'skipped' || obj.reason === 'existing-workspace') out.reason = obj.reason
    if (typeof obj.createdAt === 'string') out.createdAt = obj.createdAt
    if (typeof obj.completedAt === 'string') out.completedAt = obj.completedAt
    return out
  } catch {
    return null
  }
}

/** Atomically writes `<userData>/setup-state.json`. Returns `false` if userData is unset or the write fails. */
export function writeSetupState(state: SetupState, userDataDir?: string): boolean {
  const file = setupStatePath(userDataDir)
  if (!file) return false
  const dir = path.dirname(file)
  const tmp = path.join(dir, `${SETUP_STATE_FILE}.${process.pid}.tmp`)
  const payload = `${JSON.stringify(state, null, 2)}\n`
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(tmp, payload, 'utf8')
    try {
      fs.renameSync(tmp, file)
    } catch {
      fs.writeFileSync(file, payload, 'utf8')
    }
    return true
  } catch {
    return false
  } finally {
    try {
      if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true })
    } catch {
      // ignore temp cleanup errors
    }
  }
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
