/**
 * The contract for GitHub issue writes (docs/integrations/github-two-way-sync.md, revision 7, §4):
 * the closed set of named operations, their arguments, the canonical envelope main's window is drawn
 * from, and the outcomes. Shared by the server (which asks) and Electron main (which confirms, checks
 * and sends; the GitHub Czar's side). Nothing here sends anything.
 *
 * One write at a time, each confirmed in main's window: no queue, no keys, no stored approvals. There
 * is no operation to delete, archive, transfer or lock anything, to comment, or to create milestones.
 * Sets go as adds and removes. `issue.update` carries every unsent change of one issue, confirmed in
 * one window (docs/integrations/github-hybrid-tasks.md): a label it adds that the repository lacks is
 * created by GitHub. No Projects or comments.
 */
import { createHash } from 'node:crypto'

import { z } from 'zod'

import { hidesCharacters } from './invisibleText'

/** Text GameGrid may send: nothing that hides (./invisibleText.ts; emoji stay whole) and no carriage return. */
const sendable = (s: string) => !hidesCharacters(s) && !s.includes('\r')
const text = (max: number, min = 0) =>
  z
    .string()
    .min(min)
    .max(max)
    .refine(sendable, 'contains a character GameGrid never sends')
/** The longest Issue Field text value main sends; a longer one is refused, so the server holds it instead. */
export const FIELD_TEXT_MAX = 256
const oneLine = (max: number) => text(max, 1).refine((s) => !/[\r\n]/.test(s), 'must be one line')

/** GitHub's login rule: letters, digits and single hyphens, not at either end, 1–39 characters. */
const login = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/)
/** A label name: one line, 1–50 characters, never "." or ".." (the Czar's A3: URL parsing collapses them). */
const label = oneLine(50).refine((s) => s !== '.' && s !== '..', 'not a label name')
const repoId = z.number().int().positive()
const issueNumber = z.number().int().positive()
const commentId = z.number().int().positive()
const milestoneNumber = z.number().int().positive()
const isYmd = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const t = Date.parse(`${s}T00:00:00Z`)
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s
}
const milestoneDate = z.string().refine(isYmd, 'must be a real date, YYYY-MM-DD')
/**
 * Issue Field values (GitHub Issue Fields, defined on the repository's owner): the field's id, and a
 * value: text, a number, a date `YYYY-MM-DD`, or a single-select option's name; null clears it. Main
 * reads the owner's definitions itself and refuses an id or option it doesn't find there.
 */
const fieldValue = z
  .object({ fieldId: z.number().int().positive(), value: z.union([oneLine(FIELD_TEXT_MAX), z.number().finite()]).nullable() })
  .strict()
const fieldValues = z
  .array(fieldValue)
  .max(10)
  .refine((xs) => new Set(xs.map((x) => x.fieldId)).size === xs.length, 'each field once')
/**
 * GitHub's built-in issue status (public preview, REST API version 2026-03-10), the open steps only: a close or a
 * reopen stays on state and state_reason, so Done, Not planned and Duplicate are never sent as a status.
 */
export const ISSUE_STATUSES = ['Backlog', 'Todo', 'In progress', 'In review'] as const
export type IssueStatus = (typeof ISSUE_STATUSES)[number]
const folded = (xs: string[]) => xs.map((x) => x.toLowerCase())
const distinct = (xs: string[]) => new Set(folded(xs)).size === xs.length
const apart = (a: string[], b: string[]) => !folded(a).some((x) => folded(b).includes(x))

