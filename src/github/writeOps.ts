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
const oneLine = (max: number) => text(max, 1).refine((s) => !/[\r\n]/.test(s), 'must be one line')

/** GitHub's login rule: letters, digits and single hyphens, not at either end, 1–39 characters. */
const login = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/)
/** A label name: one line, 1–50 characters, never "." or ".." (the Czar's A3: URL parsing collapses them). */
const label = oneLine(50).refine((s) => s !== '.' && s !== '..', 'not a label name')
const repoId = z.number().int().positive()
const issueNumber = z.number().int().positive()
/**
 * Issue Field values (GitHub Issue Fields, defined on the repository's owner): the field's id, and a
 * value: text, a number, a date `YYYY-MM-DD`, or a single-select option's name; null clears it. Main
 * reads the owner's definitions itself and refuses an id or option it doesn't find there.
 */
const fieldValue = z
  .object({ fieldId: z.number().int().positive(), value: z.union([oneLine(256), z.number().finite()]).nullable() })
  .strict()
const fieldValues = z
  .array(fieldValue)
  .max(10)
  .refine((xs) => new Set(xs.map((x) => x.fieldId)).size === xs.length, 'each field once')
const folded = (xs: string[]) => xs.map((x) => x.toLowerCase())
const distinct = (xs: string[]) => new Set(folded(xs)).size === xs.length
const apart = (a: string[], b: string[]) => !folded(a).some((x) => folded(b).includes(x))

export const WRITE_ARGS = {
  'issue.create': z
    .object({ repoId, title: oneLine(256), body: text(65_536), labels: z.array(label).max(100), assignees: z.array(login).max(10), fields: fieldValues.optional() })
    .strict()
    .refine((a) => distinct(a.labels) && distinct(a.assignees), 'a label or login once'),
  'issue.setTitle': z.object({ repoId, number: issueNumber, title: oneLine(256) }).strict(),
  'issue.setBody': z.object({ repoId, number: issueNumber, body: text(65_536) }).strict(),
  'issue.setState': z
    .object({ repoId, number: issueNumber, state: z.enum(['open', 'closed']), stateReason: z.enum(['completed', 'not_planned']).nullable() })
    .strict()
    .refine((a) => (a.state === 'open') === (a.stateReason === null), 'a close needs a reason, a reopen none'),
  'issue.labels.add': z.object({ repoId, number: issueNumber, label }).strict(),
  'issue.labels.remove': z.object({ repoId, number: issueNumber, label }).strict(),
  'issue.assignees.add': z.object({ repoId, number: issueNumber, login }).strict(),
  'issue.assignees.remove': z.object({ repoId, number: issueNumber, login }).strict(),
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
    })
    .strict()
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
        a.labelsAdd.length + a.labelsRemove.length + a.assigneesAdd.length + a.assigneesRemove.length + (a.fields?.length ?? 0) > 0,
      'an update changes something',
    ),
} as const

export type WriteOp = keyof typeof WRITE_ARGS
export const WRITE_OPS = Object.keys(WRITE_ARGS) as WriteOp[]
export type WriteArgs<O extends WriteOp> = z.infer<(typeof WRITE_ARGS)[O]>

/**
 * One issue field as GitHub holds it: the value the person edited from (`expected`), main's read just
 * before the write (`before`), or main's read when it refuses (`current`). Lists are the whole list.
 *
 * These are GitHub's own values, never text GameGrid sends: checked by type and a generous size only,
 * with none of the bans on `args` and no normalising (bodies edited on github.com hold CRLF, and any
 * text may hold bidi or zero-width characters). Two rules make reads comparable:
 *  - a null body is '';
 *  - state is normalised by normalState: an open issue has reason null (GitHub's 'reopened'
 *    included), and a closed one with no reason is 'completed'.
 */
export type FieldValue =
  | { title: string }
  | { body: string }
  | { state: 'open'; stateReason: null }
  | { state: 'closed'; stateReason: 'completed' | 'not_planned' | 'duplicate' }
  | { labels: string[] }
  | { assignees: string[] }

const rawText = (max: number) => z.string().max(max)
export const FIELD_VALUE = z.union([
  z.object({ title: rawText(1_024) }).strict(),
  z.object({ body: rawText(262_144) }).strict(),
  z.object({ state: z.literal('open'), stateReason: z.null() }).strict(),
  z.object({ state: z.literal('closed'), stateReason: z.enum(['completed', 'not_planned', 'duplicate']) }).strict(),
  z.object({ labels: z.array(rawText(1_024)).max(100) }).strict(),
  z.object({ assignees: z.array(rawText(100)).max(100) }).strict(),
]) as z.ZodType<FieldValue>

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
      })
      .strict(),
  })
  .strict()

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
export function normalState(state: 'open' | 'closed', reason: string | null | undefined): FieldValue {
  if (state === 'open') return { state: 'open', stateReason: null }
  return { state: 'closed', stateReason: reason === 'not_planned' || reason === 'duplicate' ? reason : 'completed' }
}

