/**
 * What main's two GitHub windows show (docs/integrations/github-two-way-sync.md, revision 7, \u00A75),
 * as plain data for a page that only ever sets text. Pure.
 *
 *  - The repo, issue number and operation are GameGrid's own words around main's reads.
 *  - The new text is shown in full, exactly as it will be sent (hidden characters, which the checks
 *    refuse, would be written out too).
 *  - GitHub's own text (titles, current values) and warnings, which quote text, have their hidden
 *    characters written out. The page shows each isolated (dir=auto).
 */
import type { FieldValue, IssueSnapshot, WriteArgs, WriteOp } from '../github/writeOps'
import type { GrantView, RepoShown, WriteView } from './githubWrites'
import { showInvisible } from '../github/invisibleText'

export const FOOTNOTE = "GameGrid checks GitHub just before sending. If someone changes this on GitHub in the same moment, their change can be replaced; GitHub's history keeps it."
const NEW_ISSUE_NOTE = 'This issue is new to GameGrid: it has not written to it before. Check the number and title.'
/** Past this many line pairs, no diff is made; the current and new texts are still shown in full. */
const MAX_DIFF_CELLS = 4_000_000

export interface DiffLine {
  sign: ' ' | '+' | '-'
  text: string
}

export interface Block {
  label: string
  /** Exactly what will be sent. */
  text: string
  lines: number
  characters: number
  /** What GitHub holds now, hidden characters written out. */
  current?: string
  diff?: DiffLine[]
}

export interface WriteModel {
  kind: 'write'
  title: string
  repo: string
  visibility: string
  sendsAs: string
  operation: string
  target: string
  /** The issue's title as GitHub holds it. */
  githubTitle: string | undefined
  notes: string[]
  warnings: string[]
  blocks: Block[]
  footnote: string
  confirmLabel: 'Send'
}

export interface GrantModel {
  kind: 'grant'
  title: string
  sendsAs: string
  repos: { name: string; visibility: string; owner: string }[]
  confirmLabel: 'Allow'
}

export type ConfirmModel = WriteModel | GrantModel

export const MIN_WINDOW_HEIGHT = 260

/** The window's height for what its page needs: never tiny, never past its usual size or the screen. */
export function windowHeight(needed: unknown, kind: ConfirmModel['kind'], screenHeight: number): number {
  const usual = kind === 'write' ? 720 : 480
  const most = Math.max(MIN_WINDOW_HEIGHT, Math.min(usual, Math.floor(screenHeight) - 80))
  if (typeof needed !== 'number' || !Number.isFinite(needed)) return most
  return Math.min(most, Math.max(MIN_WINDOW_HEIGHT, Math.ceil(needed)))
}

const inWords = (visibility: RepoShown['visibility']) => (visibility === 'private' ? 'private' : visibility.toUpperCase())

const OPERATIONS: Record<Exclude<WriteOp, 'issue.setState'>, string> = {
  'issue.create': 'Create an issue',
  'issue.setTitle': 'Change the title',
  'issue.setBody': 'Change the description',
  'issue.labels.add': 'Add a label',
  'issue.labels.remove': 'Remove a label',
  'issue.assignees.add': 'Assign someone',
  'issue.assignees.remove': 'Unassign someone',
  'issue.update': 'Update the issue',
}

function operationOf(op: WriteOp, args: Record<string, unknown>): string {
  if (op !== 'issue.setState') return OPERATIONS[op]
  if (args.state === 'open') return 'Reopen the issue'
  return args.stateReason === 'not_planned' ? 'Close the issue as not planned' : 'Close the issue as completed'
}

const stateWords = (state: unknown, reason: unknown) => (state === 'open' ? 'Open' : `Closed as ${reason === 'not_planned' ? 'not planned' : String(reason ?? 'completed')}`)

function currentText(current: FieldValue | null): string | undefined {
  if (!current) return undefined
  if ('title' in current) return showInvisible(current.title)
  if ('body' in current) return showInvisible(current.body)
  if ('state' in current) return stateWords(current.state, current.stateReason)
  return ('labels' in current ? current.labels : current.assignees).map(showInvisible).join('\n')
}

/** A line diff by longest common subsequence; undefined for texts too long to compare line by line. */
function diffLines(before: string, after: string): DiffLine[] | undefined {
  const a = before.split('\n')
  const b = after.split('\n')
  const width = b.length + 1
  if ((a.length + 1) * width > MAX_DIFF_CELLS) return undefined
  const common = new Uint32Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) common[i * width + j] = a[i] === b[j] ? common[(i + 1) * width + j + 1]! + 1 : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!)
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ sign: ' ', text: a[i]! })
      i++
      j++
    } else if (i < a.length && (j >= b.length || common[(i + 1) * width + j]! >= common[i * width + j + 1]!)) out.push({ sign: '-', text: a[i++]! })
    else out.push({ sign: '+', text: b[j++]! })
  }
  return out
}

/** The new text passed the checks, so writing out hidden characters changes nothing: a second layer. */
const block = (label: string, text: string, current?: string): Block => ({ label, text: showInvisible(text), lines: text === '' ? 0 : text.split('\n').length, characters: text.length, ...(current === undefined ? {} : { current }) })

