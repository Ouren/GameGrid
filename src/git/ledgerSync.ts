/**
 * Zero-working-tree Git plumbing sync for GameGrid's orphan `refs/heads/gamegrid-state` branch
 * (`src/git/ledgerSync.ts`). Reads/writes blobs, trees, and commits inside `.git` only — never
 * touches `HEAD`, `.git/index`, or working directory files. Zero `node:fs` imports.
 */
import git, { type PromiseFsClient } from 'isomorphic-git'

import { LEDGER_REF } from '@/storage'
import { parseLedgerFromFileTree, type GameGridLedger } from '@/model/ledger'

export { LEDGER_BRANCH, LEDGER_REF } from '@/storage'

const LEDGER_FILES = [
  'ledger.json',
  'assets.jsonl',
  'versions.jsonl',
  'reviews.jsonl',
  'notes.jsonl',
  'waivers.jsonl',
  'tag-overrides.jsonl',
] as const

export interface GitLedgerReadResult {
  exists: boolean
  oid?: string
  files: Record<string, string>
  ledger?: GameGridLedger
}

/** Reads the latest ledger snapshot committed on `refs/heads/gamegrid-state`, if any. */
export async function readGitLedger(opts: {
  fs: PromiseFsClient
  dir?: string
  gitdir: string
  ref?: string
  parse?: boolean
}): Promise<GitLedgerReadResult> {
  const ref = opts.ref ?? LEDGER_REF
  let oid: string
  try {
    oid = await git.resolveRef({ fs: opts.fs, dir: opts.dir, gitdir: opts.gitdir, ref })
  } catch {
    return { exists: false, files: {} }
  }

  const commit = await git.readCommit({ fs: opts.fs, dir: opts.dir, gitdir: opts.gitdir, oid })
  const tree = await git.readTree({ fs: opts.fs, dir: opts.dir, gitdir: opts.gitdir, oid: commit.commit.tree })

  const files: Record<string, string> = {}
  const dec = new TextDecoder('utf-8')
  for (const entry of tree.tree) {
    if (entry.type !== 'blob') continue
    if (!LEDGER_FILES.includes(entry.path as (typeof LEDGER_FILES)[number]) && !entry.path.endsWith('.json') && !entry.path.endsWith('.jsonl')) {
      continue
    }
    const { blob } = await git.readBlob({ fs: opts.fs, dir: opts.dir, gitdir: opts.gitdir, oid: entry.oid })
    files[entry.path] = dec.decode(blob)
  }

  const ledger = opts.parse !== false && files['ledger.json'] ? parseLedgerFromFileTree(files) : undefined
  return { exists: true, oid, files, ...(ledger ? { ledger } : {}) }
}

/** Compares two ledger trees while ignoring volatile `exportedAt` inside `ledger.json`. */
function sameLedgerContent(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const k of keys) {
    if (k === 'ledger.json') {
      try {
        const pa = JSON.parse(a[k] ?? '{}') as Record<string, unknown>
        const pb = JSON.parse(b[k] ?? '{}') as Record<string, unknown>
        if (pa.schema !== pb.schema || pa.projectName !== pb.projectName) return false
        continue
      } catch {
        return false
      }
    }
    if ((a[k] ?? '') !== (b[k] ?? '')) return false
  }
  return true
}

/**
 * Commits a multi-file deterministic ledger snapshot onto `refs/heads/gamegrid-state` using pure
 * Git object/ref plumbing (`writeBlob` + `writeTree` + `writeCommit` + `writeRef`).
 */
export async function commitGitLedger(opts: {
  fs: PromiseFsClient
  dir?: string
  gitdir: string
  files: Record<string, string>
  author?: { name: string; email: string }
  message?: string
  ref?: string
}): Promise<{ oid: string; changed: boolean }> {
  const ref = opts.ref ?? LEDGER_REF
  const existing = await readGitLedger({ fs: opts.fs, dir: opts.dir, gitdir: opts.gitdir, ref, parse: false })

  if (existing.exists && existing.oid && sameLedgerContent(existing.files, opts.files)) {
    return { oid: existing.oid, changed: false }
  }

  const enc = new TextEncoder()
  const entries = await Promise.all(
    Object.keys(opts.files)
      .sort()
      .map(async (path) => {
        const oid = await git.writeBlob({
          fs: opts.fs,
          dir: opts.dir,
          gitdir: opts.gitdir,
          blob: enc.encode(opts.files[path]!),
        })
        return { mode: '100644', path, oid, type: 'blob' as const }
      }),
  )

  const tree = await git.writeTree({ fs: opts.fs, dir: opts.dir, gitdir: opts.gitdir, tree: entries })
  const nowSec = Math.floor(Date.now() / 1000)
  const who = {
    name: opts.author?.name || 'GameGrid',
    email: opts.author?.email || 'gamegrid@local',
    timestamp: nowSec,
    timezoneOffset: new Date().getTimezoneOffset(),
  }

  const commitOid = await git.writeCommit({
    fs: opts.fs,
    dir: opts.dir,
    gitdir: opts.gitdir,
    commit: {
      message: opts.message || 'chore(gamegrid): sync production ledger\n',
      tree,
      parent: existing.oid ? [existing.oid] : [],
      author: who,
      committer: who,
    },
  })

  await git.writeRef({
    fs: opts.fs,
    dir: opts.dir,
    gitdir: opts.gitdir,
    ref,
    value: commitOid,
    force: true,
  })

  return { oid: commitOid, changed: true }
}
