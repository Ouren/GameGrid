/**
 * Read-only enterprise VCS lock & checkout scanner (Git LFS, Perforce, Unity VCS / Plastic).
 * Lives inside `src/storage/` so all `node:fs` and `child_process` calls stay behind the
 * repository filesystem boundary. Never writes, creates, or modifies any file in user folders.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import type { VcsLockEntry, VcsProviderStatus } from '../model/vcsLockTypes'
import { currentOs, rootFor } from './paths'
import type { FolderSource } from './types'

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g
const BIDI_CHARS_RE = /[\u202a-\u202e\u2066-\u2069\u200e\u200f]/g

/** Strips control and Unicode bidi characters, collapses whitespace, and caps length. */
export function cleanVcsText(raw: unknown, maxLen = 120): string {
  const cleaned = String(raw ?? '')
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(BIDI_CHARS_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length <= maxLen) return cleaned
  return cleaned.slice(0, Math.max(0, maxLen - 1)).trimEnd() + '…'
}

/**
 * Normalizes a VCS-reported path to a safe forward-slash root-relative path.
 * Rejects NUL bytes, drive letters, UNC paths, and `..` traversal segments.
 */
export function normalizeLockRelPath(raw: unknown, subRootRel = ''): string | null {
  if (typeof raw !== 'string') return null
  if (raw.includes('\u0000')) return null
  let norm = raw.replace(BIDI_CHARS_RE, '').trim().replace(/\\/g, '/')
  if (!norm) return null
  if (norm.startsWith('//') || /^[a-zA-Z]:/.test(norm)) return null
  norm = norm.replace(/^(?:\.\/)+/, '').replace(/^\/+/, '')
  if (!norm) return null
  const parts = norm.split('/')
  const safeParts: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') return null
    if (part.includes('\u0000')) return null
    safeParts.push(part)
  }
  if (!safeParts.length) return null

  const cleanSub = subRootRel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (cleanSub) {
    const subParts = cleanSub.split('/').filter(Boolean)
    if (subParts.some((p) => p === '..' || p === '.' || p.includes('\u0000') || /^[a-zA-Z]:/.test(p))) {
      return null
    }
    return [...subParts, ...safeParts].join('/')
  }
  return safeParts.join('/')
}

function dedupeLocks(entries: VcsLockEntry[]): VcsLockEntry[] {
  const seen = new Map<string, VcsLockEntry>()
  for (const entry of entries) {
    const key = `${entry.provider}:${entry.sourceId}:${entry.relPath.toLowerCase()}:${entry.owner.toLowerCase()}`
    const prev = seen.get(key)
    if (!prev) {
      seen.set(key, entry)
      continue
    }
    if (
      (prev.isMine === undefined && entry.isMine !== undefined) ||
      (prev.isMine === true && entry.isMine === false) ||
      (!prev.exclusive && entry.exclusive)
    ) {
      seen.set(key, entry)
    }
  }
  return [...seen.values()].sort(
    (a, b) => a.relPath.localeCompare(b.relPath) || a.provider.localeCompare(b.provider) || a.owner.localeCompare(b.owner),
  )
}

interface RawLfsLock {
  id?: unknown
  path?: unknown
  owner?: { name?: unknown } | unknown
  locked_at?: unknown
}

function toLfsEntry(raw: RawLfsLock, sourceId: string, subRootRel: string, isMine?: boolean): VcsLockEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const relPath = normalizeLockRelPath(raw.path, subRootRel)
  if (!relPath) return null
  const rawOwner =
    raw.owner && typeof raw.owner === 'object' && 'name' in raw.owner
      ? (raw.owner as { name?: unknown }).name
      : raw.owner
  const owner = cleanVcsText(rawOwner || 'unknown', 80) || 'unknown'
  const idStr = raw.id != null ? cleanVcsText(raw.id, 40) : ''
  const lockedAt = typeof raw.locked_at === 'string' && raw.locked_at.trim() ? cleanVcsText(raw.locked_at, 40) : undefined
  return {
    provider: 'git-lfs',
    sourceId,
    relPath,
    fileId: null,
    owner,
    ...(idStr ? { detail: `ID:${idStr}` } : {}),
    exclusive: true,
    ...(isMine !== undefined ? { isMine } : {}),
    ...(lockedAt ? { lockedAt } : {}),
  }
}

