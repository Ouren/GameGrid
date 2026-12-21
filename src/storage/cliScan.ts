/**
 * Read-only filesystem scanner and bounded file readers for the headless `gamegrid-cli`.
 * All `node:fs` access for `src/cli/*` lives strictly in this module to honor the repo's fs boundary.
 */
import fs from 'node:fs'
import path from 'node:path'

export const DEFAULT_MAX_FILES = 20_000

export const DEFAULT_IGNORE_DIRS: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
  '.godot',
  'Library',
  'Temp',
  'Obj',
  'Intermediate',
  'Saved',
  'DerivedDataCache',
])

export interface CliScannedFile {
  /** Root-relative POSIX path (`/` separators). */
  relPath: string
  /** File basename. */
  name: string
  /** Lowercase extension without leading dot, or empty string. */
  ext: string
  size: number
  mtimeMs: number
  absPath: string
}

export interface CliScanOptions {
  maxFiles?: number
  ignoreDirs?: ReadonlySet<string>
}

export interface CliScanResult {
  rootReal: string
  files: CliScannedFile[]
  /** Root-relative POSIX directory paths discovered during traversal (includes empty dirs). */
  dirs: string[]
  truncated: boolean
  skippedSymlinks: number
  unreadableDirs: number
}

function isInsideRoot(rootReal: string, targetReal: string): boolean {
  const rel = path.relative(rootReal, targetReal)
  if (rel === '') return true
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

function extOf(name: string): string {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return ''
  return name.slice(dot + 1).toLowerCase()
}

/**
 * Recursively walks `rootDir` read-only, skipping engine build/cache directories and symlinks
 * that escape `rootDir` or create directory cycles. Stops after `maxFiles` (default 20,000).
 */
export function scanFolderForCli(rootDir: string, opts: CliScanOptions = {}): CliScanResult {
  const maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES
  const ignoreDirs = opts.ignoreDirs ?? DEFAULT_IGNORE_DIRS

  let rootReal: string
  try {
    rootReal = fs.realpathSync(rootDir)
  } catch (err) {
    throw new Error(`Cannot access folder "${rootDir}": ${err instanceof Error ? err.message : String(err)}`)
  }

  let rootStat: fs.Stats
  try {
    rootStat = fs.statSync(rootReal)
  } catch (err) {
    throw new Error(`Cannot stat folder "${rootDir}": ${err instanceof Error ? err.message : String(err)}`)
  }
  if (!rootStat.isDirectory()) {
    throw new Error(`Path is not a directory: "${rootDir}"`)
  }

  const files: CliScannedFile[] = []
  const dirs: string[] = []
  const visitedDirs = new Set<string>([rootReal])
  let truncated = false
  let skippedSymlinks = 0
  let unreadableDirs = 0

  const stack: Array<{ absDir: string; relPrefix: string }> = [{ absDir: rootReal, relPrefix: '' }]

  while (stack.length > 0 && !truncated) {
    const current = stack.pop()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current.absDir, { withFileTypes: true })
    } catch {
      unreadableDirs++
      continue
    }

    // Deterministic traversal order across OSes.
    entries.sort((a, b) => a.name.localeCompare(b.name))

    const subDirs: Array<{ absDir: string; relPrefix: string }> = []

    for (const entry of entries) {
      const absPath = path.join(current.absDir, entry.name)
      const relPath = current.relPrefix ? `${current.relPrefix}/${entry.name}` : entry.name

      if (entry.isSymbolicLink()) {
        let targetReal: string
        let targetStat: fs.Stats
        try {
          targetReal = fs.realpathSync(absPath)
          if (!isInsideRoot(rootReal, targetReal)) {
            skippedSymlinks++
            continue
          }
          targetStat = fs.statSync(targetReal)
        } catch {
          skippedSymlinks++
          continue
        }

        if (targetStat.isDirectory()) {
          if (ignoreDirs.has(entry.name) || visitedDirs.has(targetReal)) continue
          visitedDirs.add(targetReal)
          dirs.push(relPath)
          subDirs.push({ absDir: targetReal, relPrefix: relPath })
          continue
        }
        if (targetStat.isFile()) {
          if (files.length >= maxFiles) {
            truncated = true
            break
          }
          files.push({
            relPath,
            name: entry.name,
            ext: extOf(entry.name),
            size: targetStat.size,
            mtimeMs: targetStat.mtimeMs,
            absPath: targetReal,
          })
        }
        continue
      }

      if (entry.isDirectory()) {
        if (ignoreDirs.has(entry.name)) continue
        let dirReal = absPath
        try {
          dirReal = fs.realpathSync(absPath)
          if (!isInsideRoot(rootReal, dirReal)) {
            skippedSymlinks++
            continue
          }
        } catch {
          unreadableDirs++
          continue
        }
        if (visitedDirs.has(dirReal)) continue
        visitedDirs.add(dirReal)
        dirs.push(relPath)
        subDirs.push({ absDir: dirReal, relPrefix: relPath })
        continue
      }

      if (entry.isFile()) {
        if (files.length >= maxFiles) {
          truncated = true
          break
        }
        let stat: fs.Stats
        try {
          stat = fs.statSync(absPath)
        } catch {
          continue
        }
        files.push({
          relPath,
          name: entry.name,
          ext: extOf(entry.name),
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          absPath,
        })
      }
    }

    // Push in reverse so pop() yields alphabetical order.
    for (let i = subDirs.length - 1; i >= 0; i--) {
      stack.push(subDirs[i]!)
    }
  }

  return { rootReal, files, dirs, truncated, skippedSymlinks, unreadableDirs }
}

/** Reads up to `length` bytes starting at `offset` from `absPath`. */
export function readFileSlice(absPath: string, offset: number, length: number): Uint8Array {
  if (length <= 0 || offset < 0) return new Uint8Array(0)
  const fd = fs.openSync(absPath, 'r')
  try {
    const buf = Buffer.allocUnsafe(length)
    let total = 0
    while (total < length) {
      const n = fs.readSync(fd, buf, total, length - total, offset + total)
      if (n <= 0) break
      total += n
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, total)
  } finally {
    fs.closeSync(fd)
  }
}

/** Reads a UTF-8 text file if its size is at most `maxBytes`; returns null otherwise. */
export function readTextFileCapped(absPath: string, maxBytes: number): string | null {
  try {
    const stat = fs.statSync(absPath)
    if (!stat.isFile() || stat.size > maxBytes) return null
    return fs.readFileSync(absPath, 'utf8')
  } catch {
    return null
  }
}

/** Reads and parses a JSON file (e.g., `--budgets <file>`). Throws on read or parse errors. */
export function readJsonFile(filePath: string): unknown {
  const raw = fs.readFileSync(filePath, 'utf8')
  return JSON.parse(raw) as unknown
}