export const WRITE_ARGS = {
  'issue.create': z
    .object({ repoId, title: oneLine(256), body: text(65_536), labels: z.array(label).max(100), assignees: z.array(login).max(10), fields: fieldValues.optional(), status: z.enum(ISSUE_STATUSES).optional() })
    .strict()
    .refine((a) => distinct(a.labels) && distinct(a.assignees), 'a label or login once'),
  /** Every unsent change of one issue, in one confirmation (the hybrid task's Send). */
  'issue.update': z
    .object({
      repoId,
      number: issueNumber,
      title: oneLine(256).optional(),
      body: text(65_536).optional(),
      state: z
        .object({ state: z.enum(['open', 'closed']), stateReason: z.enum(['completed', 'not_planned']).nullable() })
        .strict()
        .refine((s) => (s.state === 'open') === (s.stateReason === null), 'a close needs a reason, a reopen none')
        .optional(),
      /** The repository's milestone number, or null to clear it. */
      milestone: z.number().int().positive().nullable().optional(),
      labelsAdd: z.array(label).max(30),
      labelsRemove: z.array(label).max(30),
      assigneesAdd: z.array(login).max(10),
      assigneesRemove: z.array(login).max(10),
      fields: fieldValues.optional(),
      /** One of the open steps. Never together with a close: a closed issue has the status of its reason. */
      status: z.enum(ISSUE_STATUSES).optional(),
    })
    .strict()
    .refine((a) => a.status === undefined || a.state?.state !== 'closed', 'a status is an open step: not with a close')
    .refine(
      (a) =>
        distinct([...a.labelsAdd, ...a.labelsRemove]) && distinct([...a.assigneesAdd, ...a.assigneesRemove]) && apart(a.labelsAdd, a.labelsRemove) && apart(a.assigneesAdd, a.assigneesRemove),
      'a label or login once, and never both added and removed',
    )
    .refine(
      (a) =>
        a.title !== undefined ||
        a.body !== undefined ||
        a.state !== undefined ||
        a.milestone !== undefined ||
        a.status !== undefined ||
        a.labelsAdd.length + a.labelsRemove.length + a.assigneesAdd.length + a.assigneesRemove.length + (a.fields?.length ?? 0) > 0,
      'an update changes something',
    ),
  'comment.create': z.object({ repoId, number: issueNumber, body: text(65_536, 1) }).strict(),
  'comment.update': z.object({ repoId, number: issueNumber, commentId, body: text(65_536, 1) }).strict(),
  'comment.delete': z.object({ repoId, number: issueNumber, commentId }).strict(),
  'milestone.create': z
    .object({
      repoId,
      title: oneLine(256),
      description: text(65_536).nullable().optional(),
      dueOn: milestoneDate.nullable().optional(),
      state: z.enum(['open', 'closed']).optional(),
    })
    .strict(),
  'milestone.update': z
    .object({
      repoId,
      number: milestoneNumber,
      title: oneLine(256).optional(),
      description: text(65_536).nullable().optional(),
      dueOn: milestoneDate.nullable().optional(),
      state: z.enum(['open', 'closed']).optional(),
    })
    .strict()
    .refine(
      (a) => a.title !== undefined || a.description !== undefined || a.dueOn !== undefined || a.state !== undefined,
      'an update changes something',
    ),
  'milestone.delete': z.object({ repoId, number: milestoneNumber }).strict(),
} as const

export type WriteOp = keyof typeof WRITE_ARGS
export const WRITE_OPS = Object.keys(WRITE_ARGS) as WriteOp[]
export type WriteArgs<O extends WriteOp> = z.infer<(typeof WRITE_ARGS)[O]>

const rawText = (max: number) => z.string().max(max)
/**
 * Several fields of one issue as GitHub holds them, for `issue.update`: exactly the fields it changes.
 * The same rules as FieldValue (a null body is '', state normalised); a milestone is its title, or null.
 */
export interface IssueSnapshot {
  title?: string
  body?: string
  state?: { state: 'open'; stateReason: null } | { state: 'closed'; stateReason: 'completed' | 'not_planned' | 'duplicate' }
  milestone?: string | null
  labels?: string[]
  assignees?: string[]
  /** Issue Field values by field id (as a string key): text, a number, a date or an option name; null when unset. */
  fields?: Record<string, string | number | null>
  /** GitHub's built-in status, by name as read; null when the issue has none. */
  status?: string | null
}
export const ISSUE_SNAPSHOT = z
  .object({
    snapshot: z
      .object({
        title: rawText(1_024).optional(),
        body: rawText(262_144).optional(),
        state: z
          .union([
            z.object({ state: z.literal('open'), stateReason: z.null() }).strict(),
            z.object({ state: z.literal('closed'), stateReason: z.enum(['completed', 'not_planned', 'duplicate']) }).strict(),
          ])
          .optional(),
        milestone: rawText(1_024).nullable().optional(),
        labels: z.array(rawText(1_024)).max(100).optional(),
        assignees: z.array(rawText(100)).max(100).optional(),
        fields: z.record(z.string().regex(/^\d+$/), z.union([rawText(1_024), z.number()]).nullable()).optional(),
        status: rawText(100).nullable().optional(),
      })
      .strict(),
  })
  .strict()

