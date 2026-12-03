/**
 * The Send plan (docs/integrations/github-hybrid-tasks.md): for one task, what a Send or a Create
 * carries, what it holds back and why, and whether the task can be written at all. The page's
 * preview, the real Send and Create all ask this module, so they can't disagree. Pure: no Payload,
 * no network. The reads, main's window and the settling stay in writes.ts.
 *
 * Every hold rule lives here: a conflict, a milestone only here, custom values the writer can't send
 * yet ('not-yet'), a custom field with no definition, option or the wrong type, a description that
 * wouldn't round-trip, and open work with no step GameGrid can read.
 */
import type { NoteDoc } from '../../model/noteBody'
import { docToMarkdown, normaliseMarkdown } from '../markdownOut'
import { TASK_LIMITS } from '../constants'
import type { RawIssueFields, TrackerChanges, TrackerNotSentReason } from '../providers/types'
import { bodyIsComplete, bodyOverLimit } from './engine'
import {
  assess,
  availability,
  BLOCKED_LABEL,
  closedReason,
  customToSend,
  foldName,
  isBlockedLabel,
  isCustom,
  sendLists,
  statusRead,
  stepName,
  stepOf,
  stepOn,
  SYNC_FIELDS,
  type FieldState,
  type StepName,
  type SyncBase,
  type SyncContext,
  type SyncField,
} from './hybrid'
import type { HeldWhy } from './screenTypes'

type Doc = Record<string, unknown> & { id: number }
export type Held = { field: SyncField; why: HeldWhy }

/** A repository's milestones as last read (title and the tracker's id), or null when not known. */
export type RepoMilestones = readonly { title: string; id: number }[] | null

/** What the writer can carry, and what is known about the repository, for one plan. */
export interface WriterCaps {
  /** The writer may send custom field values (TaskWriter.customFields). */
  customFields: boolean
  /** The repository's milestones, when known; null leaves a milestone missing there to Send's own read. */
  milestones: RepoMilestones
}

// ---- whether the task can be written ------------------------------------------------------------

/** Whether a connection may write, as main or the server has it ('off': edits are off). */
export type Edits = 'off' | 'on' | 'stopped' | 'unknown'

/**
 * Why nothing can be sent, or null when it can: the one verdict for the preview, Send, Create and
 * Create's preview. Edits off or no grant for the repository, then main stopped, then main not asked,
 * then the issue itself (gone from the tracker, or a pull request).
 */
export function sendVerdict(edits: Edits, repoGranted: boolean, item?: Record<string, unknown>): TrackerNotSentReason | null {
  if (edits === 'off' || !repoGranted) return 'no-grant'
  if (edits === 'stopped') return 'stopped'
  if (edits === 'unknown') return 'grant-unknown'
  if (item?.missing) return 'not-found'
  if (item?.kind === 'pull') return 'invalid'
  return null
}

// ---- the description ---------------------------------------------------------------------------

/**
 * Whether a description can be edited here (§3.3): read in full, and GameGrid's own document of it
 * writes the same Markdown back (it round-trips). The document was made by the sync, in the Markdown
 * worker, so nothing is parsed here.
 */
export function bodyEditable(item: Doc): { ok: true } | { ok: false; why: 'cut' | 'not-read-yet' | 'does-not-round-trip' } {
  if (bodyOverLimit(item)) return { ok: false, why: 'cut' }
  if (item.bodyTruncated === true) return { ok: false, why: 'not-read-yet' }
  if (!bodyIsComplete(item)) return { ok: false, why: 'cut' }
  const doc = (item.bodyDoc ?? null) as NoteDoc | null
  const md = String(item.bodyMarkdown ?? '')
  if (!md.trim()) return { ok: true }
  if (!doc || normaliseMarkdown(docToMarkdown(doc)) !== normaliseMarkdown(md)) return { ok: false, why: 'does-not-round-trip' }
  return { ok: true }
}

// ---- a linked task ---------------------------------------------------------------------------------

export interface PlanField {
  /** The field's state as the page shows it: 'changed' is unsent here. */
  view: 'same' | 'changed' | 'conflict' | 'local-only'
  /** Why the field has no tracker side, can't be edited, or is held back. */
  note?: HeldWhy
  /** A Send (or Create) carries it. */
  sends: boolean
}

export interface LinkedPlan {
  fields: Record<SyncField, PlanField>
  /** What a Send carries, in field order. */
  sending: SyncField[]
  /** What a Send holds back: conflicts first, then the rest in field order. */
  held: Held[]
  conflicts: SyncField[]
  /**
   * The milestone goes only if the repository has one of its title, and that isn't known: a Send reads
   * the repository's milestones and plans again with them.
   */
  needsMilestones: boolean
}

export interface LinkedInput {
  base: SyncBase
  task: Doc
  /** The mirror item: as last read for the preview, read again just now for a Send. */
  item: Doc
  ctx: SyncContext
  caps: WriterCaps
}

