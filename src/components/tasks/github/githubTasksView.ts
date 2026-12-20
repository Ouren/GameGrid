/**
 * What the GitHub task screens say (T2 S3, contract §4 and §7). Plain functions and types, so they
 * can be tested without a browser. The routes' answers are the shapes in src/tasks/httpSync.ts.
 */
import type { TaskSyncView } from '@/tasks/sync/screenTypes'

export interface ConnectionRepo {
  /** Added while edits were on, and not granted yet: read, never written. */
  noGrant?: true
  fullName: string
  repoId: number
  /** Its last read, from the sync's own record (the list routes add it). */
  sync?: RepoSyncView
}

/** One repo's last read: when it last worked, its error until a read works again, or never read yet. */
export interface RepoSyncView {
  lastSyncedAt: string | null
  error: { kind: string; at: string | null } | null
  unread: boolean
}

/** How many of the mirror's issues an import would bring in now (the import's own count). */
export interface ImportableView {
  count: number
  openCount?: number
  capped: boolean
  byRepo: Record<string, number>
  openByRepo?: Record<string, number>
}

export interface LoginMapEntry {
  login: string
  profile: number
}

export type AutoImportMode = 'off' | 'open' | 'all'

export const AUTO_IMPORT_LABELS: Record<AutoImportMode, string> = {
  open: 'Auto-sync open issues',
  all: 'Auto-sync all issues',
  off: 'Manual import only',
}

/** A connection as GET /runtime/task-connections answers it. */
export interface TaskConnection {
  /** 'two-way': edits to the tracker were turned on. Whether they are allowed now is `edits` and each repo's noGrant. */
  mode?: string
  /** Automatic issue import preference stored per connection. */
  autoImport?: AutoImportMode
  /** Tracker provider id ('github', 'gitlab', 'forgejo', 'gitea', ...). */
  provider?: string
  /** Optional base URL for self-hosted trackers. */
  instanceUrl?: string | null
  /** What main says now; 'unknown' when it could not be asked. */
  edits?: 'off' | 'on' | 'stopped' | 'unknown'
  id: number
  project: number
  accountId: string
  repos: ConnectionRepo[]
  pollSec: number
  loginMap: LoginMapEntry[]
  state: string
  lastPolledAt: string | null
  lastError: string | null
  /** Why GameGrid's last read of the GitHub Issue Fields failed; null when it worked or none ran. */
  fieldsError?: { kind: string; status?: number; needs?: string; at: string } | null
  /** Issues read from GitHub that aren't tasks yet. */
  importable?: ImportableView
  /** The Issue Fields GameGrid looks for that GitHub lacks (by key), or has with a type it can't use. */
  fieldsOnGithub?: { read: boolean; missing: string[]; wrong: { field: string; name: string; is: string; needs: string }[] }
}

/** The Issue Fields GameGrid looks for by name, in Settings' order. */
const ISSUE_FIELD_NAMES: Record<string, string> = { priority: 'Priority', startDate: 'Start date', dueDate: 'Due date', effort: 'Effort', asset: 'Asset', version: 'Version', artReview: 'Art Review' }
const FIELD_TYPE_WORDS: Record<string, string> = { text: 'text', date: 'a date', single_select: 'a single select', multi_select: 'a multi-select', number: 'a number' }

/**
 * Which Issue Fields GitHub lacks, in words, for Settings: those values stay in GameGrid until the field exists.
 * null: every field is there, or the fields weren't read (fieldsErrorText says that).
 */
