/**
 * Client-safe binary VCS lock types and display labels (Git LFS, Perforce, Unity VCS).
 * Zero Node imports — safe in browser bundles.
 */

export type VcsLockProvider = 'git-lfs' | 'perforce' | 'plastic'

export const VCS_PROVIDER_LABELS: Readonly<Record<VcsLockProvider, string>> = {
  'git-lfs': 'Git LFS',
  perforce: 'Perforce',
  plastic: 'Unity VCS',
}

export interface VcsLockEntry {
  provider: VcsLockProvider
  sourceId: string
  /** Forward-slash root-relative path inside the folder source (never absolute). */
  relPath: string
  /** Resolved `files` collection ID when indexed, else null. */
  fileId: number | null
  owner: string
  detail?: string
  exclusive: boolean
  isMine?: boolean
  lockedAt?: string
}

export interface VcsProviderStatus {
  provider: VcsLockProvider
  sourceId: string
  sourceName: string
  detected: boolean
  available: boolean
  lockCount: number
  error?: string
}

export interface VcsLocksSnapshot {
  checkedAt: string
  locks: VcsLockEntry[]
  providers: VcsProviderStatus[]
}
