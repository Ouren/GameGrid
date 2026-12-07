/**
 * Per-OS path mapping. Pure functions with no filesystem access. They use path.win32 and
 * path.posix explicitly (never the ambient `path`), so every OS's rules are tested on any OS.
 */
import path from 'node:path'

import type { FolderSource, OsKey, RelPath } from './types'

export class NoMappingError extends Error {
  readonly code = 'NO_MAPPING' as const
  constructor(sourceId: string, os: OsKey) {
    super(`Folder source "${sourceId}" has no path mapping for ${os}`)
    this.name = 'NoMappingError'
  }
}

export class OutsideRootError extends Error {
  readonly code = 'OUTSIDE_ROOT' as const
  constructor(what: string) {
    super(`Path is outside the folder source root: ${what}`)
    this.name = 'OutsideRootError'
  }
}

export class InvalidRelPathError extends Error {
  readonly code = 'INVALID_REL_PATH' as const
  constructor(rel: string, why: string) {
    super(`Invalid root-relative path ${JSON.stringify(rel)}: ${why}`)
    this.name = 'InvalidRelPathError'
  }
}

export function currentOs(): OsKey {
  const p = process.platform
  return p === 'win32' || p === 'darwin' ? p : 'linux'
}

const flavor = (os: OsKey) => (os === 'win32' ? path.win32 : path.posix)

/** Drops Windows' \\?\ long-path prefix: \\?\D:\x -> D:\x, \\?\UNC\srv\share -> \\srv\share. */
function stripLongPrefix(p: string): string {
  if (p.startsWith('\\\\?\\UNC\\')) return '\\\\' + p.slice(8)
  if (p.startsWith('\\\\?\\')) return p.slice(4)
  return p
}

function normalizeAbs(p: string, os: OsKey): string {
  const f = flavor(os)
  let n = f.normalize(os === 'win32' ? stripLongPrefix(p) : p)
  // Drop a trailing separator, but keep the bare roots "D:\" and "/" (a UNC share loses its slash).
  if (n.length > 1 && (n.endsWith('/') || n.endsWith('\\')) && !/^[a-zA-Z]:\\$/.test(n)) n = n.slice(0, -1)
  return n
}

/** The source's root on the given OS (default: this one). */
export function rootFor(source: FolderSource, os: OsKey = currentOs()): string {
  const raw = source.mappings[os]
  if (!raw) throw new NoMappingError(source.id, os)
  const f = flavor(os)
  const n = normalizeAbs(raw, os)
  if (!f.isAbsolute(n) || (os === 'win32' && !/^([a-zA-Z]:\\|\\\\)/.test(n))) {
    throw new Error(`Folder source "${source.id}": the ${os} mapping must be an absolute path, got ${JSON.stringify(raw)}`)
  }
  return n
}

/** OS absolute path -> RelPath. Throws OutsideRootError for anything outside the root. */
export function toRel(source: FolderSource, abs: string, os: OsKey = currentOs()): RelPath {
  const f = flavor(os)
  const root = rootFor(source, os)
  const target = normalizeAbs(abs, os)
  // path.win32.relative compares case-insensitively, matching Windows; posix compares exactly.
  const rel = f.relative(root, target)
  if (rel === '') return '' as RelPath
  if (rel === '..' || rel.startsWith('..' + f.sep) || f.isAbsolute(rel)) throw new OutsideRootError(abs)
  return rel.split(f.sep).join('/') as RelPath
}

/** RelPath -> OS absolute path. Only for use inside src/storage. */
export function toAbs(source: FolderSource, rel: string, os: OsKey = currentOs()): string {
  const r = assertRelPath(rel)
  const root = rootFor(source, os)
  return r === '' ? root : flavor(os).join(root, ...r.split('/'))
}

/** Validates an untrusted string as a RelPath, or throws InvalidRelPathError. */
export function assertRelPath(rel: string): RelPath {
  if (rel === '') return rel as RelPath
  if (rel.includes('\u0000')) throw new InvalidRelPathError(rel, 'contains NUL')
  if (rel.includes('\\')) throw new InvalidRelPathError(rel, 'uses backslashes; RelPaths use "/"')
  if (rel.startsWith('/')) throw new InvalidRelPathError(rel, 'starts with "/"')
  if (/^[a-zA-Z]:/.test(rel)) throw new InvalidRelPathError(rel, 'starts with a drive letter')
  for (const seg of rel.split('/')) {
    if (seg === '') throw new InvalidRelPathError(rel, 'has an empty segment')
    if (seg === '.' || seg === '..') throw new InvalidRelPathError(rel, `has a "${seg}" segment`)
  }
  return rel as RelPath
}

/** Key for file identity: case-folded on case-insensitive roots. The stored path keeps real casing. */
export function identityKey(rel: string, caseSensitive: boolean): string {
  const nfc = rel.normalize('NFC')
  return caseSensitive ? nfc : nfc.toLowerCase()
}

export type WindowsNameIssue = 'reserved' | 'trailing-dot-or-space' | 'invalid-char'

const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i

/** Problems a single file or folder name would have on Windows (for warnings when roots are shared). */
export function windowsNameIssues(name: string): WindowsNameIssue[] {
  const issues: WindowsNameIssue[] = []
  const stem = name.split('.')[0]
  if (RESERVED.test(stem)) issues.push('reserved')
  if (/[. ]$/.test(name)) issues.push('trailing-dot-or-space')
  // eslint-disable-next-line no-control-regex
  if (/[<>:"|?*\u0000-\u001f]/.test(name)) issues.push('invalid-char')
  return issues
}