export function missingIssueFieldsText(f: TaskConnection['fieldsOnGithub']): string | null {
  if (!f?.read) return null
  const lines: string[] = []
  if (f.missing.length) {
    const names = f.missing.map((k) => `“${ISSUE_FIELD_NAMES[k] ?? k}”`)
    const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]!}`
    lines.push(`GitHub has no ${list} issue ${names.length === 1 ? 'field' : 'fields'}, so ${names.length === 1 ? 'that value stays' : 'those values stay'} in GameGrid. Add ${names.length === 1 ? 'it' : 'them'} on GitHub to send ${names.length === 1 ? 'it' : 'them'}.`)
  }
  for (const w of f.wrong) lines.push(`GitHub’s “${w.name}” field is ${FIELD_TYPE_WORDS[w.is] ?? w.is}; GameGrid needs ${FIELD_TYPE_WORDS[w.needs] ?? w.needs}, so it stays in GameGrid.`)
  return lines.length ? lines.join(' ') : null
}

export interface RemoteItemView {
  repo: string
  number: number
  kind: string
  state: string
  title: string
  url: string
  labels: string[]
  assignees: string[]
  milestone: string | null
  missing: boolean
  body: Record<string, unknown> | null
}

export interface TaskPullView {
  repo: string
  number: number
  title: string
  state: string
  url: string
  closes: boolean
  review?: 'none' | 'approved' | 'changes' | 'pending'
  checks?: 'none' | 'pass' | 'fail' | 'running'
  unavailable?: boolean
  waitingUntil?: string
}

/** GET /runtime/tasks/:id/github */
export interface TaskGithubData {
  link: { syncState: string; linkedAt: string | null; lastSyncedAt: string | null; lastError: string | null; connection: number } | null
  item: RemoteItemView | null
  pulls: TaskPullView[]
  commits: { oid: string; subject: string; authorName: string; authoredAt: string; closes: boolean }[]
  willClose: string[]
  /** ISO timestamp when tracker rate budget is exhausted during PR/status polling. */
  waitingUntil?: string
  /** The task's fields against its issue, and what Send needs (null when the task has no tracker to send to). */
  sync?: TaskSyncView | null
}

/** One field a link would replace (POST /runtime/tasks/:id/link with dryRun). */
export interface FieldChange {
  field: 'title' | 'description' | 'status' | 'assignees'
  from: unknown
  to: unknown
}

export interface LinkPreview {
  linked: boolean
  changes: FieldChange[]
  item: { repo: string; number: number; title: string; url: string; kind: string; state: string }
}

/** POST /runtime/task-connections/:id/import's filter. */
export interface ImportFilterView {
  repo?: string
  state: 'open' | 'closed' | 'all'
  labels?: string[]
  milestone?: string
}

export interface ImportPreview {
  count: number
  skippedLinked: number
  capped: boolean
  first: { repo: string; number: number; title: string }[]
  created?: number
  failed?: number
  failures?: { number: number; error: string }[]
}

export const issueRef = (repo: string, number: number) => `${repo}#${number}`

/** The link's state, in words. */
export function syncStateText(link: NonNullable<TaskGithubData['link']>, item: RemoteItemView | null): { text: string; attention: boolean } {
  if (link.syncState === 'remote-missing' || item?.missing) return { text: 'Missing on GitHub: the issue was deleted, moved or made private. The task is kept as it is.', attention: true }
  if (link.syncState === 'error') return { text: `The last update from GitHub could not be applied${link.lastError ? ` (${link.lastError})` : ''}. It is tried again by itself.`, attention: true }
  return { text: link.lastSyncedAt ? `Up to date with GitHub as of ${when(link.lastSyncedAt)}.` : 'Linked to GitHub.', attention: false }
}

/** A connection's state, in words. */
export function connectionStateText(c: TaskConnection): { text: string; attention: boolean } {
  const polled = c.lastPolledAt ? ` Last checked ${when(c.lastPolledAt)}.` : ' Not checked yet.'
  if (c.lastError?.startsWith('rate_limited until ')) {
    return { text: `GitHub asked GameGrid to wait. Sync starts again by itself after ${when(c.lastError.slice('rate_limited until '.length))}.`, attention: false }
  }
  switch (c.state) {
    case 'polling':
      return { text: 'Checking GitHub now…', attention: false }
    case 'needs-signin':
      return { text: 'GitHub needs you to sign in again before this project can sync.', attention: true }
    case 'paused':
      return c.lastError === 'account-changed'
        ? { text: 'Paused: a different GitHub account is signed in than the one that connected this project. Sign in with that account, or disconnect and connect again.', attention: true }
        : { text: `Paused after repeated failures.${polled} Sync now tries again.`, attention: true }
    case 'error':
      return { text: `The last check failed${c.lastError ? ` (${c.lastError})` : ''}.${polled}`, attention: true }
    default:
      return { text: c.lastError ? `Synced, with a problem: ${c.lastError}.${polled}` : `Syncing every ${Math.round(c.pollSec / 60)} minutes while GameGrid is open.${polled}`, attention: Boolean(c.lastError) }
  }
}

