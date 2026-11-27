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

export interface WriteRequest<O extends WriteOp = WriteOp> {
  accountId: string
  /** The outbox key: main refuses one it has seen (§7.2). */
  key: string
  op: O
  args: WriteArgs<O>
}

/** Validates a request from the server; throws on anything outside the closed set. */
export function parseWriteRequest(raw: unknown): WriteRequest {
  const r = z
    .object({ accountId: z.string().min(1).max(100), key: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/), op: z.enum(WRITE_OPS as [WriteOp, ...WriteOp[]]), args: z.unknown() })
    .strict()
    .parse(raw)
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
  | { kind: 'sent'; applied: Applied }
  /** Nothing reached GitHub: a connect-phase failure, or a 4xx (§6.10). */
  | { kind: 'not_sent'; error: 'no-permission' | 'not-approved-yet' | 'locked' | 'gone' | 'rejected' | 'network' }
  /** The request may have reached GitHub: never resent by itself (§5.3). */
  | { kind: 'unknown_outcome' }
  /** GitHub or main's pacing said wait; nothing was sent. */
  | { kind: 'rate_limited'; retryAt: string }
  | { kind: 'signed_out' }
  | { kind: 'moved' }
  /** Main refused before sending: no grant or approval, a key seen before, a check failed. */
  | { kind: 'refused'; reason: 'no-grant' | 'no-approval' | 'key-seen' | 'changed-since-approval' | 'not-linked' | 'label-gone' | 'invalid' | 'stopped' }

/** github.write.status(key) (Czar B11). */
export type WriteStatus = { kind: 'queued' | 'in_flight' | 'not_sent' | 'unknown' | 'none' } | { kind: 'sent'; applied: Applied }

export interface GitHubWriterLike {
  write(req: WriteRequest): Promise<WriteOutcome>
  status(key: string): Promise<WriteStatus>
}