/** Parses `git lfs locks --verify --json`, `git lfs locks --json`, or legacy tab-delimited output. */
export function parseGitLfsLocks(stdout: string, sourceId: string, subRootRel = ''): VcsLockEntry[] {
  const trimmed = stdout.trim()
  if (!trimmed) return []

  const entries: VcsLockEntry[] = []
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const e = toLfsEntry(item as RawLfsLock, sourceId, subRootRel)
          if (e) entries.push(e)
        }
        return dedupeLocks(entries)
      }
      if (parsed && typeof parsed === 'object') {
        const obj = parsed as { ours?: unknown; theirs?: unknown; locks?: unknown }
        if (Array.isArray(obj.ours)) {
          for (const item of obj.ours) {
            const e = toLfsEntry(item as RawLfsLock, sourceId, subRootRel, true)
            if (e) entries.push(e)
          }
        }
        if (Array.isArray(obj.theirs)) {
          for (const item of obj.theirs) {
            const e = toLfsEntry(item as RawLfsLock, sourceId, subRootRel, false)
            if (e) entries.push(e)
          }
        }
        if (!Array.isArray(obj.ours) && !Array.isArray(obj.theirs) && Array.isArray(obj.locks)) {
          for (const item of obj.locks) {
            const e = toLfsEntry(item as RawLfsLock, sourceId, subRootRel)
            if (e) entries.push(e)
          }
        }
        return dedupeLocks(entries)
      }
    } catch {
      // Fall through to legacy line parser only if not valid JSON.
    }
  }

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const parts = line.includes('\t') ? line.split('\t').map((p) => p.trim()) : line.split(/\s{2,}/).map((p) => p.trim())
    if (parts.length < 2) continue
    const relPath = normalizeLockRelPath(parts[0], subRootRel)
    if (!relPath) continue
    const owner = cleanVcsText(parts[1], 80) || 'unknown'
    const idPart = parts.slice(2).find((p) => /^ID:/i.test(p))
    entries.push({
      provider: 'git-lfs',
      sourceId,
      relPath,
      fileId: null,
      owner,
      ...(idPart ? { detail: cleanVcsText(idPart, 40) } : {}),
      exclusive: true,
    })
  }
  return dedupeLocks(entries)
}

function relativeToWorkspace(
  clientFile: string,
  workspaceRootAbs: string,
  os: 'win32' | 'darwin' | 'linux',
): string | null {
  if (!clientFile || clientFile.includes('\u0000') || !workspaceRootAbs) return null
  const isWin = os === 'win32'
  const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '')
  const root = norm(workspaceRootAbs)
  const file = norm(clientFile)
  if (!root || !file) return null
  if (isWin) {
    if (!/^[a-zA-Z]:\//.test(root + '/') || !/^[a-zA-Z]:\//.test(file)) return null
    const rootLow = root.toLowerCase()
    const fileLow = file.toLowerCase()
    if (!fileLow.startsWith(rootLow + '/')) return null
    return normalizeLockRelPath(file.slice(root.length + 1))
  }
  if (!root.startsWith('/') || !file.startsWith('/')) return null
  const prefix = root === '/' ? '/' : root + '/'
  if (!file.startsWith(prefix)) return null
  return normalizeLockRelPath(file.slice(prefix.length))
}

/**
 * Parses `p4 -ztag opened -a ...` output into root-relative lock/checkout entries.
 * Drops any entry whose `clientFile` falls outside `workspaceRootAbs`.
 */
