/**
 * GameGrid's own data must never be indexed or watched. A source that contains the app's database,
 * cache or logs (say, a whole home folder or drive) would otherwise see them change on every write
 * and loop forever. The folders come from the environment, at mount time:
 *
 *   GG_USER_DATA_DIR  the desktop app's userData folder (set by Electron main)
 *   GG_CACHE_DIR      thumbnails and other derived bytes
 *   GG_LOG_DIR        logs, if they live outside userData
 *   DATABASE_URL      "file:<path>": only that file and its -wal/-shm/-journal siblings are
 *                     excluded, not the whole folder it sits in
 *
 * A source whose root IS one of those folders, or sits inside one, is refused.
 * Real paths are compared; case-insensitively everywhere but Linux.
 */
import fs from 'node:fs'
import path from 'node:path'

export const APP_DATA_MESSAGE = "This folder holds GameGrid's own data. Pick a different folder."

const caseInsensitive = process.platform !== 'linux'
const fold = (p: string) => (caseInsensitive ? p.toLowerCase() : p)

/** Is `target` the same as, or inside, `base`? */
export function within(base: string, target: string): boolean {
  const r = path.relative(/* turbopackIgnore: true */ fold(path.resolve(base)), fold(path.resolve(target)))
  return r === '' || !(r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r))
}

async function real(p: string): Promise<string> {
  const abs = path.resolve(/* turbopackIgnore: true */ p)
  try {
    return await fs.promises.realpath(/* turbopackIgnore: true */ abs)
  } catch {
    // Not there yet: use the real path of the nearest folder that exists, plus the rest.
    const parent = path.dirname(/* turbopackIgnore: true */ abs)
    if (parent === abs) return abs
    return path.join(/* turbopackIgnore: true */ await real(parent), path.basename(abs))
  }
}

/** The file DATABASE_URL points at, or null (a remote or in-memory URL). */
function databaseFile(url: string | undefined): string | null {
  if (!url || !url.startsWith('file:')) return null
  let p = url.slice(5).split('?')[0]
  p = p.replace(/^\/\/(?=\/|[A-Za-z]:)/, '') // file:///C:/x -> /C:/x
  if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1)
  if (!p || p === ':memory:') return null
  return decodeURIComponent(p)
}

export interface AppOwned {
  /** Folders: nothing inside may be indexed, and no source may be rooted inside them. */
  dirs: string[]
  /** Files (the database): these and "<file>-wal", "-shm", "-journal" are never indexed. */
  files: string[]
}

export async function resolveAppOwned(env: NodeJS.ProcessEnv = process.env): Promise<AppOwned> {
  const dirs: string[] = []
  for (const v of [env.GG_USER_DATA_DIR, env.GG_CACHE_DIR, env.GG_LOG_DIR]) if (v) dirs.push(await real(v))
  const db = databaseFile(env.DATABASE_URL)
  return { dirs, files: db ? [await real(db)] : [] }
}

/** Does this folder hold the app's own data (is it one of its folders, or inside one)? */
export async function rootHoldsAppData(root: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const r = await real(root)
  const owned = await resolveAppOwned(env)
  return owned.dirs.some((d) => within(d, r))
}

/**
 * For a mounted root: a test for root-relative paths to leave alone. Folders match as prefixes;
 * the database file matches together with its -wal/-shm/-journal siblings. Comparison ignores
 * case when the root's filesystem does.
 */
export function ownedMatcher(owned: AppOwned, realRoot: string, caseSensitive: boolean): (rel: string) => boolean {
  const f = (s: string) => (caseSensitive ? s : s.toLowerCase())
  const relOf = (abs: string): string | null => {
    if (!within(realRoot, abs)) return null
    const r = path.relative(/* turbopackIgnore: true */ fold(path.resolve(realRoot)), fold(path.resolve(abs)))
    return r === '' ? '' : f(r.split(path.sep).join('/'))
  }
  const dirs = owned.dirs.map(relOf).filter((x): x is string => x !== null && x !== '')
  const files = owned.files.map(relOf).filter((x): x is string => x !== null && x !== '')
  return (rel: string): boolean => {
    const n = f(rel)
    for (const d of dirs) if (n === d || n.startsWith(d + '/')) return true
    for (const x of files) if (n === x || n.startsWith(x + '-')) return true
    return false
  }
}
