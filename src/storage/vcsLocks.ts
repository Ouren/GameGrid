/**
 * Read-only enterprise VCS lock & checkout scanner (Git LFS, Perforce, Unity VCS / Plastic).
 * Lives inside `src/storage/` so all `node:fs` and `child_process` calls stay behind the
 * repository filesystem boundary. Never writes, creates, or modifies any file in user folders.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import {
  cleanVcsText,
  parseGitLfsLocks,
  parsePerforceZtagOpened,
  parsePlasticLocks,
  type VcsLockEntry,
  type VcsProviderStatus,
} from '../model/vcsLocks'
import { currentOs, rootFor } from './paths'
import type { FolderSource } from './types'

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

/** Scans a single folder source for read-only binary locks across detected VCS providers. */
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
  if (!isDirSafe(rootAbs)) {
    return { locks: [], providers: [] }
  }

  const env = opts?.env ?? process.env
  const runCmd = opts?.runCmd ?? defaultVcsCommandRunner
  const markers = detectVcsLockMarkers(rootAbs, opts?.gitSubRoots, env)
  if (!markers.gitLfsRoots.length && !markers.perforce && !markers.plastic) {
    return { locks: [], providers: [] }
  }

  const locks: VcsLockEntry[] = []
  const providers: VcsProviderStatus[] = []
  const cmdOpts = { cwd: rootAbs, timeoutMs: DEFAULT_TIMEOUT_MS, maxBuffer: DEFAULT_MAX_BUFFER }

  if (markers.gitLfsRoots.length > 0) {
    const lfsLocks: VcsLockEntry[] = []
    let available = true
    let error: string | undefined

    for (const rel of markers.gitLfsRoots) {
      const workDir = rel ? path.join(/* turbopackIgnore: true */ rootAbs, ...rel.split('/')) : rootAbs
      const optsHere = { ...cmdOpts, cwd: workDir }
      let res = await runCmd('git', ['lfs', 'locks', '--verify', '--json'], optsHere)
      if (!res.ok) {
        if (res.code === 'ENOENT' || /not a git command/i.test(res.stderr)) {
          available = false
          error = 'git-lfs not installed'
          break
        }
        // Offline / unreachable remote: fall back once to local cache of locks.
        res = await runCmd('git', ['lfs', 'locks', '--local', '--json'], optsHere)
        if (!res.ok) {
          if (res.code === 'ENOENT' || /not a git command/i.test(res.stderr)) {
            available = false
            error = 'git-lfs not installed'
          } else {
            available = false
            error = cleanVcsText(res.stderr || 'Could not read Git LFS locks', 120)
          }
          continue
        }
      }
      lfsLocks.push(...parseGitLfsLocks(res.stdout, source.id, rel))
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
  }

  if (markers.perforce) {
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
  }

  if (markers.plastic) {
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
  }

  return { locks, providers }
}