export function parsePerforceZtagOpened(
  stdout: string,
  sourceId: string,
  workspaceRootAbs: string,
  os: 'win32' | 'darwin' | 'linux',
  currentUser?: string,
): VcsLockEntry[] {
  const stanzas: Record<string, string>[] = []
  let current: Record<string, string> = {}

  const flush = () => {
    if (Object.keys(current).length > 0) {
      stanzas.push(current)
      current = {}
    }
  }

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    if (!line.trim()) {
      flush()
      continue
    }
    const m = /^\.\.\.\s+(\S+)(?:\s+(.*))?$/.exec(line)
    if (!m) continue
    const key = m[1]!
    const value = (m[2] ?? '').trim()
    if (key === 'depotFile' && Object.hasOwn(current, 'depotFile')) {
      flush()
    }
    current[key] = value
  }
  flush()

  const me = currentUser ? currentUser.trim().toLowerCase() : ''
  const entries: VcsLockEntry[] = []

  for (const s of stanzas) {
    const clientFile = s.clientFile
    if (!clientFile) continue
    const relPath = relativeToWorkspace(clientFile, workspaceRootAbs, os)
    if (!relPath) continue

    const owner = cleanVcsText(s.user || s.client || 'unknown', 80) || 'unknown'
    const action = cleanVcsText(s.action || '', 32)
    const change = cleanVcsText(s.change || '', 32)
    const detailParts: string[] = []
    if (action) detailParts.push(action)
    if (change) detailParts.push(/^\d+$/.test(change) ? `CL ${change}` : change)
    const detail = detailParts.length ? detailParts.join(' · ') : undefined

    const fileType = (s.type ?? '').toLowerCase()
    const hasOurLock = Object.hasOwn(s, 'ourLock')
    const hasOtherLock = Object.hasOwn(s, 'otherLock')
    const hasPlusL = /\+[a-z]*l/i.test(fileType)
    const exclusive = hasOurLock || hasOtherLock || hasPlusL

    let isMine: boolean | undefined
    if (hasOurLock) isMine = true
    else if (hasOtherLock && me && owner.toLowerCase() !== me) isMine = false
    else if (me) isMine = owner.toLowerCase() === me

    entries.push({
      provider: 'perforce',
      sourceId,
      relPath,
      fileId: null,
      owner,
      ...(detail ? { detail } : {}),
      exclusive,
      ...(isMine !== undefined ? { isMine } : {}),
    })
  }
  return dedupeLocks(entries)
}

/**
 * Parses Unity VCS (Plastic SCM) `cm lock list --format={owner}\t{status}\t{item}` output
 * or default whitespace/column format (`<status> <owner> <path>`).
 */
export function parsePlasticLocks(
  stdout: string,
  sourceId: string,
  subRootRel = '',
  currentUser?: string,
): VcsLockEntry[] {
  const me = currentUser ? currentUser.trim().toLowerCase() : ''
  const entries: VcsLockEntry[] = []

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue

    let ownerRaw = ''
    let statusRaw = ''
    let itemRaw = ''

    if (line.includes('\t')) {
      const cols = line.split('\t').map((c) => c.trim())
      if (cols.length < 3) continue
      ownerRaw = cols[0]!
      statusRaw = cols[1]!
      itemRaw = cols[2]!
    } else {
      const m = /^(Locked|Retained|CheckedOut|Checked\s+Out)\s+(\S+)\s+(.+)$/i.exec(line)
      if (!m) continue
      statusRaw = m[1]!
      ownerRaw = m[2]!
      itemRaw = m[3]!
    }

    const relPath = normalizeLockRelPath(itemRaw, subRootRel)
    if (!relPath) continue
    const owner = cleanVcsText(ownerRaw || 'unknown', 80) || 'unknown'
    const status = cleanVcsText(statusRaw, 32)
    const exclusive = /lock|retain/i.test(status)
    const isMine = me ? owner.toLowerCase() === me : undefined

    entries.push({
      provider: 'plastic',
      sourceId,
      relPath,
      fileId: null,
      owner,
      ...(status ? { detail: status } : {}),
      exclusive,
      ...(isMine !== undefined ? { isMine } : {}),
    })
  }

  return dedupeLocks(entries)
}

export interface VcsCommandResult {
  ok: boolean
  stdout: string
  stderr: string
  code: string | number | null
}

export type VcsCommandRunner = (
  cmd: string,
  args: readonly string[],
  opts: { cwd: string; timeoutMs: number; maxBuffer: number },
) => Promise<VcsCommandResult>

export interface VcsLockMarkers {
  /** Root-relative directories containing `.git` and LFS indicators ('' is source root). */
  gitLfsRoots: string[]
  perforce: boolean
  plastic: boolean
}

const DEFAULT_TIMEOUT_MS = 3500
const DEFAULT_MAX_BUFFER = 2 * 1024 * 1024
const MAX_GITATTRIBUTES_BYTES = 64 * 1024