/** The Issue Field values a write sets, one line each: the field's name, what it holds now (an update), and the new value. */
function fieldsBlock(view: WriteView): Block[] {
  const changes = view.fieldChanges ?? []
  if (!changes.length) return []
  const shown = (v: string | number | null) => (v === null ? '(not set)' : showInvisible(String(v)))
  const lines = changes.map((c) => `${showInvisible(c.name)}: ${view.issue ? shown(c.from) + ' \u2192 ' : ''}${c.to === null ? '(clear)' : shown(c.to)}`)
  return [block('Fields', lines.join('\n'))]
}

/** An update, field by field: what it sets, and what GitHub holds now. */
function updateBlocks(view: WriteView): Block[] {
  const { args, current, newLabels = [], milestoneTitle } = view
  const u = args as unknown as WriteArgs<'issue.update'>
  const cur = (current ?? {}) as IssueSnapshot
  const shown = (s: string | undefined) => (s === undefined ? undefined : showInvisible(s))
  const out: Block[] = []
  if (u.title !== undefined) out.push(block('Title', u.title, shown(cur.title)))
  if (u.body !== undefined) {
    const made = block('Description', u.body, shown(cur.body))
    const diff = cur.body === undefined ? undefined : diffLines(showInvisible(cur.body), u.body)
    out.push(diff ? { ...made, diff } : made)
  }
  if (u.state) out.push(block('State', stateWords(u.state.state, u.state.stateReason), cur.state ? stateWords(cur.state.state, cur.state.stateReason) : undefined))
  if (u.milestone !== undefined) out.push(block('Milestone', u.milestone === null ? 'none' : (milestoneTitle ?? String(u.milestone)), cur.milestone === undefined ? undefined : (cur.milestone === null ? 'none' : showInvisible(cur.milestone))))
  if (u.labelsAdd.length || u.labelsRemove.length) {
    const lines = [...u.labelsAdd.map((l) => '+ ' + l + (newLabels.includes(l) ? ' (new label)' : '')), ...u.labelsRemove.map((l) => '- ' + l)]
    out.push(block('Labels', lines.join('\n'), cur.labels?.map(showInvisible).join('\n')))
  }
  if (u.assigneesAdd.length || u.assigneesRemove.length) {
    const lines = [...u.assigneesAdd.map((l) => '+ ' + l), ...u.assigneesRemove.map((l) => '- ' + l)]
    out.push(block('Assignees', lines.join('\n'), cur.assignees?.map(showInvisible).join('\n')))
  }
  out.push(...fieldsBlock(view))
  return out
}

function blocksOf(view: WriteView): Block[] {
  const { op, args, current } = view
  const a = args as { title?: string; body?: string; label?: string; login?: string; labels?: string[]; assignees?: string[]; state?: string; stateReason?: string | null }
  const now = op === 'issue.update' ? undefined : currentText(current as FieldValue | null)
  switch (op) {
    case 'issue.create':
      return [
        block('Title', a.title!),
        block('Description', a.body!),
        block('Labels', a.labels!.map((l) => l + ((view.newLabels ?? []).includes(l) ? ' (new label)' : '')).join('\n')),
        block('Assignees', a.assignees!.join('\n')),
        ...fieldsBlock(view),
      ]
    case 'issue.update':
      return updateBlocks(view)
    case 'issue.setTitle':
      return [block('New title', a.title!, now)]
    case 'issue.setBody': {
      const made = block('New description', a.body!, now)
      const diff = now === undefined ? undefined : diffLines(now, a.body!)
      return [diff ? { ...made, diff } : made]
    }
    case 'issue.setState':
      return [block('New state', stateWords(a.state, a.stateReason), now)]
    case 'issue.labels.add':
      return [block('Label to add', a.label!, now)]
    case 'issue.labels.remove':
      return [block('Label to remove', a.label!, now)]
    case 'issue.assignees.add':
      return [block('Person to assign', a.login!, now)]
    case 'issue.assignees.remove':
      return [block('Person to unassign', a.login!, now)]
  }
}

export function writeModel(view: WriteView): WriteModel {
  return {
    kind: 'write',
    title: 'Confirm sending to GitHub',
    repo: view.repo.fullName,
    visibility: inWords(view.repo.visibility),
    sendsAs: `Sends as @${showInvisible(view.login)}`,
    operation: operationOf(view.op, view.args),
    target: view.issue ? `Issue #${view.issue.number} (${view.issue.state})` : 'New issue',
    githubTitle: view.issue ? showInvisible(view.issue.title) : undefined,
    notes: view.newToGameGrid ? [NEW_ISSUE_NOTE] : [],
    warnings: view.warnings.map(showInvisible),
    blocks: blocksOf(view),
    footnote: FOOTNOTE,
    confirmLabel: 'Send',
  }
}

export function grantModel(view: GrantView): GrantModel {
  return {
    kind: 'grant',
    title: 'Allow GameGrid to write',
    sendsAs: `Sends as @${showInvisible(view.login)}`,
    repos: view.repos.map((r) => ({ name: r.fullName, visibility: inWords(r.visibility), owner: r.ownerType === 'User' ? 'Personal account' : showInvisible(r.ownerType) })),
    confirmLabel: 'Allow',
  }
}