export type IssueField = 'title' | 'body' | 'state' | 'labels' | 'assignees'

/** Which field an op writes, or null for a create (it writes no existing field). */
export function fieldOf(op: WriteOp): IssueField | null {
  switch (op) {
    case 'issue.setTitle':
      return 'title'
    case 'issue.setBody':
      return 'body'
    case 'issue.setState':
      return 'state'
    case 'issue.labels.add':
    case 'issue.labels.remove':
      return 'labels'
    case 'issue.assignees.add':
    case 'issue.assignees.remove':
      return 'assignees'
    default:
      return null
  }
}

const fold = (s: string) => s.toLowerCase()

/**
 * Does main's read match the value the person edited from (§3.2)? Title, body and state compare whole
 * (the body as raw text). A label or assignee op compares ONLY its own element's presence (labels
 * case-folded, logins case-insensitively): a teammate's change to another element is no conflict.
 * A create matches only with expected null.
 */
export function matchesExpected(req: WriteRequest, current: FieldValue | null): boolean {
  const field = fieldOf(req.op)
  if (field === null) return req.expected === null
  if (req.expected === null || current === null) return false
  const e = req.expected as Record<string, unknown>
  const c = current as Record<string, unknown>
  if (!(field in e) || !(field in c)) return false
  if (field === 'labels' || field === 'assignees') {
    const a = req.args as { label?: string; login?: string }
    const el = fold(String(a.label ?? a.login))
    const has = (v: unknown) => (v as string[]).some((x) => fold(x) === el)
    return has(e[field]) === has(c[field])
  }
  if (field === 'state') return e.state === c.state && e.stateReason === c.stateReason
  return e[field] === c[field]
}

export interface WriteRequest<O extends WriteOp = WriteOp> {
  accountId: string
  op: O
  args: WriteArgs<O>
  /**
   * The op's field as the person edited from (`began`), GitHub's raw value; null for a create; for
   * `issue.update`, `{ snapshot }` with every field it changes. Main answers `conflict` when its own
   * read differs (matchesExpected, matchesSnapshot). Outside the envelope hash: it can only make main
   * stricter.
   */
  expected: FieldValue | { snapshot: IssueSnapshot } | null
}

/** Validates a request from the server; throws on anything outside the closed set. */
export function parseWriteRequest(raw: unknown): WriteRequest {
  const r = z
    .object({ accountId: z.string().min(1).max(100), op: z.enum(WRITE_OPS as [WriteOp, ...WriteOp[]]), args: z.unknown(), expected: z.union([FIELD_VALUE, ISSUE_SNAPSHOT]).nullable() })
    .strict()
    .parse(raw)
  if (r.op === 'issue.update') {
    const args = WRITE_ARGS['issue.update'].parse(r.args)
    const snap = r.expected && 'snapshot' in r.expected ? r.expected.snapshot : null
    if (!snap || updatedFields(args).some((f) => !(f in snap))) throw new Error('expected must be { snapshot } with every field issue.update changes')
    return { ...r, args } as WriteRequest
  }
  if (r.expected && 'snapshot' in r.expected) throw new Error('a snapshot is only for issue.update')
  const field = fieldOf(r.op)
  if (field === null ? r.expected !== null : r.expected === null || !(field in r.expected)) throw new Error(`expected must be ${field === null ? 'null' : `the ${field} field`} for ${r.op}`)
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
  'cancelled',
  'expired',
  'busy',
  'rate-limited',
] as const
export type NotSentReason = (typeof NOT_SENT_REASONS)[number]

export type WriteOutcome =
  /** Sent. `before`: main's read just before the write, the value it replaced (null for a create). */
  | { kind: 'sent'; applied: Applied; before: FieldValue | IssueSnapshot | null }
  /** Main's read differs from `expected`, before the window or at the last read before the fetch. Nothing sent. An update's is a snapshot. */
  | { kind: 'conflict'; current: FieldValue | IssueSnapshot }
  /** Nothing sent. `retryAt` (at most 1 hour ahead) with 'rate-limited' only. */
  | { kind: 'not_sent'; reason: NotSentReason; retryAt?: string }
  /** The answer was lost: it may or may not have been written. `current` is main's read after it, if it could make one. Never resent by itself. */
  | { kind: 'unknown'; current?: FieldValue | IssueSnapshot }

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
