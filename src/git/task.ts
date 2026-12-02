/** What the server and the git reader process (src/jobs/workers/git.worker.ts) say to each other. */
import type { FolderSource } from '../storage/types'
import type { RepoRefs } from './scan'
import type { GitLimits, RepoLocation } from './types'

export type GitTask =
  | { kind: 'refs'; source: FolderSource; loc: RepoLocation }
  | {
      kind: 'history'
      source: FolderSource
      loc: RepoLocation
      refs: RepoRefs
      known: Set<string>
      limits?: Partial<GitLimits>
      /** After this long the read returns what it has (RepoSnapshot.timedOut). */
      softTimeMs: number
    }

/** Written to stderr by the process's watchdog when it ends it for using too much memory. */
export const MEMORY_MARKER = 'GG_GIT_MEMORY_LIMIT'

export type GitReply = { ready: true } | { ok: true; result: unknown } | { ok: false; name: string }

/** The reader's own check of a worktree link did not match the server's. */
export class GitLinkChanged extends Error {
  override name = 'GitLinkChanged'
}
