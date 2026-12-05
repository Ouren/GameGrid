/**
 * The GitHub TaskWriter: tracker-neutral writes (./types.ts) over main's GitHub writer and its contract
 * (src/github/writeOps.ts). Everything GitHub-only lives here: the named ops, `expected` from GitHub's
 * raw values, state_reason, label and login case, and the Markdown a description is sent as. Server only.
 */
import type { CommentSnapshot, GitHubWriterLike, Held, HeldField, IssueSnapshot, MilestoneSnapshot, WriteOutcome } from '../../github/writeOps'
import { normalState } from '../../github/writeOps'
import { docToMarkdown } from '../markdownOut'
import type { HeldWhy, HybridField } from '../sync/screenTypes'
import type { CommentOutcome, MilestoneCreateInput, MilestoneExpected, MilestoneOutcome, MilestoneUpdateInput, RawIssueFields, TaskWriter, TrackerChanges, TrackerOutcome, WriteTarget } from './types'

/** Main's answer in tracker-neutral terms. The page reads the item again after any answer, so values aren't mapped. */
function outcome(o: WriteOutcome): TrackerOutcome {
  switch (o.kind) {
    case 'sent':
      return { kind: 'saved', before: o.before, ...(o.applied.number !== undefined ? { number: o.applied.number } : {}), ...((o.applied as { statusUnsent?: boolean }).statusUnsent ? { stepUnsent: true } : {}), ...(o.applied.fieldsUnsent ? { fieldsUnsent: true } : {}) }
    case 'conflict':
      return { kind: 'conflict', current: o.current }
    case 'not_sent':
      return { kind: 'not_sent', reason: o.reason, ...(o.retryAt ? { retryAt: o.retryAt } : {}) }
    case 'unknown':
      return { kind: 'unknown', ...(o.current ? { current: o.current } : {}) }
  }
}

/** An update's args and the raw values it was worked out from (main compares its own read with them). */
function updateOf(c: TrackerChanges, raw: RawIssueFields, repoId: number, number: number) {
  const args: Record<string, unknown> = { repoId, number, labelsAdd: c.labelsAdd, labelsRemove: c.labelsRemove, assigneesAdd: c.assigneesAdd, assigneesRemove: c.assigneesRemove }
  const snapshot: IssueSnapshot = {}
  if (c.title !== undefined) {
    args.title = c.title
    snapshot.title = raw.title
  }
  if (c.body !== undefined) {
    // GameGrid's own Markdown, with `\n` endings.
    args.body = docToMarkdown(c.body)
    snapshot.body = raw.body
  }
  if (c.state !== undefined) {
    args.state = { state: c.state.value, stateReason: c.state.value === 'closed' ? (c.state.reason ?? 'completed') : null }
    snapshot.state = normalState(raw.state, raw.stateReason) as IssueSnapshot['state']
  }
  if (c.milestone !== undefined) {
    args.milestone = c.milestone ? c.milestone.id : null
    snapshot.milestone = raw.milestone ?? null
  }
  if (c.step !== undefined) {
    args.status = c.step
    ;(snapshot as { status?: string | null }).status = raw.status ?? null
  }
  if (c.fields?.length) {
    args.fields = c.fields
    snapshot.fields = Object.fromEntries(c.fields.map((f) => [String(f.fieldId), raw.fields?.[String(f.fieldId)] ?? null]))
  }
  if (c.labelsAdd.length || c.labelsRemove.length) snapshot.labels = [...raw.labels]
  if (c.assigneesAdd.length || c.assigneesRemove.length) snapshot.assignees = [...raw.assignees]
  return { args, snapshot }
}

/**
 * The held fields in main's words (HELD_FIELDS): a held status is open or closed when it conflicts, and
 * otherwise only its step. Main refuses a request that names a field twice, so each goes once.
 */
function heldOf(held: readonly { field: HybridField; why: HeldWhy }[]): Held[] {
  const out = new Map<HeldField, Held['why']>()
  for (const { field, why } of held) {
    const key: HeldField = field === 'description' ? 'body' : field === 'status' ? (why === 'conflict' ? 'state' : 'status') : field
    if (!out.has(key)) out.set(key, why === 'conflict' ? 'conflict' : 'cannot-send')
  }
  return [...out].map(([field, why]) => ({ field, why }))
}

async function call(run: () => Promise<WriteOutcome>): Promise<WriteOutcome> {
  try {
    return await run()
  } catch {
    // The call may have reached main: never resent by itself; the page shows what GitHub holds.
    return { kind: 'unknown' }
  }
}

function commentOutcome(o: WriteOutcome, fallbackId?: string): CommentOutcome {
  switch (o.kind) {
    case 'sent':
      return {
        kind: 'saved',
        commentId: o.applied.commentId !== undefined ? String(o.applied.commentId) : (fallbackId ?? ''),
        ...(o.applied.commentBody !== undefined ? { body: o.applied.commentBody } : {}),
        ...(o.applied.commentAuthor !== undefined ? { author: o.applied.commentAuthor } : {}),
        ...(o.applied.commentCreatedAt !== undefined ? { createdAt: o.applied.commentCreatedAt } : {}),
        ...(o.applied.commentUpdatedAt !== undefined ? { updatedAt: o.applied.commentUpdatedAt } : {}),
        ...(o.applied.deleted ? { deleted: true } : {}),
      }
    case 'conflict':
      return { kind: 'conflict', currentBody: (o.current as CommentSnapshot).body ?? '' }
    case 'not_sent':
      return { kind: 'not_sent', reason: o.reason, ...(o.retryAt ? { retryAt: o.retryAt } : {}) }
    case 'unknown':
      return { kind: 'unknown', ...(o.current && 'body' in o.current && typeof o.current.body === 'string' ? { currentBody: o.current.body } : {}) }
  }
}