export interface CommentSnapshot {
  body: string
}
export const COMMENT_SNAPSHOT = z
  .object({
    comment: z
      .object({
        body: rawText(262_144),
      })
      .strict(),
  })
  .strict()

export function matchesCommentSnapshot(expected: CommentSnapshot, current: CommentSnapshot): boolean {
  return expected.body === current.body
}

export interface MilestoneSnapshot {
  title?: string
  description?: string | null
  dueOn?: string | null
  state?: 'open' | 'closed'
}
export const MILESTONE_SNAPSHOT = z
  .object({
    milestone: z
      .object({
        title: rawText(1_024).optional(),
        description: rawText(262_144).nullable().optional(),
        dueOn: rawText(40).nullable().optional(),
        state: z.enum(['open', 'closed']).optional(),
      })
      .strict(),
  })
  .strict()

export function updatedMilestoneFields(a: WriteArgs<'milestone.update'>): (keyof MilestoneSnapshot)[] {
  const out: (keyof MilestoneSnapshot)[] = []
  if (a.title !== undefined) out.push('title')
  if (a.description !== undefined) out.push('description')
  if (a.dueOn !== undefined) out.push('dueOn')
  if (a.state !== undefined) out.push('state')
  return out
}

export function matchesMilestoneSnapshot(
  fields: readonly (keyof MilestoneSnapshot)[],
  expected: MilestoneSnapshot,
  current: MilestoneSnapshot,
): boolean {
  for (const f of fields) {
    if (!(f in expected) || !(f in current)) return false
    if (f === 'description') {
      if ((expected.description ?? '') !== (current.description ?? '')) return false
    } else if (f === 'dueOn') {
      if ((expected.dueOn ?? null) !== (current.dueOn ?? null)) return false
    } else if (expected[f] !== current[f]) {
      return false
    }
  }
  return true
}

/** The fields an update changes, as IssueSnapshot keys. */
export function updatedFields(a: WriteArgs<'issue.update'>): (keyof IssueSnapshot)[] {
  const out: (keyof IssueSnapshot)[] = []
  if (a.title !== undefined) out.push('title')
  if (a.body !== undefined) out.push('body')
  if (a.state !== undefined) out.push('state')
  if (a.milestone !== undefined) out.push('milestone')
  if (a.labelsAdd.length || a.labelsRemove.length) out.push('labels')
  if (a.assigneesAdd.length || a.assigneesRemove.length) out.push('assignees')
  if (a.fields?.length) out.push('fields')
  if (a.status !== undefined) out.push('status')
  return out
}

/**
 * Does main's read match what the person edited from, for an update? Title, body, state and milestone
 * compare whole; labels and assignees only the presence of each element added or removed (folded).
 */
export function matchesSnapshot(args: WriteArgs<'issue.update'>, expected: IssueSnapshot, current: IssueSnapshot): boolean {
  for (const f of updatedFields(args)) {
    if (f === 'fields') {
      // Each field the update sets, compared by its own value only.
      for (const { fieldId } of args.fields ?? []) {
        const k = String(fieldId)
        if (!expected.fields || !current.fields || JSON.stringify(expected.fields[k] ?? null) !== JSON.stringify(current.fields[k] ?? null)) return false
      }
    } else if (f === 'labels' || f === 'assignees') {
      const touched = f === 'labels' ? [...args.labelsAdd, ...args.labelsRemove] : [...args.assigneesAdd, ...args.assigneesRemove]
      const has = (list: string[] | undefined, x: string) => (list ?? []).some((y) => fold(y) === fold(x))
      if (!expected[f] || !current[f] || touched.some((x) => has(expected[f], x) !== has(current[f], x))) return false
    } else if (!(f in expected) || !(f in current) || JSON.stringify(expected[f]) !== JSON.stringify(current[f])) return false
  }
  return true
}

/** GitHub's state and state_reason as one comparable value. */
export function normalState(state: 'open' | 'closed', reason: string | null | undefined): NonNullable<IssueSnapshot['state']> {
  if (state === 'open') return { state: 'open', stateReason: null }
  return { state: 'closed', stateReason: reason === 'not_planned' || reason === 'duplicate' ? reason : 'completed' }
}

const fold = (s: string) => s.toLowerCase()

/**
 * The fields a Send leaves out this time, so main's window can say so. Names from a fixed list, each with one of two
 * fixed reasons: never a value, never text from GitHub or the server. Main shows them in its own words and they do
 * not enable, block or change anything that is sent (they are outside the envelope hash).
 */