/** The line that says whether edits to GitHub are allowed now, as main has it: never more than main grants. */
export function editsText(c: TaskConnection): string {
  if (c.mode !== 'two-way') return 'GameGrid only reads from GitHub.'
  if (c.edits === 'stopped') return 'All writing to GitHub is stopped.'
  if (c.edits === 'unknown') return 'GameGrid couldn’t check whether edits to GitHub are allowed. Reload the page to try again.'
  const lost = c.repos.filter((r) => r.noGrant).length
  if (!lost) return 'Edits to GitHub are allowed for this connection.'
  if (lost < c.repos.length) return 'Edits to GitHub are allowed for some of these repositories. Allow the others above.'
  return 'Edits to GitHub are on, but not allowed for any repository now. Signing out of GitHub ends the permission: allow them again above.'
}

/** What Settings says when the Issue Fields couldn't be read, and what to do about it. null: nothing to say. */
export function fieldsErrorText(e: TaskConnection['fieldsError']): string | null {
  if (!e) return null
  const status = e.status !== undefined ? ` (${e.status})` : ''
  const why: Record<string, string> = {
    unauthorized: `GitHub needs you to sign in again${status}.`,
    not_configured: 'GitHub sign-in isn’t set up.',
    forbidden: `GitHub refused the read${status}.${e.needs ? ` It needs ${e.needs}.` : ''} Sign in again, or check the App’s Issue fields permission.`,
    not_found: `GitHub answered “not found”${status}. Sign in again, or check the App’s Issue fields permission.`,
    refused: 'GameGrid’s own GitHub connection didn’t allow the read. Update GameGrid.',
    rate_limited: `GitHub asked GameGrid to wait${status}. Try again later.`,
    network: `GitHub couldn’t be reached${status}. Try again.`,
  }
  return `GameGrid can’t read your Issue Fields: ${why[e.kind] ?? `something unexpected came back (${e.kind}${e.status !== undefined ? `, ${e.status}` : ''}). Try again.`}`
}

/** Why one repo's last read failed, in plain words. */
export function repoErrorText(kind: string): string {
  const why: Record<string, string> = {
    not_found: 'GitHub can’t find this repository. It may have been deleted, renamed or made private, or the GitHub App can’t see it.',
    forbidden: 'GitHub refused to show this repository’s issues. Check that the GitHub App can read it.',
    unauthorized: 'GitHub needs you to sign in again.',
    network: 'GitHub couldn’t be reached.',
    rate_limited: 'GitHub asked GameGrid to wait.',
    too_large: 'GitHub sent more than GameGrid reads at once.',
    corrupt: 'GitHub sent an answer GameGrid couldn’t read.',
    refused: 'GameGrid’s own GitHub connection didn’t allow the read. Update GameGrid.',
    not_configured: 'GitHub sign-in isn’t set up.',
    store_unavailable: 'GameGrid couldn’t open its saved GitHub sign-in.',
    internal: 'Something went wrong in GameGrid while saving what was read.',
  }
  return why[kind] ?? `Something unexpected came back (${kind}).`
}

/** One repo's line under the connection: when it was last read, or why not. `unread`: offer Sync now. */
export function repoSyncText(r: ConnectionRepo): { text: string; attention: boolean; unread: boolean } {
  const s = r.sync
  if (!s) return { text: '', attention: false, unread: false }
  if (s.unread) return { text: 'Not read yet', attention: false, unread: true }
  const last = s.lastSyncedAt ? `Last synced ${when(s.lastSyncedAt)}.` : 'Not synced yet.'
  if (s.error) return { text: `The last sync failed${s.error.at ? ` (${when(s.error.at)})` : ''}: ${repoErrorText(s.error.kind)} ${last}`, attention: true, unread: false }
  return { text: last, attention: false, unread: false }
}

/**
 * The import offer: null when every issue read is a task already. Just after one repo was added, it offers
 * that repo's issues (the import opens with it chosen); otherwise every connected repo's. The count is the
 * import's own, for open and closed issues alike.
 */
export function importOffer(i: ImportableView | undefined, added: readonly string[] = []): { repo: string; count: number; text: string } | null {
  if (!i || i.count < 1) return null
  const repo = added.length === 1 && (i.byRepo[added[0]!] ?? 0) > 0 ? added[0]! : ''
  const count = repo ? i.byRepo[repo]! : i.count
  return { repo, count, text: `Import ${count} ${count === 1 ? 'issue' : 'issues'} as tasks` }
}

