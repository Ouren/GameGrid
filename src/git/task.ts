/** What the server sends the git worker (src/jobs/workers/git.worker.ts). Plain data only. */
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