export const HELD_FIELDS = ['title', 'body', 'state', 'labels', 'assignees', 'milestone', 'status', 'priority', 'startDate', 'dueDate', 'effort', 'asset', 'version', 'artReview'] as const
export type HeldField = (typeof HELD_FIELDS)[number]
/** 'conflict': changed on GitHub too. 'cannot-send': GameGrid can't send this field (not read, no such field or option, and the like). */
export const HELD_WHY = ['conflict', 'cannot-send'] as const
export type HeldWhy = (typeof HELD_WHY)[number]
export interface Held {
  field: HeldField
  why: HeldWhy
}
const HELD = z
  .array(z.object({ field: z.enum(HELD_FIELDS), why: z.enum(HELD_WHY) }).strict())
  .max(HELD_FIELDS.length)
  .refine((xs) => new Set(xs.map((x) => x.field)).size === xs.length, 'each field once')

export interface WriteRequest<O extends WriteOp = WriteOp> {
  accountId: string
  op: O
  args: WriteArgs<O>
  /**
   * Null for a create; for `issue.update`, `{ snapshot }` with every field it changes, as the person
   * edited from. Main answers `conflict` when its own read differs (matchesSnapshot). Outside the envelope hash: it can only make main
   * stricter.
   */
  expected: { snapshot: IssueSnapshot } | { comment: CommentSnapshot } | { milestone: MilestoneSnapshot } | null
  /** What this Send leaves out, for the window's one line. Never enables or blocks anything; outside the envelope hash. */
  held?: Held[]
}

/** Validates a request from the server; throws on anything outside the closed set. */
export function parseWriteRequest(raw: unknown): WriteRequest {
  const r = z
    .object({
      accountId: z.string().min(1).max(100),
      op: z.enum(WRITE_OPS as [WriteOp, ...WriteOp[]]),
      args: z.unknown(),
      expected: z.union([ISSUE_SNAPSHOT, COMMENT_SNAPSHOT, MILESTONE_SNAPSHOT]).nullable(),
      held: HELD.optional(),
    })
    .strict()
    .parse(raw)
  if (r.op === 'issue.update') {
    const args = WRITE_ARGS['issue.update'].parse(r.args)
    const snap = r.expected && 'snapshot' in r.expected ? r.expected.snapshot : null
    if (!snap || updatedFields(args).some((f) => !(f in snap))) throw new Error('expected must be { snapshot } with every field issue.update changes')
    return { ...r, args } as WriteRequest
  }
  if (r.op === 'comment.update' || r.op === 'comment.delete') {
    const args = WRITE_ARGS[r.op].parse(r.args)
    const comment = r.expected && 'comment' in r.expected ? r.expected.comment : null
    if (!comment) throw new Error(`expected must be { comment } for ${r.op}`)
    return { ...r, args } as WriteRequest
  }
  if (r.op === 'milestone.update') {
    const args = WRITE_ARGS['milestone.update'].parse(r.args)
    const milestone = r.expected && 'milestone' in r.expected ? r.expected.milestone : null
    if (!milestone || updatedMilestoneFields(args).some((f) => !(f in milestone))) {
      throw new Error('expected must be { milestone } with every field milestone.update changes')
    }
    return { ...r, args } as WriteRequest
  }
  if (r.op === 'milestone.delete') {
    const args = WRITE_ARGS['milestone.delete'].parse(r.args)
    const milestone = r.expected && 'milestone' in r.expected ? r.expected.milestone : null
    if (!milestone || typeof milestone.title !== 'string') throw new Error('expected must be { milestone: { title } } for milestone.delete')
    return { ...r, args } as WriteRequest
  }
  if (r.expected !== null) throw new Error(`expected must be null for ${r.op}`)
  return { ...r, args: WRITE_ARGS[r.op].parse(r.args) } as WriteRequest
}

