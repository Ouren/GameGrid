/** The task page's shapes, and the change log's wording. A plain module (no 'use client'). */
import { PRIORITY_LABEL, statusWord } from './tasksView'

export interface Named {
  id: number
  name: string
}
export interface TaskOptions {
  profiles: Named[]
  labels: (Named & { color: string })[]
  milestones: Named[]
  assets: Named[]
  versions: Named[]
  projects: Named[]
}
export interface TaskFile extends Named {
  relPath: string
}
export interface TaskDetailData {
  id: number
  /** The never-reused number behind GGT-<ref> and the change log. */
  ref: number
  projectId: number
  title: string
  description: Record<string, unknown> | null
  status: string
  priority: string
  dueDate: string
  /** The pre-T1 free-text owner: read-only. */
  owner: string
  assignees: number[]
  labels: number[]
  milestoneId: number | null
  assetId: number | null
  versionId: number | null
  files: TaskFile[]
  customFields: Record<string, unknown>
  updatedAt: string
}

export interface ChangeEntry {
  id: number
  at: string
  who: string | null
  field: string
  from: unknown
  to: unknown
  /** 'github' when the change came from a linked issue (T2), else 'local'. */
  source?: 'github' | 'local'
}

const FIELD_WORD: Record<string, string> = { dueDate: 'due date', files: 'linked files', customFields: 'custom fields' }

const LIST_OF: Record<string, keyof TaskOptions> = { assignees: 'profiles', labels: 'labels', milestone: 'milestones', asset: 'assets', version: 'versions', project: 'projects' }

/** A logged value as words: ids become names where they still exist. */
function valueWord(field: string, v: unknown, options: TaskOptions): string {
  if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return 'nothing'
  if (Array.isArray(v)) return v.map((x) => valueWord(field, x, options)).join(', ')
  const list = LIST_OF[field]
  if (list) return options[list].find((o) => o.id === Number(v))?.name ?? `#${String(v)}`
  if (field === 'status') return statusWord(String(v))
  if (field === 'priority') return PRIORITY_LABEL[String(v)] ?? String(v)
  if (field === 'files') return `file #${String(v)}`
  return typeof v === 'object' ? JSON.stringify(v).slice(0, 200) : String(v).slice(0, 300)
}

export function changeText(e: ChangeEntry, options: TaskOptions): string {
  if (e.field === 'create') return 'Created the task'
  if (e.field === 'delete') return 'Deleted the task'
  if (e.field === 'description') return 'Edited the description'
  return `Changed ${FIELD_WORD[e.field] ?? e.field} from ${valueWord(e.field, e.from, options)} to ${valueWord(e.field, e.to, options)}`
}
