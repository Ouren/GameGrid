import type { FolderSource, WorktreeRefusal } from '../storage/types'

/** What src/git needs from the storage layer: a read-only node-fs-shaped object plus the working root. See gitFs() in src/storage. */
export interface GitFsHandle {
  // isomorphic-git accepts any node-fs-like object.
  fs: unknown
  /** OS path of the folder source root. */
  dir: string
  /** Set by gitHandle(): with it the reads can run in the git worker, which builds its own fs. */
  source?: FolderSource
}

export interface RepoLocation {
  /** Working-tree folder relative to the source root, POSIX separators; "" is the root. */
  rootRelPath: string
  /** OS path of the working tree. */
  workDir: string
  /** Where HEAD of this checkout lives (the worktree's own folder for a linked worktree). */
  gitdir: string
  /** Where objects and refs live (same as gitdir unless this is a linked worktree). */
  commondir: string
  linkedWorktree: boolean
  /** The git data is outside the root: reading needs a handle of its own, with the link checked. */
  outsideRoot?: boolean
  /** With outsideRoot: a hash naming which repository the link leads to. */
  repoKey?: string
  /** The pointer leads outside the root and was not accepted. gitdir and commondir are then empty. */
  linkRefused?: WorktreeRefusal
}

export interface ScannedCommit {
  oid: string
  message: string
  authorName: string
  /** ISO time. */
  authoredAt: string
  parents: string[]
  changedPaths: string[]
  explicitRefs: string[]
}

export interface RepoSnapshot {
  defaultBranch: string | null
  headOid: string | null
  branches: { name: string; oid: string }[]
  tags: { name: string; oid: string }[]
  refsHash: string
  /** Only commits not in `known`, newest first, each listed once. */
  commits: ScannedCommit[]
  /** History or changed paths were cut short by a cap or by the time limit. */
  truncated: boolean
  /** The time limit passed before the history was read; `commits` holds what was read. */
  timedOut: boolean
  /** The `origin` URL as written in the repo config, if any. */
  originUrl: string | null
}

export interface GitLimits {
  maxCommitsPerBranch: number
  /** Across all branches together. */
  maxCommitsTotal: number
  maxPathsPerCommit: number
  /** Across all commits of one read together: they are all held in memory. */
  maxPathsTotal: number
  maxMessageChars: number
  /**
   * Characters of all changed paths of one read together. The count caps alone allow hundreds of
   * megabytes of very long names, and a repeated name is copied out each time it leaves the reader.
   */
  maxPathCharsTotal: number
}

export const DEFAULT_GIT_LIMITS: GitLimits = { maxCommitsPerBranch: 5000, maxCommitsTotal: 20000, maxPathsPerCommit: 10000, maxPathsTotal: 200_000, maxMessageChars: 2000, maxPathCharsTotal: 16_000_000 }

/**
 * A commit or tag object bigger than this is not parsed: isomorphic-git parses them with patterns
 * whose time grows with the square of the length, and nothing can interrupt that.
 */
export const MAX_OBJECT_BYTES = 64 * 1024
/** An origin URL longer than this is ignored. */
export const MAX_URL_CHARS = 2048
/** Parents followed (and stored) per commit; real merges have far fewer. */
export const MAX_PARENTS = 64
/** Commits waiting to be walked. */
export const MAX_QUEUE = 2000

/** At most this many branches, and this many tags, are read and stored: the first by name, plus HEAD's branch. */
export const MAX_REFS = 2000
/** Time one git-poll job may spend reading, over all repos of a source. */
export const GIT_JOB_TIMEOUT_MS = 60_000