/** Deep, key-sorted JSON with explicit nulls: the same request always has the same text. */
function canonicalJson(v: unknown): string {
  if (v === undefined) return 'null'
  if (v === null || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`
  const o = v as Record<string, unknown>
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(',')}}`
}

/**
 * The canonical envelope main's window is drawn from and main sends (§5): the op, the API base, the
 * account, and every argument, so an approved title can't run as a body, or an add as a remove. A
 * create names its target as `issue: 'new'`.
 */
export function envelope(req: WriteRequest, ctx: { apiBase: string; accountUserId: number }): string {
  const a = req.args as Record<string, unknown>
  if (req.op === 'milestone.create' || req.op === 'milestone.update' || req.op === 'milestone.delete') {
    const milestone = 'number' in a ? a.number : req.op === 'milestone.create' ? 'new' : null
    return canonicalJson({ v: 1, op: req.op, apiBase: ctx.apiBase, accountUserId: ctx.accountUserId, milestone, args: a })
  }
  const issue = 'number' in a ? a.number : req.op === 'issue.create' ? 'new' : null
  return canonicalJson({ v: 1, op: req.op, apiBase: ctx.apiBase, accountUserId: ctx.accountUserId, issue, args: a })
}

export const envelopeHash = (req: WriteRequest, ctx: { apiBase: string; accountUserId: number }) => createHash('sha256').update(envelope(req, ctx)).digest('hex')

/** What main read back after the write. */
export interface Applied {
  /** The issue number: a create's new issue, or the issue written. */
  number?: number
  title?: string
  body?: string
  state?: 'open' | 'closed'
  stateReason?: string | null
  labels?: string[]
  assignees?: string[]
  /** GitHub answered 2xx but the read-back failed: still sent, never retried; the values above may be missing. */
  unverified?: boolean
  /** The Issue Field values the write set, by field id, as main read them after (null: not set). */
  fields?: Record<string, string | number | null>
  /** A create whose issue exists but whose field values were not sent or not confirmed: set them from the issue. */
  fieldsUnsent?: boolean
  /** GitHub's built-in status as main read it back (name, or null: none). Absent when GitHub's answer has no status. */
  status?: string | null
  /** A status was asked for and GitHub didn't take it (ignored or refused): everything else was sent. */
  statusUnsent?: boolean
  /** Comment write read-back fields. */
  commentId?: number
  commentBody?: string
  commentAuthor?: string
  commentCreatedAt?: string
  commentUpdatedAt?: string
  /** Milestone write read-back fields. */
  milestoneNumber?: number
  milestoneTitle?: string
  milestoneDescription?: string | null
  milestoneDueOn?: string | null
  milestoneState?: 'open' | 'closed'
  deleted?: boolean
}

/** Why nothing was sent: one closed list (§4). */
export const NOT_SENT_REASONS = [
  'offline',
  'signed-out',
  'stopped',
  'no-grant',
  'no-permission',
  'not-found',
  'moved',
  'locked',
  'label-gone',
  'invalid',
  'nothing', // the update holds no change: GitHub is not asked
  'cancelled',
  'expired',
  'busy', // a confirmation or write is already open
  'no-input', // no click or key in the app's window to start this (the Send click arms main first)
  'cooling-down', // three Cancels in a row: no window for a minute (with retryAt)
  'rate-limited',
] as const
export type NotSentReason = (typeof NOT_SENT_REASONS)[number]

export type WriteOutcome =
  /** Sent. `before`: main's read just before the write, the value it replaced (null for a create). */
  | { kind: 'sent'; applied: Applied; before: IssueSnapshot | CommentSnapshot | MilestoneSnapshot | null }
  /** Main's read differs from `expected`, before the window or at the last read before the fetch. Nothing sent. */
  | { kind: 'conflict'; current: IssueSnapshot | CommentSnapshot | MilestoneSnapshot }
  /** Nothing sent. `retryAt` (at most 1 hour ahead) with 'rate-limited' only. */
  | { kind: 'not_sent'; reason: NotSentReason; retryAt?: string }
  /** The answer was lost: it may or may not have been written. `current` is main's read after it, if it could make one. Never resent by itself. */
  | { kind: 'unknown'; current?: IssueSnapshot | CommentSnapshot | MilestoneSnapshot }

/** Whether main may write to a repo, and why not (for the page to say). Read only. */
export interface WriteState {
  stopped: boolean
  /** Granted repo ids for the account. */
  repoIds: number[]
}

export interface GitHubWriterLike {
  /** One write: main confirms it in its window (waiting up to 10 minutes for the person), then sends. */
  write(req: WriteRequest): Promise<WriteOutcome>
  /** Opens main's grant window for these repos; never writes to GitHub. The repo grant is the whole limit. */
  requestGrant(accountId: string, repoIds: number[]): Promise<{ granted: boolean }>
  /** Revokes the account's grant, or one repo's. */
  revoke(accountId: string, repoId?: number): Promise<void>
  state(accountId: string): Promise<WriteState>
}
