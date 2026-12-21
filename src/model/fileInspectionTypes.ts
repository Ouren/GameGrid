/**
 * Client-safe File Inspection wire types (`src/model/fileInspectionTypes.ts`).
 * Strictly free of Payload, Node, storage, and UI-library imports so route handlers,
 * model modules, and client UI share one contract without drift or bundle leakage.
 */
import type { EnginePathHint } from '@/lib/enginePaths'
import type { FileKind } from '@/lib/fileKind'
import type { BudgetEvaluation } from '@/model/budgets'
import type { FactsBlock } from '@/model/facts'
import type { FileSpecs } from '@/model/fileSpecs'
import type { VcsLockEntry } from '@/model/vcsLockTypes'

export type ReviewStatusUi = 'pending' | 'needs-changes' | 'approved'

export interface EditableTag {
  name: string
  source: 'derived' | 'manual'
  overridden: boolean
}

export interface FileInspectorVersion {
  id: number
  number: number
  label: string
  reviewStatus: ReviewStatusUi
  assetId: number
  assetName: string
}

export interface FileInspectorPayload {
  id: number
  sourceId: string
  name: string
  relPath: string
  ext: string
  assetType: string
  class: string
  status: string
  size: number
  mtimeMs: number
  isCode: boolean
  thumbnailUrl: string | null
  subtype: string | null
  kindHint: FileKind | null
  engineHint: EnginePathHint | null
  tags: EditableTag[]
  hiddenTags: string[]
  latestVersion: FileInspectorVersion | null
  specs: FileSpecs
  budgetEval: BudgetEvaluation | null
  facts: FactsBlock[]
  vcsLock: VcsLockEntry | null
}
