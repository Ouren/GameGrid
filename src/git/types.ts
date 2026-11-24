/** What src/git needs from the storage layer: a read-only node-fs-shaped object plus the working root. See gitFs() in src/storage. */
export interface GitFsHandle {
  // isomorphic-git accepts any node-fs-like object.
  fs: unknown
  /** OS path of the folder source root. */
  dir: string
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
  /** A branch had more commits than the cap, or a commit had more changed paths than the cap. */
  truncated: boolean
  /** The `origin` URL as written in the repo config, if any. */
  originUrl: string | null
}

export interface GitLimits {
  maxCommitsPerBranch: number
  maxPathsPerCommit: number
  maxMessageChars: number
}

export const DEFAULT_GIT_LIMITS: GitLimits = { maxCommitsPerBranch: 5000, maxPathsPerCommit: 10000, maxMessageChars: 2000 }