const STATUS_WORD: Record<string, string> = { backlog: 'Backlog', todo: 'To do', 'in-progress': 'In progress', 'in-review': 'In review', blocked: 'Blocked', done: 'Done', cancelled: 'Cancelled' }

/** One replaced field of the link preview, in words. Profile names come from `names`. */
export function changeLine(c: FieldChange, names: Map<number, string>): string {
  const people = (v: unknown) => {
    const ids = Array.isArray(v) ? v.map(Number) : []
    return ids.length ? ids.map((id) => names.get(id) ?? `profile ${id}`).join(', ') : 'nobody'
  }
  switch (c.field) {
    case 'title':
      return `Title: “${String(c.from ?? '')}” becomes “${String(c.to ?? '')}”`
    case 'description':
      return c.to ? (c.from ? 'Description: replaced by the issue’s text' : 'Description: set to the issue’s text') : 'Description: cleared (the issue has no text)'
    case 'status':
      return `Status: ${STATUS_WORD[String(c.from)] ?? String(c.from)} becomes ${STATUS_WORD[String(c.to)] ?? String(c.to)}`
    case 'assignees':
      return `Assignees: ${people(c.from)} become ${people(c.to)}`
  }
}

/**
 * The replaced description kept in a task's history (contract §4.5): the old document itself, or
 * `{ truncated: true, doc }` when it was over 64 KB. Anything else (an older entry, a local edit,
 * which keeps no text) gives null.
 */
export function oldDescriptionOf(from: unknown): { doc: Record<string, unknown>; truncated: boolean } | null {
  if (!from || typeof from !== 'object' || Array.isArray(from)) return null
  const v = from as Record<string, unknown>
  if (v.truncated === true) return isDoc(v.doc) ? { doc: v.doc, truncated: true } : null
  return isDoc(v) ? { doc: v, truncated: false } : null
}

const isDoc = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v) && (v as { type?: unknown }).type === 'doc'

/** Repos for the picker: those already chosen first, then matching folder remotes, then by name. */
export function sortRepos(repos: ConnectionRepo[], chosen: ConnectionRepo[], suggested: readonly string[] = []): ConnectionRepo[] {
  const picked = new Set(chosen.map((r) => r.repoId))
  const matched = new Set(suggested.map((s) => s.toLowerCase()))
  return [...repos].sort(
    (a, b) =>
      Number(picked.has(b.repoId)) - Number(picked.has(a.repoId)) ||
      Number(matched.has(b.fullName.toLowerCase())) - Number(matched.has(a.fullName.toLowerCase())) ||
      a.fullName.localeCompare(b.fullName),
  )
}

export const REPO_MAX = 20

function when(iso: string): string {
  const t = Date.parse(iso)
  return Number.isFinite(t) ? new Date(t).toLocaleString() : iso
}

/** One commit that mentions the issue: "abc1234 Subject (author, date), will close it". */
export function commitLine(c: TaskGithubData['commits'][number]): string {
  const date = Number.isFinite(Date.parse(c.authoredAt)) ? new Date(c.authoredAt).toLocaleDateString() : ''
  const meta = [c.authorName, date].filter(Boolean).join(', ')
  return `${c.oid.slice(0, 7)} ${c.subject}${meta ? ` (${meta})` : ''}${c.closes ? ', will close it' : ''}`
}

/**
 * The login matches to save, and the rows with only one half filled in, which are not saved and are
 * named in the message instead of being dropped without a word (UX review of S3, item 5).
 */
export function splitLoginRows(rows: { login: string; profile: string }[]): { loginMap: LoginMapEntry[]; half: { login: string; profile: string }[] } {
  const half = rows.filter((r) => Boolean(r.login.trim()) !== Boolean(r.profile))
  const loginMap = rows.filter((r) => r.login.trim() && r.profile).map((r) => ({ login: r.login.trim(), profile: Number(r.profile) }))
  return { loginMap, half }
}

/** What Save matches says when some rows were left half filled in. */
export function halfRowsText(saved: number, half: { login: string }[]): string {
  const names = half.map((h) => h.login.trim() || '(no user)').join(', ')
  return `Saved ${saved} match${saved === 1 ? '' : 'es'}. ${half.length} row${half.length === 1 ? ' needs' : 's need'} both a GitHub user and a profile and ${half.length === 1 ? 'was' : 'were'} not saved: ${names}.`
}