export const defaultVcsCommandRunner: VcsCommandRunner = (cmd, args, opts) =>
  new Promise<VcsCommandResult>((resolve) => {
    try {
      execFile(
        cmd,
        [...args],
        {
          cwd: opts.cwd,
          timeout: opts.timeoutMs,
          maxBuffer: opts.maxBuffer,
          shell: false,
          windowsHide: true,
          encoding: 'utf8',
        },
        (err, stdout, stderr) => {
          if (err) {
            const e = err as NodeJS.ErrnoException & { code?: string | number; killed?: boolean }
            resolve({
              ok: false,
              stdout: typeof stdout === 'string' ? stdout : '',
              stderr: typeof stderr === 'string' ? stderr : e.message,
              code: e.killed ? 'ETIMEDOUT' : (e.code ?? 1),
            })
            return
          }
          resolve({
            ok: true,
            stdout: typeof stdout === 'string' ? stdout : '',
            stderr: typeof stderr === 'string' ? stderr : '',
            code: 0,
          })
        },
      )
    } catch (err) {
      const e = err as NodeJS.ErrnoException
      resolve({ ok: false, stdout: '', stderr: e.message ?? 'spawn failed', code: e.code ?? 1 })
    }
  })

function existsSafe(p: string): boolean {
  try {
    fs.lstatSync(/* turbopackIgnore: true */ p)
    return true
  } catch {
    return false
  }
}

function isDirSafe(p: string): boolean {
  try {
    return fs.statSync(/* turbopackIgnore: true */ p).isDirectory()
  } catch {
    return false
  }
}

function gitAttributesUsesLfs(dirAbs: string): boolean {
  const attrPath = path.join(/* turbopackIgnore: true */ dirAbs, '.gitattributes')
  try {
    const st = fs.statSync(/* turbopackIgnore: true */ attrPath)
    if (!st.isFile() || st.size > MAX_GITATTRIBUTES_BYTES) return false
    const text = fs.readFileSync(/* turbopackIgnore: true */ attrPath, 'utf8')
    return /\bfilter=lfs\b/i.test(text)
  } catch {
    return false
  }
}

function isInsideRoot(rootAbs: string, candidateAbs: string): boolean {
  const rel = path.relative(/* turbopackIgnore: true */ rootAbs, candidateAbs)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * Fast-path read-only marker check inside `rootAbs`. When no markers are present, callers
 * skip spawning any external CLI process completely.
 */
export function detectVcsLockMarkers(
  rootAbs: string,
  gitSubRoots: readonly string[] = [],
  env: NodeJS.ProcessEnv = process.env,
): VcsLockMarkers {
  const gitLfsRoots: string[] = []
  const candidates = new Set<string>([''])
  for (const sub of gitSubRoots) {
    const norm = sub.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!norm) continue
    if (norm.includes('\u0000') || norm.split('/').some((seg) => seg === '..')) continue
    candidates.add(norm)
  }

  for (const rel of candidates) {
    const workDir = rel ? path.join(/* turbopackIgnore: true */ rootAbs, ...rel.split('/')) : rootAbs
    if (!isInsideRoot(rootAbs, workDir) || !isDirSafe(workDir)) continue
    const dotGit = path.join(/* turbopackIgnore: true */ workDir, '.git')
    if (!existsSafe(dotGit)) continue
    const lfsDir = path.join(/* turbopackIgnore: true */ dotGit, 'lfs')
    if (isDirSafe(lfsDir) || gitAttributesUsesLfs(workDir)) {
      gitLfsRoots.push(rel)
    }
  }

  const perforce =
    existsSafe(path.join(/* turbopackIgnore: true */ rootAbs, '.p4config')) ||
    existsSafe(path.join(/* turbopackIgnore: true */ rootAbs, '.p4ignore')) ||
    existsSafe(path.join(/* turbopackIgnore: true */ rootAbs, 'p4config.txt')) ||
    Boolean(env.P4CLIENT && env.P4CLIENT.trim())

  const plastic = isDirSafe(path.join(/* turbopackIgnore: true */ rootAbs, '.plastic'))

  return { gitLfsRoots, perforce, plastic }
}