function milestoneOutcome(o: WriteOutcome, fallbackNumber?: number): MilestoneOutcome {
  switch (o.kind) {
    case 'sent':
      return {
        kind: 'saved',
        number: o.applied.milestoneNumber ?? fallbackNumber ?? 0,
        ...(o.applied.milestoneTitle !== undefined ? { title: o.applied.milestoneTitle } : {}),
        ...(o.applied.milestoneDescription !== undefined ? { description: o.applied.milestoneDescription } : {}),
        ...(o.applied.milestoneDueOn !== undefined ? { dueOn: o.applied.milestoneDueOn } : {}),
        ...(o.applied.milestoneState !== undefined ? { state: o.applied.milestoneState } : {}),
        ...(o.applied.deleted ? { deleted: true } : {}),
      }
    case 'conflict':
      return { kind: 'conflict', current: (o.current ?? {}) as MilestoneExpected }
    case 'not_sent':
      return { kind: 'not_sent', reason: o.reason, ...(o.retryAt ? { retryAt: o.retryAt } : {}) }
    case 'unknown':
      return { kind: 'unknown', ...(o.current ? { current: o.current as MilestoneSnapshot } : {}) }
  }
}

/** `customFields`: whether Issue Field values are sent (main's decision, src/desktop/fieldWrites.ts). Off unless said. */
export function createGithubTaskWriter(w: GitHubWriterLike, opts: { customFields?: boolean } = {}): TaskWriter {
  return {
    customFields: opts.customFields === true,
    async send(target: WriteTarget, changes: TrackerChanges, raw: RawIssueFields, held = []) {
      const { args, snapshot } = updateOf(changes, raw, target.repoId, Number(target.number))
      return outcome(await call(() => w.write({ accountId: target.accountId, op: 'issue.update', args: args as never, expected: { snapshot }, ...(held.length ? { held: heldOf(held) } : {}) })))
    },
    async create(target, fields) {
      const args = { repoId: target.repoId, title: fields.title.slice(0, 256), body: docToMarkdown(fields.body), labels: (fields.labels ?? []).slice(0, 30), assignees: fields.assignees.slice(0, 10), ...(fields.step ? { status: fields.step } : {}), ...(fields.custom?.length ? { fields: fields.custom.filter((f) => f.value !== null).slice(0, 10) } : {}) }
      return outcome(await call(() => w.write({ accountId: target.accountId, op: 'issue.create', args: args as never, expected: null })))
    },
    async createComment(target, body) {
      const o = await call(() => w.write({ accountId: target.accountId, op: 'comment.create', args: { repoId: target.repoId, number: Number(target.number), body }, expected: null }))
      return commentOutcome(o)
    },
    async updateComment(target, commentId, body, expectedBody) {
      const cid = Number(commentId)
      if (!Number.isInteger(cid) || cid < 1) return { kind: 'not_sent', reason: 'invalid' }
      const o = await call(() => w.write({ accountId: target.accountId, op: 'comment.update', args: { repoId: target.repoId, number: Number(target.number), commentId: cid, body }, expected: { comment: { body: expectedBody } } }))
      return commentOutcome(o, commentId)
    },
    async deleteComment(target, commentId, expectedBody) {
      const cid = Number(commentId)
      if (!Number.isInteger(cid) || cid < 1) return { kind: 'not_sent', reason: 'invalid' }
      const o = await call(() => w.write({ accountId: target.accountId, op: 'comment.delete', args: { repoId: target.repoId, number: Number(target.number), commentId: cid }, expected: { comment: { body: expectedBody } } }))
      return commentOutcome(o, commentId)
    },
    async createMilestone(target, input: MilestoneCreateInput) {
      const args = {
        repoId: target.repoId,
        title: input.title,
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.dueOn !== undefined ? { dueOn: input.dueOn } : {}),
        ...(input.state !== undefined ? { state: input.state } : {}),
      }
      const o = await call(() => w.write({ accountId: target.accountId, op: 'milestone.create', args, expected: null }))
      return milestoneOutcome(o)
    },
    async updateMilestone(target, input: MilestoneUpdateInput, expected: MilestoneExpected) {
      const args = {
        repoId: target.repoId,
        number: input.number,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.dueOn !== undefined ? { dueOn: input.dueOn } : {}),
        ...(input.state !== undefined ? { state: input.state } : {}),
      }
      const o = await call(() => w.write({ accountId: target.accountId, op: 'milestone.update', args, expected: { milestone: expected } }))
      return milestoneOutcome(o, input.number)
    },
    async deleteMilestone(target, number, expectedTitle) {
      if (!Number.isInteger(number) || number < 1) return { kind: 'not_sent', reason: 'invalid' }
      const o = await call(() => w.write({ accountId: target.accountId, op: 'milestone.delete', args: { repoId: target.repoId, number }, expected: { milestone: { title: expectedTitle } } }))
      return milestoneOutcome(o, number)
    },
    requestGrant: (accountId, repoIds) => w.requestGrant(accountId, repoIds),
    revoke: (accountId, repoId) => w.revoke(accountId, repoId),
    grants: (accountId) => w.state(accountId),
    issueUrl: (repo, number) => `https://github.com/${repo}/issues${number === undefined ? '' : `/${number}`}`,
  }
}
