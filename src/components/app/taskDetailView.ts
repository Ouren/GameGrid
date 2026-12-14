/** The task page's shapes, and the change log's wording. A plain module (no 'use client'). */
import { PRIORITY_LABEL, statusWord } from './tasksView'

export interface Named {
  id: number
  name: string
}
export interface TaskOptions {
  profiles: Named[]
  /** Deleted ones: never offered, only named in what happened before. */
  formerProfiles?: Named[]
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
  /** YYYY-MM-DD or ''. */
  startDate: string
  /** A short word (one line, at most 100 characters) or ''. */
  effort: string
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
  /** 'github' when the change came from a linked issue (T2), 'sent' for a write to it, else 'local'. */
  source?: 'github' | 'local' | 'sent'
}

const FIELD_WORD: Record<string, string> = { dueDate: 'due date', startDate: 'start date', files: 'linked files', customFields: 'custom fields' }

const LIST_OF: Record<string, Exclude<keyof TaskOptions, 'formerProfiles'>> = { assignees: 'profiles', labels: 'labels', milestone: 'milestones', asset: 'assets', version: 'versions', project: 'projects' }

/** A logged value as words: ids become names where they still exist. */
function valueWord(field: string, v: unknown, options: TaskOptions): string {
  if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return 'nothing'
  if (Array.isArray(v)) return v.map((x) => valueWord(field, x, options)).join(', ')
  const list = LIST_OF[field]
  const named: Named[] = field === 'assignees' ? [...options.profiles, ...(options.formerProfiles ?? [])] : list ? options[list] : []
  if (list) return named.find((o) => o.id === Number(v))?.name ?? `#${String(v)}`
  if (field === 'status') return statusWord(String(v))
  if (field === 'priority') return PRIORITY_LABEL[String(v)] ?? String(v)
  if (field === 'files') return `file #${String(v)}`
  return typeof v === 'object' ? JSON.stringify(v).slice(0, 200) : String(v).slice(0, 300)
}

const WRITTEN_WORD: Record<string, string> = { title: 'title', body: 'description', state: 'open or closed state', labels: 'label', assignees: 'assignee' }

function formatNamedList(list: readonly unknown[]): string {
  const names = list
    .map((x) => {
      if (typeof x === 'string') return x.trim()
      if (x && typeof x === 'object') {
        const obj = x as Record<string, unknown>
        const label = obj.name ?? obj.login ?? obj.title
        if (typeof label === 'string') return label.trim()
      }
      return ''
    })
    .filter(Boolean)
  return names.length ? names.join(', ').slice(0, 300) : 'none'
}

/** The value in a write's log entry, in words: GitHub's own shape, or the one the conflict prompt showed. */
function writtenValue(logged: unknown): string {
  const wrapped = logged as { value?: unknown; unknown?: boolean } | null
  if (!wrapped || wrapped.unknown) return 'not known'
  const v = (wrapped.value ?? wrapped) as Record<string, unknown>
  if (Array.isArray(v)) return formatNamedList(v)
  if (typeof v !== 'object') return String(v).slice(0, 300)
  if (typeof v.present === 'boolean') return v.present ? 'added' : 'removed'
  if (typeof v.state === 'string') return v.state === 'open' ? 'open' : v.stateReason === 'not_planned' ? 'closed as won’t do' : 'closed as done'
  const text = v.text ?? v.title ?? v.body
  if (typeof text === 'string') return text === '' ? '(empty)' : text.slice(0, 300)
  const list = v.labels ?? v.assignees
  if (Array.isArray(list)) return formatNamedList(list)
  return JSON.stringify(v).slice(0, 200)
}

/**
 * "remote:<field>[:element][:unsure|:mine-kept]" and "remote-created": the entries a write to a linked
 * issue leaves (tracker-neutral names). "github:" and "github-created" are the same entries as early 1.1
 * builds named them.
 */
const WRITE_PREFIXES = ['remote:', 'github:']
function writeEntryText(e: ChangeEntry): string | null {
  if (e.field === 'remote-created' || e.field === 'github-created') {
    const made = e.to as { repo?: string; number?: number } | null
    return `Created issue ${made?.repo ?? ''}#${made?.number ?? '?'} on GitHub`
  }
  if (!WRITE_PREFIXES.some((p) => e.field.startsWith(p))) return null
  const parts = e.field.split(':').slice(1)
  const last = parts[parts.length - 1]
  const how = last === 'unsure' || last === 'mine-kept' ? parts.pop() : undefined
  const [field = '', ...rest] = parts
  const element = rest.join(':')
  const name = `${WRITTEN_WORD[field] ?? field}${element ? ` “${element}”` : ''}`
  if (how === 'mine-kept') return `Used GitHub’s ${name}. Yours, not sent, was: ${writtenValue(e.to)}`
  if (how === 'unsure') return `Sent the ${name} to GitHub and got no answer. Yours was: ${writtenValue(e.to)}`
  if (element) return `Saved to GitHub: ${name} ${writtenValue(e.to)}`
  return `Saved the ${name} to GitHub: ${writtenValue(e.to)} (it replaced: ${writtenValue(e.from)})`
}

export function changeText(e: ChangeEntry, options: TaskOptions): string {
  const written = writeEntryText(e)
  if (written) return written
  if (e.field === 'create') return 'Created the task'
  if (e.field === 'delete') return 'Deleted the task'
  if (e.field === 'description') return 'Edited the description'
  return `Changed ${FIELD_WORD[e.field] ?? e.field} from ${valueWord(e.field, e.from, options)} to ${valueWord(e.field, e.to, options)}`
}
