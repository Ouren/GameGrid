/**
 * The contract for GitHub writes (docs/integrations/github-two-way-sync.md §7.1, §7.6): the closed
 * set of named operations, their arguments, the canonical envelope an approval binds, and the
 * outcomes. Shared by the server (which asks) and Electron main (which checks and sends; the GitHub
 * Czar's githubWrites.ts). Nothing here sends anything.
 *
 * There is no operation to delete, archive, transfer or lock anything, to edit or delete comments,
 * or to create labels or milestones. Sets go as adds and removes.
 */
import { createHash } from 'node:crypto'

import { z } from 'zod'

/** Text GameGrid may send: no control characters except tab and newline, and no bidi controls or zero-width characters (§7.2). */
const BANNED = /[\u0000-\u0008\u000b-\u001f\u007f؜​-‏‪-‮⁠⁦-⁩﻿]/
const text = (max: number, min = 0) =>
  z
    .string()
    .min(min)
    .max(max)
    .refine((s) => !BANNED.test(s), 'contains a character GameGrid never sends')
const oneLine = (max: number) => text(max, 1).refine((s) => !/[\r\n]/.test(s), 'must be one line')

/** GitHub's login rule: letters, digits and single hyphens, not at either end, 1–39 characters. */
const login = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/)
/** A label name: one line, 1–50 characters, never "." or ".." (the Czar's A3: URL parsing collapses them). */
const label = oneLine(50).refine((s) => s !== '.' && s !== '..', 'not a label name')
const repoId = z.number().int().positive()
const issueNumber = z.number().int().positive()
/** GitHub node ids are opaque; main checks what they belong to with its own reads (§7.1). */
const nodeId = z.string().regex(/^[A-Za-z0-9_=-]{4,100}$/)

export const WRITE_ARGS = {
  'issue.create': z
    .object({
      repoId,
      title: oneLine(256),
      body: text(65_536),
      labels: z.array(label).max(100),
      assignees: z.array(login).max(10),
      milestone: z.number().int().positive().nullable(),
    })
    .strict(),
  'issue.setTitle': z.object({ repoId, number: issueNumber, title: oneLine(256) }).strict(),
  'issue.setBody': z.object({ repoId, number: issueNumber, body: text(65_536) }).strict(),
  'issue.setState': z
    .object({ repoId, number: issueNumber, state: z.enum(['open', 'closed']), stateReason: z.enum(['completed', 'not_planned']).nullable() })
    .strict()
    .refine((a) => (a.state === 'open') === (a.stateReason === null), 'a close needs a reason, a reopen none'),
  'issue.setMilestone': z.object({ repoId, number: issueNumber, milestone: z.number().int().positive().nullable() }).strict(),
  'issue.labels.add': z.object({ repoId, number: issueNumber, label }).strict(),
  'issue.labels.remove': z.object({ repoId, number: issueNumber, label }).strict(),
  'issue.assignees.add': z.object({ repoId, number: issueNumber, login }).strict(),
  'issue.assignees.remove': z.object({ repoId, number: issueNumber, login }).strict(),
  'issue.comment.create': z.object({ repoId, number: issueNumber, body: text(65_536, 1) }).strict(),
  'project.item.add': z.object({ projectId: nodeId, contentId: nodeId }).strict(),
  'project.item.setField': z
    .object({
      projectId: nodeId,
      itemId: nodeId,
      fieldId: nodeId,
      // Mapped fields only (§3.2): a single-select option, an iteration, or a date. Never text or number.
      value: z.union([z.object({ singleSelectOptionId: nodeId }).strict(), z.object({ iterationId: nodeId }).strict(), z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict()]),
    })
    .strict(),
  'project.item.move': z.object({ projectId: nodeId, itemId: nodeId, afterId: nodeId.nullable() }).strict(),
} as const

