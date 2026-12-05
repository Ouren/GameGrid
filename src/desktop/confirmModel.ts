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
import type { CommentSnapshot, HeldField, HeldWhy, IssueSnapshot, MilestoneSnapshot, WriteArgs, WriteOp } from '../github/writeOps'
import type { GrantView, RepoShown, WriteView } from './githubWrites'
import { showInvisible } from '../github/invisibleText'

export const FOOTNOTE = "GameGrid checks GitHub just before sending. If someone changes this on GitHub in the same moment, their change can be replaced; GitHub's history keeps it."
const NEW_ISSUE_NOTE = 'This issue is new to GameGrid: it has not written to it before. Check the number and title.'
/** What the window calls each field this Send leaves out, and why: fixed words, never a value or text from anywhere. */
const HELD_NAMES: Record<HeldField, string> = {
  title: 'Title',
  body: 'Description',
  state: 'State',
  labels: 'Labels',
  assignees: 'Assignees',
  milestone: 'Milestone',
  status: 'Status',
  priority: 'Priority',
  startDate: 'Start date',
  dueDate: 'Due date',
  effort: 'Effort',
  asset: 'Asset',
  version: 'Version',
  artReview: 'Art Review',
}
const HELD_WHY_WORDS: Record<HeldWhy, string> = { conflict: 'changed on GitHub too', 'cannot-send': 'can’t be sent' }

/** "Not sent this time: Title (changed on GitHub too), Description (can’t be sent)". undefined: nothing is left out. */
export function heldLine(held: { field: HeldField; why: HeldWhy }[] | undefined): string | undefined {
  if (!held?.length) return undefined
  return `Not sent this time: ${held.map((h) => `${HELD_NAMES[h.field]} (${HELD_WHY_WORDS[h.why]})`).join(', ')}`
}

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

const OPERATIONS: Record<WriteOp, string> = {
  'issue.create': 'Create an issue',
  'issue.update': 'Update the issue',
  'comment.create': 'Add a comment',
  'comment.update': 'Edit a comment',
  'comment.delete': 'Delete a comment',
  'milestone.create': 'Create a milestone',
  'milestone.update': 'Update the milestone',
  'milestone.delete': 'Delete a milestone',
}

const stateWords = (state: unknown, reason: unknown) => (state === 'open' ? 'Open' : `Closed as ${reason === 'not_planned' ? 'not planned' : String(reason ?? 'completed')}`)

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
  if (u.status !== undefined) out.push(block('Status', u.status, cur.status === undefined ? undefined : (cur.status ?? 'none')))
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
  const { op, args } = view
  const a = args as { title?: string; body?: string; labels?: string[]; assignees?: string[]; status?: string }
  switch (op) {
    case 'issue.create':
      return [
        block('Title', a.title!),
        block('Description', a.body!),
        block('Labels', a.labels!.map((l) => l + ((view.newLabels ?? []).includes(l) ? ' (new label)' : '')).join('\n')),
        block('Assignees', a.assignees!.join('\n')),
        ...(a.status !== undefined ? [block('Status', a.status)] : []),
        ...fieldsBlock(view),
      ]
    case 'issue.update':
      return updateBlocks(view)
    case 'comment.create':
      return [block('Comment', a.body!)]
    case 'comment.update': {
      const curBody = (view.current as CommentSnapshot | null)?.body
      const made = block('Comment', a.body!, curBody === undefined ? undefined : showInvisible(curBody))
      const diff = curBody === undefined ? undefined : diffLines(showInvisible(curBody), a.body!)
      return [diff ? { ...made, diff } : made]
    }
    case 'comment.delete': {
      const curBody = (view.current as CommentSnapshot | null)?.body ?? ''
      return [block('Comment to delete', curBody)]
    }
    case 'milestone.create': {
      const m = args as unknown as WriteArgs<'milestone.create'>
      return [
        block('Title', m.title),
        ...(m.description ? [block('Description', m.description)] : []),
        ...(m.dueOn !== undefined ? [block('Due date', m.dueOn ?? 'none')] : []),
        ...(m.state !== undefined ? [block('State', m.state === 'closed' ? 'Closed' : 'Open')] : []),
      ]
    }
    case 'milestone.update': {
      const u = args as unknown as WriteArgs<'milestone.update'>
      const cur = (view.current ?? {}) as MilestoneSnapshot
      const shown = (s: string | undefined) => (s === undefined ? undefined : showInvisible(s))
      const out: Block[] = []
      if (u.title !== undefined) out.push(block('Title', u.title, shown(cur.title)))
      if (u.description !== undefined) {
        const nextDesc = u.description ?? ''
        const curDesc = cur.description === undefined ? undefined : (cur.description ?? '')
        const made = block('Description', nextDesc, curDesc === undefined ? undefined : showInvisible(curDesc))
        const diff = curDesc === undefined ? undefined : diffLines(showInvisible(curDesc), nextDesc)
        out.push(diff ? { ...made, diff } : made)
      }
      if (u.dueOn !== undefined) {
        out.push(block('Due date', u.dueOn ?? 'none', cur.dueOn === undefined ? undefined : (cur.dueOn ?? 'none')))
      }
      if (u.state !== undefined) {
        out.push(
          block(
            'State',
            u.state === 'closed' ? 'Closed' : 'Open',
            cur.state === undefined ? undefined : cur.state === 'closed' ? 'Closed' : 'Open',
          ),
        )
      }
      return out
    }
    case 'milestone.delete': {
      const cur = (view.current ?? {}) as MilestoneSnapshot
      return [
        block('Milestone to delete', cur.title ?? ''),
        ...(cur.description ? [block('Description', cur.description)] : []),
        ...(cur.dueOn ? [block('Due date', cur.dueOn)] : []),
      ]
    }
  }
}

export function writeModel(view: WriteView): WriteModel {
  const isMilestone = view.op === 'milestone.create' || view.op === 'milestone.update' || view.op === 'milestone.delete'
  const target = isMilestone
    ? view.milestone
      ? `Milestone #${view.milestone.number} (${view.milestone.state})`
      : 'New milestone'
    : view.issue
      ? `Issue #${view.issue.number} (${view.issue.state})`
      : 'New issue'
  const githubTitle = isMilestone
    ? view.milestone
      ? showInvisible(view.milestone.title)
      : undefined
    : view.issue
      ? showInvisible(view.issue.title)
      : undefined
  return {
    kind: 'write',
    title: 'Confirm sending to GitHub',
    repo: view.repo.fullName,
    visibility: inWords(view.repo.visibility),
    sendsAs: `Sends as @${showInvisible(view.login)}`,
    operation: OPERATIONS[view.op],
    target,
    githubTitle,
    notes: [...(view.newToGameGrid ? [NEW_ISSUE_NOTE] : []), ...(heldLine(view.held) ? [heldLine(view.held)!] : [])],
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