async function existsSafeAsync(p: string): Promise<boolean> {
  try {
    await fs.promises.lstat(/* turbopackIgnore: true */ p)
    return true
  } catch {
    return false
  }
}

async function isDirSafeAsync(p: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(/* turbopackIgnore: true */ p)).isDirectory()
  } catch {
    return false
  }
}

async function gitAttributesUsesLfsAsync(dirAbs: string): Promise<boolean> {
  const attrPath = path.join(/* turbopackIgnore: true */ dirAbs, '.gitattributes')
  try {
    const st = await fs.promises.stat(/* turbopackIgnore: true */ attrPath)
    if (!st.isFile() || st.size > MAX_GITATTRIBUTES_BYTES) return false
    const text = await fs.promises.readFile(/* turbopackIgnore: true */ attrPath, 'utf8')
    return /\bfilter=lfs\b/i.test(text)
  } catch {
    return false
  }
}

async function detectVcsLockMarkersAsync(
  rootAbs: string,
  gitSubRoots: readonly string[] = [],
  env: NodeJS.ProcessEnv = process.env,
): Promise<VcsLockMarkers> {
  const candidates = new Set<string>([''])
  for (const sub of gitSubRoots) {
    const norm = sub.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!norm) continue
    if (norm.includes('\u0000') || norm.split('/').some((seg) => seg === '..')) continue
    candidates.add(norm)
  }

  const checkSub = async (rel: string): Promise<string | null> => {
    const workDir = rel ? path.join(/* turbopackIgnore: true */ rootAbs, ...rel.split('/')) : rootAbs
    if (!isInsideRoot(rootAbs, workDir) || !(await isDirSafeAsync(workDir))) return null
    const dotGit = path.join(/* turbopackIgnore: true */ workDir, '.git')
    if (!(await existsSafeAsync(dotGit))) return null
    const lfsDir = path.join(/* turbopackIgnore: true */ dotGit, 'lfs')
    if ((await isDirSafeAsync(lfsDir)) || (await gitAttributesUsesLfsAsync(workDir))) return rel
    return null
  }

  const [gitHits, p4c, p4i, p4t, plastic] = await Promise.all([
    Promise.all([...candidates].map(checkSub)),
    existsSafeAsync(path.join(/* turbopackIgnore: true */ rootAbs, '.p4config')),
    existsSafeAsync(path.join(/* turbopackIgnore: true */ rootAbs, '.p4ignore')),
    existsSafeAsync(path.join(/* turbopackIgnore: true */ rootAbs, 'p4config.txt')),
    isDirSafeAsync(path.join(/* turbopackIgnore: true */ rootAbs, '.plastic')),
  ])

  const gitLfsRoots = gitHits.filter((r): r is string => r !== null)
  const perforce = p4c || p4i || p4t || Boolean(env.P4CLIENT && env.P4CLIENT.trim())
  return { gitLfsRoots, perforce, plastic }
}