/** The milestone a Send would set, or why not; 'unknown' when the repository's list isn't known. */
function milestoneTarget(ctx: SyncContext, repo: unknown, known: RepoMilestones): { title: string; id: number } | null | 'only-here' | 'unknown' {
  if (!ctx.milestoneTitle) return null
  // One of the tracker's milestones goes by its id, whatever it is called here.
  const entry = ctx.milestoneIn(repo)
  if (entry) return { title: entry.title, id: entry.number }
  if (!known) return 'unknown'
  // Milestones stay local unless the repository has one of that title (the owner's choice).
  const found = known.find((m) => foldName(m.title) === foldName(ctx.milestoneTitle!))
  return found ? { title: found.title, id: found.id } : 'only-here'
}

/** Why an unsent field can't go, or undefined when it can. */
function sendHold(f: SyncField, { task, item, ctx, caps }: LinkedInput): HeldWhy | undefined {
  if (f === 'description') {
    const editable = bodyEditable(item)
    return editable.ok ? undefined : editable.why
  }
  if (f === 'milestone') return milestoneTarget(ctx, item.repo, caps.milestones) === 'only-here' ? 'only-here' : undefined
  if (isCustom(f)) {
    const v = customToSend(f, task, ctx)
    return 'none' in v ? v.none : caps.customFields ? undefined : 'not-yet'
  }
  return undefined
}

/** The plan for a linked task against its issue. */
export function planLinked(input: LinkedInput): LinkedPlan {
  const { base, task, item, ctx } = input
  const states = assess(base, task, item, ctx)
  const editable = bodyEditable(item)
  const fields = {} as Record<SyncField, PlanField>
  const sending: SyncField[] = []
  const holds: Held[] = []
  let needsMilestones = false
  for (const f of SYNC_FIELDS) {
    // Open on both sides with no step GameGrid can read: the step of open work stays here, and says so.
    const stepStays = f === 'status' && states[f] === 'same' && item.state !== 'closed' && item.kind !== 'pull' && !stepOn(item)
    const s: FieldState | 'take' = stepStays ? 'local-only' : states[f]
    const hold = s === 'unsent' ? sendHold(f, input) : undefined
    const note: HeldWhy | undefined = stepStays
      ? statusRead(item)
        ? 'no-option'
        : 'no-status'
      : (availability(f, item, ctx) ?? (f === 'description' && !editable.ok ? editable.why : undefined) ?? hold)
    const sends = s === 'unsent' && !hold
    if (sends) sending.push(f)
    if (hold) holds.push({ field: f, why: hold })
    if (sends && f === 'milestone' && milestoneTarget(ctx, item.repo, input.caps.milestones) === 'unknown') needsMilestones = true
    fields[f] = { view: s === 'unsent' ? 'changed' : s === 'take' ? 'same' : s, ...(note ? { note } : {}), sends }
  }
  const conflicts = SYNC_FIELDS.filter((f) => states[f] === 'conflict')
  return { fields, sending, held: [...conflicts.map((field) => ({ field, why: 'conflict' as const })), ...holds], conflicts, needsMilestones }
}

/**
 * The changes a Send writes for `plan.sending`, worked out from `raw`, the tracker's read just before.
 * The plan must come from the same read (`item` refreshed from `raw`) and, for a milestone, with the
 * repository's milestones known (`needsMilestones` false).
 */