export type WriteOp = keyof typeof WRITE_ARGS
export const WRITE_OPS = Object.keys(WRITE_ARGS) as WriteOp[]
export type WriteArgs<O extends WriteOp> = z.infer<(typeof WRITE_ARGS)[O]>

/**
 * Operations a standing approval may cover (§7.2): structured adds and sets only. Never a removal,
 * never free text, never Project Status (which main tells apart by the mapped field, not by op).
 */
export const STANDING_KINDS: ReadonlySet<WriteOp> = new Set(['issue.labels.add', 'issue.assignees.add', 'issue.setMilestone', 'project.item.setField'])

/**
 * One issue field as GitHub holds it (§5.4, §5.5, §7.6 B2): what GameGrid read just before sending
 * (`expected`), what main read just before the write (`before`), and what main found instead when it
 * refuses (`current`). Lists are the whole list.
 *
 * These are GitHub's own values, never text GameGrid sends: they are checked by type and a generous
 * size only, with none of the bans on `args` and no normalising (bodies edited on github.com hold
 * CRLF, and any text may hold bidi or zero-width characters). Two rules make reads comparable:
 *  - a null body is '';
 *  - state is normalised by normalState: an open issue has reason null (GitHub's 'reopened'
 *    included), and a closed one with no reason is 'completed'.
 */
export type FieldValue =
  | { title: string }
  | { body: string }
  | { state: 'open'; stateReason: null }
  | { state: 'closed'; stateReason: 'completed' | 'not_planned' | 'duplicate' }
  | { milestone: number | null }
  | { labels: string[] }
  | { assignees: string[] }

const rawText = (max: number) => z.string().max(max)
export const FIELD_VALUE = z.union([
  z.object({ title: rawText(1_024) }).strict(),
  z.object({ body: rawText(262_144) }).strict(),
  z.object({ state: z.literal('open'), stateReason: z.null() }).strict(),
  z.object({ state: z.literal('closed'), stateReason: z.enum(['completed', 'not_planned', 'duplicate']) }).strict(),
  z.object({ milestone: z.number().int().positive().nullable() }).strict(),
  z.object({ labels: z.array(rawText(1_024)).max(100) }).strict(),
  z.object({ assignees: z.array(rawText(100)).max(100) }).strict(),
]) as z.ZodType<FieldValue>

/** GitHub's state and state_reason as one comparable value. */
export function normalState(state: 'open' | 'closed', reason: string | null | undefined): FieldValue {
  if (state === 'open') return { state: 'open', stateReason: null }
  return { state: 'closed', stateReason: reason === 'not_planned' || reason === 'duplicate' ? reason : 'completed' }
}

export type IssueField = 'title' | 'body' | 'state' | 'milestone' | 'labels' | 'assignees'

