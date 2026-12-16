/** Client-safe TypeScript interfaces for the Team Production Ledger UI (`TeamLedgerPanel`). */

export interface LedgerCounts {
  assets: number
  versions: number
  notes: number
  waivers: number
  tagOverrides: number
}

export interface LedgerDiffSummary {
  additions: {
    assets: number
    versions: number
    notes: number
    waivers: number
    tagOverrides: number
  }
  updates: {
    assets: number
    versions: number
    tagOverrides: number
  }
  conflicts: {
    kind: 'asset-status' | 'version-review' | 'tag-override'
    key: string
    localValue: string
    incomingValue: string
  }[]
  unchangedCount: number
}

export interface LedgerApplySummary {
  createdAssets: number
  updatedAssets: number
  createdVersions: number
  updatedReviews: number
  createdNotes: number
  createdWaivers: number
  appliedTagOverrides: number
  conflictsSkipped: number
}

export interface GitRepoLedgerStatus {
  sourceId: string
  sourceName: string
  repoPath: string
  hasLedgerBranch: boolean
  oid?: string
  remoteCounts?: LedgerCounts
}

export interface LedgerStatusResponse {
  project: { id: number; name: string }
  localCounts: LedgerCounts
  repos: GitRepoLedgerStatus[]
}