/** Scans a single folder source for read-only binary locks across detected VCS providers concurrently. */
export async function scanSourceVcsLocks(
  source: FolderSource,
  opts?: {
    gitSubRoots?: readonly string[]
    runCmd?: VcsCommandRunner
    env?: NodeJS.ProcessEnv
  },
): Promise<{ locks: VcsLockEntry[]; providers: VcsProviderStatus[] }> {
  const os = currentOs()
  let rootAbs: string
  try {
    rootAbs = rootFor(source, os)
  } catch {
    return { locks: [], providers: [] }
  }
  if (!(await isDirSafeAsync(rootAbs))) {
    return { locks: [], providers: [] }
  }

  const env = opts?.env ?? process.env
  const runCmd = opts?.runCmd ?? defaultVcsCommandRunner
  const markers = await detectVcsLockMarkersAsync(rootAbs, opts?.gitSubRoots, env)
  if (!markers.gitLfsRoots.length && !markers.perforce && !markers.plastic) {
    return { locks: [], providers: [] }
  }

  const locks: VcsLockEntry[] = []
  const providers: VcsProviderStatus[] = []
  const cmdOpts = { cwd: rootAbs, timeoutMs: DEFAULT_TIMEOUT_MS, maxBuffer: DEFAULT_MAX_BUFFER }

  const tasks: Promise<void>[] = []

  if (markers.gitLfsRoots.length > 0) {
    tasks.push(
      (async () => {
        const lfsLocks: VcsLockEntry[] = []
        let available = true
        let error: string | undefined
        let missingCli = false

        const scanOneRoot = async (rel: string): Promise<void> => {
          if (missingCli) return
          const workDir = rel ? path.join(/* turbopackIgnore: true */ rootAbs, ...rel.split('/')) : rootAbs
          const optsHere = { ...cmdOpts, cwd: workDir }
          let res = await runCmd('git', ['lfs', 'locks', '--verify', '--json'], optsHere)
          if (!res.ok) {
            if (res.code === 'ENOENT' || /not a git command/i.test(res.stderr)) {
              available = false
              missingCli = true
              error = 'git-lfs not installed'
              return
            }
            res = await runCmd('git', ['lfs', 'locks', '--local', '--json'], optsHere)
            if (!res.ok) {
              available = false
              if (res.code === 'ENOENT' || /not a git command/i.test(res.stderr)) {
                missingCli = true
                error = 'git-lfs not installed'
              } else {
                error = cleanVcsText(res.stderr || 'Could not read Git LFS locks', 120)
              }
              return
            }
          }
          lfsLocks.push(...parseGitLfsLocks(res.stdout, source.id, rel))
        }

        const LFS_CONCURRENCY = 4
        for (let i = 0; i < markers.gitLfsRoots.length && !missingCli; i += LFS_CONCURRENCY) {
          await Promise.all(markers.gitLfsRoots.slice(i, i + LFS_CONCURRENCY).map(scanOneRoot))
        }

        locks.push(...lfsLocks)
        providers.push({
          provider: 'git-lfs',
          sourceId: source.id,
          sourceName: source.name,
          detected: true,
          available,
          lockCount: lfsLocks.length,
          ...(error ? { error } : {}),
        })
      })(),
    )
  }

  if (markers.perforce) {
    tasks.push(
      (async () => {
        const res = await runCmd('p4', ['-ztag', 'opened', '-a', '...'], cmdOpts)
        if (!res.ok) {
          const error =
            res.code === 'ENOENT'
              ? 'p4 CLI not installed'
              : res.code === 'ETIMEDOUT'
                ? 'Perforce query timed out'
                : cleanVcsText(res.stderr || 'Could not read Perforce opened files', 120)
          providers.push({
            provider: 'perforce',
            sourceId: source.id,
            sourceName: source.name,
            detected: true,
            available: false,
            lockCount: 0,
            error,
          })
        } else {
          const p4Locks = parsePerforceZtagOpened(res.stdout, source.id, rootAbs, os, env.P4USER)
          locks.push(...p4Locks)
          providers.push({
            provider: 'perforce',
            sourceId: source.id,
            sourceName: source.name,
            detected: true,
            available: true,
            lockCount: p4Locks.length,
          })
        }
      })(),
    )
  }

  if (markers.plastic) {
    tasks.push(
      (async () => {
        let res = await runCmd('cm', ['lock', 'list', '--format={owner}\t{status}\t{item}'], cmdOpts)
        if (!res.ok && res.code !== 'ENOENT' && /format|unknown option|invalid option/i.test(res.stderr)) {
          res = await runCmd('cm', ['lock', 'list'], cmdOpts)
        }
        if (!res.ok) {
          const error =
            res.code === 'ENOENT'
              ? 'Unity VCS (cm) CLI not installed'
              : res.code === 'ETIMEDOUT'
                ? 'Unity VCS query timed out'
                : cleanVcsText(res.stderr || 'Could not read Unity VCS locks', 120)
          providers.push({
            provider: 'plastic',
            sourceId: source.id,
            sourceName: source.name,
            detected: true,
            available: false,
            lockCount: 0,
            error,
          })
        } else {
          const plasticLocks = parsePlasticLocks(res.stdout, source.id, '', env.PLASTIC_USER)
          locks.push(...plasticLocks)
          providers.push({
            provider: 'plastic',
            sourceId: source.id,
            sourceName: source.name,
            detected: true,
            available: true,
            lockCount: plasticLocks.length,
          })
        }
      })(),
    )
  }

  await Promise.all(tasks)
  return { locks, providers }
}