/** Which field an op writes, or null for one that writes no existing issue field (a create, a comment, Projects). */
export function fieldOf(op: WriteOp): IssueField | null {
  switch (op) {
    case 'issue.setTitle':
      return 'title'
    case 'issue.setBody':
      return 'body'
    case 'issue.setState':
      return 'state'
    case 'issue.setMilestone':
      return 'milestone'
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
 * Main's B2 check (§7.6): does what main read just before the write match what GameGrid read just
 * before sending? Title, body, state and milestone compare whole (the body as raw text). A label or
 * assignee op compares ONLY its own element's presence (labels case-folded, logins
 * case-insensitively): a teammate's change to another element never holds it. Main's single-use
 * window binds the same. An op that writes no field matches only with expected null.
 */
export function b2Matches(req: WriteRequest, current: FieldValue | null): boolean {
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
  /** The outbox key: main refuses one it has seen (§7.2). */
  key: string
  op: O
  args: WriteArgs<O>
  /**
   * The field as GameGrid read it just before sending (§7.6 B2): required, and the op's own field;
   * null for an op that writes no existing field (a create). Main refuses the write when its own
   * read differs (b2Matches). Outside the envelope hash: it can only make main stricter.
   */
  expected: FieldValue | null
}

/** Validates a request from the server; throws on anything outside the closed set. */
export function parseWriteRequest(raw: unknown): WriteRequest {
  const r = z
    .object({
      accountId: z.string().min(1).max(100),
      key: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
      op: z.enum(WRITE_OPS as [WriteOp, ...WriteOp[]]),
      args: z.unknown(),
      expected: FIELD_VALUE.nullable(),
    })
    .strict()
    .parse(raw)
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
 * The canonical envelope an approval binds (Czar B1): the op, the API base, the account, and every
 * argument, so an approved comment can't run as setBody, or an add as a remove. A create names
 * its target as `issue: 'new'`.
 */
export function envelope(req: WriteRequest, ctx: { apiBase: string; accountUserId: number }): string {
  const a = req.args as Record<string, unknown>
  const issue = 'number' in a ? a.number : req.op === 'issue.create' ? 'new' : null
  return canonicalJson({ v: 1, op: req.op, apiBase: ctx.apiBase, accountUserId: ctx.accountUserId, issue, args: a })
}

export const envelopeHash = (req: WriteRequest, ctx: { apiBase: string; accountUserId: number }) => createHash('sha256').update(envelope(req, ctx)).digest('hex')

/** What GitHub actually applied, as main read it (§2.6). */
export interface Applied {
  number?: number
  commentId?: number
  itemId?: string
  title?: string
  state?: 'open' | 'closed'
  milestone?: number | null
  labels?: string[]
  assignees?: string[]
  /** The read after the write failed: the values above may be missing (Czar B7). Never a reason to resend. */
  unverified?: boolean
}

export type WriteOutcome =
  /**
   * `before`: the field as main read it just before the write (§5.5, GitHub's side), the value the
   * server copies before its base moves; null for a create. Main keeps it until ack(key).
   */
  | { kind: 'sent'; applied: Applied; before: FieldValue | null }
  /** Nothing reached GitHub: a connect-phase failure, or a 4xx (§6.10). */
  | { kind: 'not_sent'; error: 'no-permission' | 'not-approved-yet' | 'locked' | 'gone' | 'rejected' | 'network' }
  /** The request may have reached GitHub: never resent by itself (§5.3). */
  | { kind: 'unknown_outcome' }
  /** GitHub or main's pacing said wait; nothing was sent. */
  | { kind: 'rate_limited'; retryAt: string }
  | { kind: 'signed_out' }
  | { kind: 'moved' }
  /** Main refused before sending: no grant or approval, a key seen before, a check failed. */
  | { kind: 'refused'; reason: 'no-grant' | 'no-approval' | 'key-seen' | 'not-linked' | 'label-gone' | 'invalid' | 'stopped' }
  /** B2 (§7.6): main's read differs from `expected` (b2Matches). Nothing was written; `current` is main's read. */
  | { kind: 'refused'; reason: 'changed-since-approval'; current: FieldValue }

/**
 * github.write.status(key) (Czar B11). `before` as on a sent outcome; on `unknown`, present when main
 * had read the field before the request went. Absent once main has dropped its copy (at least 7
 * days after ack(key), at most 30 without one): the server then records GitHub's previous value as
 * unknown.
 */
export type WriteStatus =
  | { kind: 'queued' | 'in_flight' | 'not_sent' | 'none' }
  | { kind: 'unknown'; before?: FieldValue | null }
  | { kind: 'sent'; applied: Applied; before?: FieldValue | null }

export interface GitHubWriterLike {
  write(req: WriteRequest): Promise<WriteOutcome>
  status(key: string): Promise<WriteStatus>
  /**
   * The server has committed the send's result and its recovery copy: main may drop its stored
   * `before`, though it keeps it at least 7 more days (a server that acks at once can't erase the
   * copy). Never changes the key's claim or status; nothing for an unknown key.
   */
  ack(key: string): Promise<void>
}
