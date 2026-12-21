/**
 * Shared `userData` path resolution and crash-safe atomic file persistence for `src/storage/*`.
 * Pure `node:fs` / `node:path` / `node:crypto` — zero native addons, safe in headless `dist-cli/`.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/** Resolves the workspace `userData` directory, if configured. */
export function resolveUserDataDir(userDataDir?: string): string {
  const raw = userDataDir ?? process.env.GG_USER_DATA_DIR ?? process.env.GG_USER_DATA ?? ''
  const trimmed = raw.trim()
  return trimmed ? path.resolve(trimmed) : ''
}

/** Absolute path to `<userData>/<fileName>`, or `''` when `userData` is unset. */
export function userDataPath(fileName: string, userDataDir?: string): string {
  const dir = resolveUserDataDir(userDataDir)
  return dir ? path.join(dir, fileName) : ''
}

/**
 * Atomically writes bytes or UTF-8 text via a unique PID + timestamp + random-nonce temp file,
 * falling back to direct write if `renameSync` fails (e.g. Windows antivirus/file locks), and
 * always cleaning up the temp file.
 */
export function atomicWriteFile(file: string, data: string | Uint8Array, opts?: { mode?: number }): boolean {
  const dir = path.dirname(file)
  const nonce = randomBytes(6).toString('hex')
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.${nonce}.tmp`)
  const writeOpts =
    typeof data === 'string'
      ? opts?.mode !== undefined
        ? { encoding: 'utf8' as const, mode: opts.mode }
        : 'utf8'
      : opts?.mode !== undefined
        ? { mode: opts.mode }
        : undefined
  try {
    fs.mkdirSync(dir, { recursive: true })
    if (writeOpts !== undefined) fs.writeFileSync(tmp, data, writeOpts)
    else fs.writeFileSync(tmp, data)
    try {
      fs.renameSync(tmp, file)
    } catch {
      if (writeOpts !== undefined) fs.writeFileSync(file, data, writeOpts)
      else fs.writeFileSync(file, data)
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

/** Reads and parses a JSON file, returning `null` if absent or malformed. */
export function readJsonFile(file: string): unknown | null {
  if (!file || !fs.existsSync(file)) return null
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
  } catch {
    return null
  }
}

/** Serializes JSON once and writes it atomically via `atomicWriteFile`. */
export function writeJsonFile(file: string, value: unknown, opts?: { mode?: number; pretty?: boolean }): boolean {
  const payload = opts?.pretty === false ? `${JSON.stringify(value)}\n` : `${JSON.stringify(value, null, 2)}\n`
  return atomicWriteFile(file, payload, opts?.mode !== undefined ? { mode: opts.mode } : undefined)
}