export function changesFor(plan: LinkedPlan, input: LinkedInput, raw: RawIssueFields): TrackerChanges {
  const { task, item, ctx } = input
  const changes: TrackerChanges = { labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] }
  const custom: { fieldId: number; value: string | number | null }[] = []
  const has = (list: string[], x: string) => list.some((y) => foldName(y) === foldName(x))
  const lists = sendLists(task, ctx, item)
  // While the status is read, the blocked label is its own, not one of the labels.
  const rawLabels = statusRead(item) ? raw.labels.filter((l) => !isBlockedLabel(l)) : raw.labels
  for (const f of plan.sending) {
    switch (f) {
      case 'title':
        changes.title = String(task.title ?? '')
        break
      case 'description':
        changes.body = (task.description ?? null) as NoteDoc | null
        break
      case 'status': {
        // Done closes as completed, cancelled as not planned; open work has its step in the built-in status.
        const closed = task.status === 'done' ? 'completed' : task.status === 'cancelled' ? 'not_planned' : null
        const remoteClosed = raw.state === 'closed' ? closedReason(raw.stateReason) : null
        if (closed !== remoteClosed) changes.state = closed ? { value: 'closed', reason: closed } : { value: 'open' }
        if (!closed && statusRead(item) && raw.status !== undefined) {
          // A reopen starts at Backlog on the tracker; otherwise only a step that differs goes.
          const want = stepName(task.status)!
          const stepNamed = (name: string) => stepOf({ ...item, statusName: name, statusCategory: null })
          if (stepNamed(changes.state ? 'Backlog' : (raw.status ?? '')) !== stepNamed(want)) changes.step = want
        }
        break
      }
      case 'assignees':
        changes.assigneesAdd = lists.logins.filter((l) => !has(raw.assignees, l))
        // Only matched logins are the task's to remove: someone with no profile here stays assigned.
        changes.assigneesRemove = raw.assignees.filter((l) => ctx.profileOf.has(foldName(l)) && !has(lists.logins, l))
        break
      case 'labels':
        changes.labelsAdd = lists.labels.filter((l) => !has(rawLabels, l))
        // Only labels the task could hold: a task keeps the first TASK_LIMITS.labels, and those past them
        // were never the task's to remove.
        changes.labelsRemove = rawLabels.slice(0, TASK_LIMITS.labels).filter((l) => !has(lists.labels, l))
        break
      case 'milestone': {
        const target = milestoneTarget(ctx, item.repo, input.caps.milestones)
        if (target === 'only-here' || target === 'unknown') throw new Error('changesFor: plan the milestone with the repository milestones known')
        changes.milestone = target
        break
      }
      default: {
        const value = customToSend(f, task, ctx)
        if (!('none' in value)) custom.push(value)
      }
    }
  }
  if (plan.sending.includes('status') && statusRead(item)) {
    // Blocked is In progress with the label; leaving it, or closing, takes the label off.
    const on = raw.labels.filter(isBlockedLabel)
    if (task.status !== 'blocked') changes.labelsRemove = [...changes.labelsRemove, ...on]
    else if (!on.length) changes.labelsAdd = [...changes.labelsAdd, BLOCKED_LABEL]
  }
  if (custom.length) changes.fields = custom
  return changes
}

// ---- a task not linked yet: Create ----------------------------------------------------------------

export interface CreateFields {
  title: string
  body: NoteDoc | null
  assignees: string[]
  labels: string[]
  custom: { fieldId: number; value: string | number | null }[]
  step?: StepName
}

export interface CreatePlan {
  /** Nothing is "changed here" before there is an issue; a field with no tracker side is local-only. */
  fields: Record<SyncField, PlanField>
  /** Exactly the fields Create gives a value, in field order: the page's pending and the answer's `sent`. */
  sending: SyncField[]
  /** What the writer's create gets. */
  create: CreateFields
}

/**
 * What Create sends for a task (§1, §3.4): the title and description; the matched logins, at most 10;
 * the labels (one the repository lacks is made by the tracker, the owner's choice), with the blocked
 * label only for a Blocked task; the step of open work (a Done or Cancelled task isn't closed by
 * Create: once linked it shows unsent, and the next Send closes the issue); and the custom field values
 * the tracker has a field and option for, only when the writer sends them. Never a milestone.
 */
export function planCreate(task: Doc, ctx: SyncContext, caps: Pick<WriterCaps, 'customFields'>): CreatePlan {
  const map = Array.isArray(ctx.conn.loginMap) ? (ctx.conn.loginMap as { login: string; profile: number }[]) : []
  const mine = new Set((Array.isArray(task.assignees) ? task.assignees : []).map((p) => Number(typeof p === 'object' && p ? (p as Doc).id : p)))
  const assignees = map.filter((e) => mine.has(Number(e.profile)) && ctx.loginOf.has(Number(e.profile))).map((e) => e.login).slice(0, 10)
  // A label named blocked is the status's: only a Blocked task sends it.
  const own = [...ctx.labelNames.values()].filter((l) => !isBlockedLabel(l))
  const labels = [...own, ...(task.status === 'blocked' ? [BLOCKED_LABEL] : [])]
  const step = stepName(task.status)
  const body = (task.description ?? null) as NoteDoc | null
  const custom: CreateFields['custom'] = []
  const fields = {} as Record<SyncField, PlanField>
  const sending: SyncField[] = []
  for (const f of SYNC_FIELDS) {
    let note: HeldWhy | undefined
    let sends = false
    if (isCustom(f)) {
      const v = customToSend(f, task, ctx)
      if ('none' in v) note = v.none
      else if (v.value !== null) {
        if (caps.customFields) {
          sends = true
          custom.push(v)
        } else note = 'not-yet'
      }
    } else if (f === 'milestone') note = ctx.milestoneTitle ? 'only-here' : undefined
    else if (f === 'title') sends = String(task.title ?? '') !== ''
    else if (f === 'description') sends = docToMarkdown(body).trim() !== ''
    else if (f === 'assignees') sends = assignees.length > 0
    else if (f === 'labels') sends = own.length > 0
    else if (f === 'status') sends = step !== null
    if (sends) sending.push(f)
    // 'not-yet' is a value that waits for the writer, not one with no tracker side.
    fields[f] = { view: note !== undefined && note !== 'not-yet' ? 'local-only' : 'same', ...(note ? { note } : {}), sends }
  }
  return { fields, sending, create: { title: String(task.title ?? ''), body, assignees, labels, custom, ...(step ? { step } : {}) } }
}
