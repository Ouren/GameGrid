/**
 * The outbox sender (docs/integrations/github-two-way-sync.md §5.1–§5.4, §7.6). Server only.
 *
 * One row at a time, in three steps, and never a network wait inside a transaction:
 *  1. Read (no transaction): pick the next row (outboxPlan's nextToSend) and read its issue from
 *     GitHub through the provider. That read is GameGrid's read just before sending.
 *  2. Claim (one transaction): pick again, check the row may still go (removal.ts' sendRefusal, two-way
 *     on, its target still local-pending), and compare GitHub's value with the target's base. If
 *     GitHub changed, the target takes the pass (a conflict, its rows held) and nothing is sent.
 *     Otherwise the row is marked `sending` and committed before the request.
 *  3. Send, then settle (one transaction): main's outcome becomes a fieldSync event; the target, the
 *     row and the recovery copy of GitHub's replaced value (§5.5) are written together. Main is told
 *     (ack) only after that commits.
 * Every drain first settles rows left `sending` (a crash) or `unknown` through main's status(key).
 * Sends for one connection never overlap in this process (a lock), so a row found `sending` at the
 * start of a drain is never one this process is still sending.
 *
 * Main does the writing, with its own checks (B2: its read must match `expected`). Nothing here talks
 * HTTP. Not yet sent: creates (they need the link made) and milestones (the provider reads a
 * milestone's title, main needs its number). Rows for them are never picked.
 */
import type { Payload, PayloadRequest } from 'payload'

import { normalState, type Applied, type FieldValue, type GitHubWriterLike, type WriteOp, type WriteOutcome, type WriteRequest, type WriteStatus } from '../../github/writeOps'
import { inTransaction } from '../../model/tx'
import type { RawIssueFields, TaskProvider } from '../providers/types'
import { ProviderError } from '../providers/types'
import { sameValue, transition, type Outcome, type SyncEvent, type TargetSync } from './fieldSync'
import { newOutboxKey } from './outbox'
import { afterUnapplied, nextToSend, settleUnknownUpdate, TERMINAL, type OutboxState, type PlanRow } from './outboxPlan'
import { sendRefusal } from './removal'
import type { HoldReason, SendError } from './screenTypes'

export interface SenderDeps {
  payload: Payload
  provider: TaskProvider
  writer: GitHubWriterLike
  now?: () => Date
}

/** Ops the sender sends today. */
const SENDABLE: ReadonlySet<WriteOp> = new Set(['issue.setTitle', 'issue.setBody', 'issue.setState', 'issue.labels.add', 'issue.labels.remove', 'issue.assignees.add', 'issue.assignees.remove'])

/** Back-off for a failure that may pass by itself: 1, 2, 4 … minutes, at most an hour. */
export const backoffMs = (attempts: number) => Math.min(60, 2 ** Math.max(0, attempts - 1)) * 60_000

export type SendStep =
  | { kind: 'idle' }
  | { kind: 'conflict'; row: number }
  | { kind: 'refused'; row: number; why: string }
  | { kind: 'busy'; row: number }
  | { kind: 'settled'; row: number; state: OutboxState; holdReason?: HoldReason; error?: SendError }

type Doc = Record<string, unknown> & { id: number }
type Row = Doc & {
  state: OutboxState
  op: WriteOp
  args: Record<string, unknown>
  key: string
  target?: string | null
  attempts?: number | null
  nextAttemptAt?: string | null
  dependsOn?: number | Doc | null
  connection?: number | Doc | null
  task?: number | Doc | null
  link?: number | Doc | null
  /**
   * Set once main has said 'sent': what it applied, and whether GitHub's old value was copied. For a
   * row main can't tell about (status 'unknown'), main's read before the write, kept until it settles.
   */
  result?: { applied?: Applied; copied?: boolean; before?: FieldValue } | null
}

const idOf = (v: unknown): number | null => (typeof v === 'number' ? v : v && typeof v === 'object' && typeof (v as Doc).id === 'number' ? (v as Doc).id : null)
const ROWS = 'task-outbox'
const TARGETS = 'task-sync-targets'

async function find(payload: Payload, collection: string, where: Record<string, unknown>, req?: PayloadRequest): Promise<Doc[]> {
  return (await payload.find({ collection: collection as never, where: where as never, limit: 0, pagination: false, depth: 0, req, overrideAccess: true } as never)).docs as unknown as Doc[]
}
async function byId(payload: Payload, collection: string, id: number | null, req?: PayloadRequest): Promise<Doc | null> {
  if (id === null) return null
  return ((await find(payload, collection, { id: { equals: id } }, req))[0] as Doc | undefined) ?? null
}
async function update(payload: Payload, collection: string, id: number, data: Record<string, unknown>, req: PayloadRequest) {
  await payload.update({ collection: collection as never, id, data: data as never, req, depth: 0, overrideAccess: true } as never)
}

/** Row ids are the outbox sequence; padded so the plan's string order is numeric order. */
const seqText = (id: number) => String(id).padStart(15, '0')
const planRow = (r: Row): PlanRow => ({ id: r.id, target: r.target ?? null, state: r.state, createdAt: seqText(r.id), nextAttemptAt: r.nextAttemptAt ?? null, dependsOn: idOf(r.dependsOn) })

async function openRows(payload: Payload, connectionId: number, req?: PayloadRequest): Promise<Row[]> {
  const open: OutboxState[] = ['waiting', 'held', 'sending', 'unknown', 'failed']
  const rows = (await find(payload, ROWS, { and: [{ connection: { equals: connectionId } }, { state: { in: open } }] }, req)) as Row[]
  return rows.sort((a, b) => a.id - b.id)
}

async function targetRows(payload: Payload, row: Row, req: PayloadRequest): Promise<Row[]> {
  if (!row.target || idOf(row.link) === null) return [row]
  return (await find(payload, ROWS, { and: [{ link: { equals: idOf(row.link) } }, { target: { equals: row.target } }] }, req)) as Row[]
}

/** The next sendable row; rows the sender doesn't send yet stay where they are. */
function pick(rows: Row[], now: Date): Row | null {
  const sending = rows.find((r) => r.state === 'sending')
  if (sending) return sending
  const chosen = nextToSend(rows.filter((r) => SENDABLE.has(r.op)).map(planRow), now.toISOString())
  return chosen ? (rows.find((r) => r.id === chosen.id) ?? null) : null
}

// ---- one sender per connection ------------------------------------------------------------------

const running = new Map<number, Promise<unknown>>()

/** Runs fn with no other send for the connection in flight in this process. */
async function locked<T>(connectionId: number, fn: () => Promise<T>): Promise<T> {
  for (let prev = running.get(connectionId); prev; prev = running.get(connectionId)) await prev.catch(() => undefined)
  const p = fn()
  running.set(connectionId, p)
  try {
    return await p
  } finally {
    if (running.get(connectionId) === p) running.delete(connectionId)
  }
}

// ---- values ------------------------------------------------------------------------------------

/** A target's value: a title or body string, a normalised state, or one element's presence. */
type Value = unknown

const fold = (s: string) => s.toLowerCase()
const elementOf = (target: string) => target.slice(target.indexOf(':') + 1)

/** The value a row sends, in its target's terms. */
export function sentValue(row: { op: WriteOp; args: Record<string, unknown> }): Value {
  const a = row.args
  switch (row.op) {
    case 'issue.setTitle':
      return a.title
    case 'issue.setBody':
      return a.body
    case 'issue.setState':
      return normalState(a.state as 'open' | 'closed', a.stateReason as string | null)
    case 'issue.labels.add':
    case 'issue.assignees.add':
      return true
    case 'issue.labels.remove':
    case 'issue.assignees.remove':
      return false
    default:
      return undefined
  }
}

/**
 * The op's field as GitHub holds it, raw (main's FieldValue): GameGrid's read becomes `expected`,
 * compared by main with its own raw read (§7.6 B2), so it is never the provider's cleaned value.
 */
function fieldFrom(op: WriteOp, raw: RawIssueFields): FieldValue {
  switch (op) {
    case 'issue.setTitle':
      return { title: raw.title }
    case 'issue.setBody':
      return { body: raw.body }
    case 'issue.setState':
      return normalState(raw.state, raw.stateReason)
    case 'issue.labels.add':
    case 'issue.labels.remove':
      return { labels: [...raw.labels] }
    default:
      return { assignees: [...raw.assignees] }
  }
}

/** A FieldValue in the target's terms (an element's presence for labels and assignees). */
export function valueOf(field: FieldValue, target: string): Value {
  const f = field as Record<string, unknown>
  if ('title' in f) return f.title
  if ('body' in f) return f.body
  if ('state' in f) return { state: f.state, stateReason: f.stateReason }
  const list = (('labels' in f ? f.labels : f.assignees) as string[]) ?? []
  const el = fold(elementOf(target))
  return list.some((x) => fold(x) === el)
}

/** What GitHub applied, in the target's terms; undefined when main couldn't read it back. */
function appliedValue(row: Row, applied: Applied): Value | undefined {
  if (applied.unverified) return undefined
  const sent = sentValue(row)
  switch (row.op) {
    case 'issue.setTitle':
      return applied.title ?? undefined
    case 'issue.setBody':
      return sent // main's read-back carries no body: what was sent landed
    case 'issue.setState':
      if (!applied.state) return undefined
      return applied.state === (sent as { state: string }).state ? sent : normalState(applied.state, null)
    case 'issue.labels.add':
    case 'issue.labels.remove':
      return applied.labels ? applied.labels.some((x) => fold(x) === fold(String(row.args.label))) : undefined
    default:
      return applied.assignees ? applied.assignees.some((x) => fold(x) === fold(String(row.args.login))) : undefined
  }
}

// ---- targets ----------------------------------------------------------------------------------

type TargetDoc = Doc & { state: TargetSync<Value>['state']; reason?: TargetSync<Value>['reason'] | null; editSeq?: number | null; base?: { value?: Value } | null; mirror?: { value?: Value } | null }

const asSync = (t: TargetDoc): TargetSync<Value> => ({
  state: t.state,
  ...(t.reason ? { reason: t.reason } : {}),
  editSeq: t.editSeq ?? null,
  base: t.base?.value,
  mirror: t.mirror?.value,
})

async function targetOf(payload: Payload, row: Row, req: PayloadRequest): Promise<TargetDoc | null> {
  if (!row.target || idOf(row.link) === null) return null
  return ((await find(payload, TARGETS, { and: [{ link: { equals: idOf(row.link) } }, { target: { equals: row.target } }] }, req))[0] as TargetDoc | undefined) ?? null
}

/**
 * §5.5, GitHub's side: the value main read just before the write, written before the base moves on.
 * For labels and assignees it is the whole list main read, not one element.
 */
async function writeCopy(payload: Payload, req: PayloadRequest, row: Row, before: FieldValue | null, at: string): Promise<void> {
  const taskId = idOf(row.task)
  if (taskId === null) return
  const task = await byId(payload, 'tasks', taskId, req)
  await payload.create({
    collection: 'task-events' as never,
    // `from: { unknown: true }`: GitHub's previous value is not known (no Restore is offered).
    data: { task: idOf(task?.ref) ?? taskId, taskTitle: String(task?.title ?? ''), at, source: 'sent', field: `github:${row.target}`, from: before === null ? { unknown: true } : { value: before }, to: { value: sentValue(row) } } as never,
    req,
    depth: 0,
  })
}

/**
 * Applies a transition's outcome for `row`'s target: the target, the row, the target's other rows,
 * and the recovery copy of GitHub's replaced value, all in `req`'s transaction.
 */
async function apply(payload: Payload, req: PayloadRequest, row: Row, target: TargetDoc, out: Outcome<Value>, rowData: Record<string, unknown>, at: string, before?: FieldValue): Promise<void> {
  const n = out.next
  await update(payload, TARGETS, target.id, { state: n.state, reason: n.reason ?? null, editSeq: n.editSeq, base: { value: n.base }, mirror: { value: n.mirror }, since: at }, req)
  if (out.recoverGithub && before) await writeCopy(payload, req, row, before, at)
  const others = (await targetRows(payload, row, req)).filter((o) => o.id !== row.id)
  const open = others.filter((o) => !TERMINAL.has(o.state) && o.state !== 'sending' && o.state !== 'unknown')
  if (out.holdRows) for (const o of open) if (o.state !== 'held') await update(payload, ROWS, o.id, { state: 'held', holdReason: 'changed-since-approval' }, req)
  if (out.supersedeRows) for (const o of open) await update(payload, ROWS, o.id, { state: 'superseded' }, req)
  const closed = out.closeRow ? { state: out.closeRow } : {}
  const hold = out.holdForReview ? { state: 'held', holdReason: 'review-to-send' } : {}
  await update(payload, ROWS, row.id, { ...rowData, ...closed, ...hold }, req)
}

/** A target that isn't local-pending sends nothing: one waiting on the person holds its row; a clean or kept one closes it. */
function notPendingData(target: TargetDoc): Record<string, unknown> {
  return target.state === 'conflict' || target.state === 'choice-pending' ? { state: 'held', holdReason: 'changed-since-approval' } : { state: 'superseded' }
}

// ---- one step -------------------------------------------------------------------------------------

type Claim = { kind: 'go'; request: WriteRequest; row: Row } | { kind: 'stop'; step: SendStep }

/** Sends at most one row of the connection. Never throws for GitHub's or main's answers. */
export function sendNext(deps: SenderDeps, connectionId: number): Promise<SendStep> {
  return locked(connectionId, () => sendOne(deps, connectionId))
}

async function sendOne(deps: SenderDeps, connectionId: number): Promise<SendStep> {
  const { payload, provider, writer } = deps
  const now = deps.now ?? (() => new Date())

  // 1. Read, outside any transaction.
  const conn = await byId(payload, 'task-connections', connectionId)
  if (!conn || conn.mode !== 'two-way') return { kind: 'idle' }
  const first = pick(await openRows(payload, connectionId), now())
  if (!first) return { kind: 'idle' }
  if (first.state === 'sending') return { kind: 'busy', row: first.id }
  const link = await byId(payload, 'task-links', idOf(first.link))
  const item = await byId(payload, 'remote-items', idOf(link?.remoteItem))
  let raw: RawIssueFields | null = null
  if (item) {
    try {
      const got = await provider.get(String(conn.accountId), String(item.repo), Number(item.number))
      if ('missing' in got) return holdRow(payload, first.id, got.reason === 'moved' ? 'moved' : 'missing')
      raw = got.raw ?? null
    } catch (e) {
      if (e instanceof ProviderError && e.kind === 'unauthorized') return holdRow(payload, first.id, 'signed-out')
      return { kind: 'idle' } // GitHub couldn't be read: try again later; nothing was sent
    }
  }

  // 2. Claim, in one transaction.
  const claim = await inTransaction<Claim>(payload, async (req) => {
    const at = now().toISOString()
    const c = await byId(payload, 'task-connections', connectionId, req)
    if (!c || c.mode !== 'two-way') return { kind: 'stop', step: { kind: 'idle' } }
    const row = pick(await openRows(payload, connectionId, req), now())
    if (!row || row.id !== first.id || row.state === 'sending') return { kind: 'stop', step: { kind: 'idle' } } // something changed: start again
    const repos = Array.isArray(c.repos) ? (c.repos as { repoId: number }[]) : []
    const refusal = sendRefusal({ op: row.op, connection: row.connection, task: row.task, link: row.link, args: row.args }, repos)
    const target = refusal ? null : await targetOf(payload, row, req)
    const why = refusal ?? (!raw ? 'no-link' : !target ? 'no-target' : null)
    if (why || !raw || !target) {
      await update(payload, ROWS, row.id, { state: 'discarded' }, req)
      // Rows waiting for it (a comment on an issue it would have made) could never go: discarded with
      // it, so none waits forever (found by the model checker).
      const dependants = (await find(payload, ROWS, { dependsOn: { equals: row.id } }, req)) as Row[]
      for (const d of dependants) if (!TERMINAL.has(d.state) && d.state !== 'sending' && d.state !== 'unknown') await update(payload, ROWS, d.id, { state: 'discarded' }, req)
      return { kind: 'stop', step: { kind: 'refused', row: row.id, why: why ?? 'no-target' } }
    }
    if (target.state !== 'local-pending') {
      // The target no longer needs this row (a choice, Keep it here, or GitHub agreed meanwhile).
      const data = notPendingData(target)
      await update(payload, ROWS, row.id, data, req)
      return { kind: 'stop', step: { kind: 'settled', row: row.id, state: data.state as OutboxState, ...(data.holdReason ? { holdReason: data.holdReason as HoldReason } : {}) } }
    }
    const expected = fieldFrom(row.op, raw)
    const github = valueOf(expected, row.target!)
    const sync = asSync(target)
    if (!sameValue(github, sync.base)) {
      // GitHub changed since the base: the pass decides (T14), and this row is not sent. A pass on a
      // pending target either agrees (the row is superseded) or makes a conflict (the row is held).
      const out = transition(sync, { type: 'pass', remote: github }, sentValue(row))
      const rowData = out.supersedeRows ? { state: 'superseded' } : { state: 'held', holdReason: 'changed-since-approval' }
      await apply(payload, req, row, target, out, rowData, at)
      return { kind: 'stop', step: { kind: 'conflict', row: row.id } }
    }
    // Main keeps every key it was given. A row that goes again after main answered it (failed, or
    // held and released) never reached GitHub, so it goes under a new key; a row that may have
    // reached GitHub (unknown) is never sent again by itself.
    const key = (row.attempts ?? 0) > 0 ? newOutboxKey() : row.key
    // Each claim is a new write: an earlier round's result (a review's Send again) is cleared, so this
    // write's own copy is kept when it settles.
    await update(payload, ROWS, row.id, { state: 'sending', key, attempts: (row.attempts ?? 0) + 1, error: null, holdReason: null, result: null }, req)
    return { kind: 'go', row: { ...row, key }, request: { accountId: String(c.accountId), key, op: row.op, args: row.args as never, expected } }
  })
  if (claim.kind === 'stop') return claim.step

  // 3. Send, then settle.
  let outcome: WriteOutcome
  try {
    outcome = await writer.write(claim.request)
  } catch {
    outcome = { kind: 'unknown_outcome' } // the request may have reached main: never resend it by itself
  }
  const step = await settle(deps, claim.row.id, outcome)
  // Only once main's answer is settled and committed, recovery copy included (the Czar's red team).
  if (outcome.kind === 'sent' && step.kind === 'settled') await writer.ack(claim.row.key).catch(() => undefined)
  return step
}

async function holdRow(payload: Payload, rowId: number, reason: HoldReason): Promise<SendStep> {
  await inTransaction(payload, async (req) => {
    const fresh = (await byId(payload, ROWS, rowId, req)) as Row | null
    if (fresh && (fresh.state === 'waiting' || fresh.state === 'failed')) await update(payload, ROWS, rowId, { state: 'held', holdReason: reason }, req)
  })
  return { kind: 'settled', row: rowId, state: 'held', holdReason: reason }
}

const HOLD_FOR: Partial<Record<string, HoldReason>> = {
  'changed-since-approval': 'changed-since-approval',
  'no-grant': 'not-approved',
  'no-approval': 'needs-confirmation',
  // Held until the person confirms again; a new approval goes under a new key, as any retry.
  'approval-expired': 'approval-expired',
  'not-linked': 'missing',
  'label-gone': 'label-gone',
  stopped: 'paused',
}

/**
 * Main's outcome for a row that was `sending` (or `unknown`, settled later through status(key)), in
 * one transaction: the row, its target and the recovery copy.
 */
export async function settle(deps: SenderDeps, rowId: number, outcome: WriteOutcome): Promise<SendStep> {
  const { payload } = deps
  const at = (deps.now ?? (() => new Date()))().toISOString()
  return inTransaction(payload, async (req): Promise<SendStep> => {
    const row = (await byId(payload, ROWS, rowId, req)) as Row | null
    if (!row || (row.state !== 'sending' && row.state !== 'unknown')) return { kind: 'idle' }
    const plans = (await targetRows(payload, row, req)).map(planRow)
    const target = await targetOf(payload, row, req)
    const sent = sentValue(row)
    const step = (state: OutboxState, extra: { holdReason?: HoldReason; error?: SendError } = {}): SendStep => ({ kind: 'settled', row: row.id, state, ...extra })
    const run = async (event: SyncEvent<Value>, rowData: Record<string, unknown>, before?: FieldValue) => {
      if (!target) return update(payload, ROWS, row.id, rowData, req)
      await apply(payload, req, row, target, transition(asSync(target), event, sent), rowData, at, before)
    }
    const unapplied = async (as: 'failed' | 'held', data: { holdReason?: HoldReason; error?: SendError; nextAttemptAt?: string | null }, event: SyncEvent<Value>): Promise<SendStep> => {
      const state = afterUnapplied(planRow(row), plans, as)
      await run(event, { ...data, state })
      const now = (await byId(payload, ROWS, row.id, req)) as Row
      return step(now.state, { holdReason: data.holdReason, error: data.error })
    }

    switch (outcome.kind) {
      case 'sent': {
        // Once only: main keeps answering 'sent' (and its `before`) after the ack, so a row it has
        // settled before is never settled, copied or acked again (lead's re-review).
        if (row.result?.applied) return step(row.state)
        // Main says it reached GitHub (a 2xx is sent, B7): settled as applied (T10). If main couldn't
        // read it back, the value is what was sent; GitHub's later value is the next pass's (T13/T14),
        // never a reason to call the write "not sent" (lead's third review).
        const value = appliedValue(row, outcome.applied) ?? sent
        const before = outcome.before ?? undefined
        const beforeValue = before !== undefined ? valueOf(before, row.target ?? '') : undefined
        const copied = before !== undefined && !sameValue(beforeValue, sent)
        // Main no longer has its read (its copy was pruned, or it never read one): the change log
        // says GitHub's previous value is unknown, rather than nothing at all (the Czar's red team).
        const lost = before === undefined && row.op !== 'issue.create'
        if (lost) await writeCopy(payload, req, row, null, at)
        const done = { result: { applied: outcome.applied, copied: copied || lost }, sentAt: at }
        if (sameValue(value, sent)) {
          await run({ type: 'applied', seq: row.id, value, ...(beforeValue !== undefined ? { before: beforeValue } : {}) }, done, before)
          return step('sent')
        }
        // GitHub kept something else (without push access it drops labels and assignees: §6.1).
        await run({ type: 'not-applied', seq: row.id, remote: value }, done)
        return step('not-applied')
      }
      case 'unknown_outcome':
        // Never superseded here: it may have landed, and main's status(key) settles it (with its
        // `before`) before anything newer for the target goes.
        if (row.state === 'unknown') return step('unknown')
        await run({ type: 'unknown', seq: row.id }, { state: 'unknown', sentAt: at })
        return step('unknown')
      case 'rate_limited':
        return unapplied('failed', { error: 'rate-limited', nextAttemptAt: outcome.retryAt }, { type: 'failed', seq: row.id })
      case 'not_sent': {
        if (outcome.error === 'gone') return unapplied('held', { holdReason: 'missing' }, { type: 'failed', seq: row.id })
        // Only a network failure may pass by itself; the others wait for the person (Retry).
        const nextAttemptAt = outcome.error === 'network' ? new Date(Date.parse(at) + backoffMs(row.attempts ?? 1)).toISOString() : null
        return unapplied('failed', { error: outcome.error, nextAttemptAt }, { type: 'failed', seq: row.id })
      }
      case 'signed_out':
        return unapplied('held', { holdReason: 'signed-out' }, { type: 'failed', seq: row.id })
      case 'moved':
        return unapplied('held', { holdReason: 'moved' }, { type: 'failed', seq: row.id })
      case 'refused': {
        if (outcome.reason === 'key-seen') {
          // Main has this key already: what became of it is main's to say (status at the next drain).
          await update(payload, ROWS, row.id, { state: 'unknown', sentAt: at }, req)
          return step('unknown')
        }
        const reason = HOLD_FOR[outcome.reason]
        if (reason) return unapplied('held', { holdReason: reason }, { type: 'failed', seq: row.id })
        return unapplied('failed', { error: 'rejected', nextAttemptAt: null }, { type: 'failed', seq: row.id })
      }
    }
    return { kind: 'idle' }
  })
}

/**
 * A row that never reached GitHub, by main's status ('none' or 'not_sent'): as any unsent outcome,
 * through afterUnapplied and the target's 'failed' event. It may go again (under a new key) as
 * `waiting`, unless a newer row for its target exists (superseded, so it never goes after it) or
 * its target no longer needs it (T26: closed). Found by the model checker and the lead's review.
 */
async function notReached(deps: SenderDeps, rowId: number, waitForRetry: boolean): Promise<SendStep | null> {
  const { payload } = deps
  const at = (deps.now ?? (() => new Date()))().toISOString()
  return inTransaction(payload, async (req) => {
    const row = (await byId(payload, ROWS, rowId, req)) as Row | null
    if (!row || (row.state !== 'sending' && row.state !== 'unknown')) return null
    const plans = (await targetRows(payload, row, req)).map(planRow)
    // 'none': main never saw it, so it may go again by itself. 'not_sent': main tried and GitHub may
    // have refused it (a 4xx), which status doesn't say, so it waits for the person's Retry (9b).
    const again: OutboxState = waitForRetry ? 'failed' : 'waiting'
    const state = afterUnapplied(planRow(row), plans, 'failed') === 'superseded' ? 'superseded' : again
    const data = state === 'failed' ? { state, nextAttemptAt: null } : { state }
    const target = state !== 'superseded' ? await targetOf(payload, row, req) : null
    if (!target) await update(payload, ROWS, row.id, data, req)
    else await apply(payload, req, row, target, transition(asSync(target), { type: 'failed', seq: row.id }, sentValue(row)), data, at)
    const now = (await byId(payload, ROWS, row.id, req)) as Row
    return { kind: 'settled', row: row.id, state: now.state } as SendStep
  })
}

/**
 * Rows left `sending` (a crash, or a send that never settled) and rows `unknown`, asked about through
 * main's status(key). Runs under the connection's lock, so no row found `sending` is one this
 * process is still sending. A status call main doesn't answer leaves the row as it is (the Czar).
 */
async function settlePending(deps: SenderDeps, connectionId: number): Promise<SendStep[]> {
  const steps: SendStep[] = []
  for (const row of (await openRows(deps.payload, connectionId)).filter((r) => r.state === 'sending' || r.state === 'unknown')) {
    let status: WriteStatus
    try {
      status = await deps.writer.status(row.key)
    } catch {
      continue // main didn't answer: never read as 'none' (that would resend) nor as 'unknown'
    }
    if (status.kind === 'queued' || status.kind === 'in_flight') continue // main is still on it
    if (status.kind === 'none' || status.kind === 'not_sent') {
      const s = await notReached(deps, row.id, status.kind === 'not_sent')
      if (s) steps.push(s)
      continue
    }
    if (status.kind === 'sent') {
      // Main says it reached GitHub: settled from that answer, once (main's status first, §5.3).
      if (!row.result?.applied) {
        const s = await settle(deps, row.id, { kind: 'sent', applied: status.applied, before: status.before ?? null })
        steps.push(s)
        if (s.kind === 'settled') await deps.writer.ack(row.key).catch(() => undefined)
      }
      continue
    }
    if (status.kind !== 'unknown') continue
    // Main can't tell either: only then does GitHub's value decide (§5.3). A row left sending is
    // unknown from now on; main's read before the write, if it has one, is stored on the row.
    if (row.state === 'sending') await settle(deps, row.id, { kind: 'unknown_outcome' })
    if (status.before) await inTransaction(deps.payload, (req) => update(deps.payload, ROWS, row.id, { result: { ...(row.result ?? {}), before: status.before } }, req))
    const now = (await byId(deps.payload, ROWS, row.id)) as Row | null
    if (now?.state === 'unknown') {
      const s = await settleByValue(deps, now)
      if (s) steps.push(s)
    }
  }
  return steps
}

/**
 * An unknown row settled by reading GitHub (§5.3, T10–T12): its value there means it landed; if not,
 * a newer row carries the edit on (superseded), or it is held for the person's review ("Not sent:
 * review to send again"), never resent by itself. `before` (main's read, from status 'unknown') is
 * copied if it landed and nothing was copied yet.
 */
async function settleByValue(deps: SenderDeps, row: Row): Promise<SendStep | null> {
  const { payload, provider } = deps
  const at = (deps.now ?? (() => new Date()))().toISOString()
  const before = row.result?.before
  const conn = await byId(payload, 'task-connections', idOf(row.connection))
  const link = await byId(payload, 'task-links', idOf(row.link))
  const item = await byId(payload, 'remote-items', idOf(link?.remoteItem))
  // Never left unknown for good (that would block the target, and unlinking): with no issue to read,
  // the row is held for the person (lead's third review, partial 2).
  const hold = async (reason: HoldReason): Promise<SendStep> => {
    await inTransaction(payload, async (req) => {
      const fresh = (await byId(payload, ROWS, row.id, req)) as Row | null
      if (fresh?.state === 'unknown') await update(payload, ROWS, row.id, { state: 'held', holdReason: reason }, req)
    })
    return { kind: 'settled', row: row.id, state: 'held', holdReason: reason }
  }
  if (!conn || !row.target) return null
  if (!item) return hold('missing')
  let raw: RawIssueFields | undefined
  try {
    const got = await provider.get(String(conn.accountId), String(item.repo), Number(item.number))
    if ('missing' in got) return hold(got.reason === 'moved' ? 'moved' : 'missing')
    raw = got.raw
  } catch {
    return null // GitHub couldn't be read: the next drain tries again
  }
  if (!raw) return hold('review-to-send')
  const remote = valueOf(fieldFrom(row.op, raw), row.target)
  return inTransaction(payload, async (req) => {
    const fresh = (await byId(payload, ROWS, row.id, req)) as Row | null
    if (fresh?.state !== 'unknown') return null
    const target = await targetOf(payload, fresh, req)
    const plans = (await targetRows(payload, fresh, req)).map(planRow)
    const newerRow = plans.some((p) => p.id !== fresh.id && p.createdAt > seqText(fresh.id) && !TERMINAL.has(p.state))
    const sent = sentValue(fresh)
    const verdict = settleUnknownUpdate({ remoteKnown: true, remoteEqualsSent: sameValue(remote, sent), newerRow })
    if (verdict === 'unknown') return null
    // Main's read is copied whatever the verdict: main can't say whether the write replaced it, and a
    // teammate's later change can hide that it landed (the model checker, lead's partial 1).
    if (before !== undefined && !fresh.result?.copied && !sameValue(valueOf(before, fresh.target!), sent)) {
      await writeCopy(payload, req, fresh, before, at)
      await update(payload, ROWS, fresh.id, { result: { ...(fresh.result ?? {}), copied: true } }, req)
    }
    const event: SyncEvent<Value> = verdict === 'sent' ? { type: 'applied', seq: fresh.id, value: sent } : { type: 'unknown-missed', seq: fresh.id, newerRow: verdict === 'superseded' }
    if (!target) await update(payload, ROWS, fresh.id, { state: verdict === 'sent' ? 'sent' : verdict === 'superseded' ? 'superseded' : 'held' }, req)
    else await apply(payload, req, fresh, target, transition(asSync(target), event, sent), {}, at)
    const done = (await byId(payload, ROWS, fresh.id, req)) as Row
    return { kind: 'settled', row: fresh.id, state: done.state, ...(done.holdReason ? { holdReason: done.holdReason as HoldReason } : {}) } as SendStep
  })
}

/** Start-up (§5.3): settles rows left `sending` or `unknown` through main's status(key). */
export function settleInFlight(deps: SenderDeps, connectionId: number): Promise<SendStep[]> {
  return locked(connectionId, () => settlePending(deps, connectionId))
}

/** Settles what is pending through main, then sends until nothing is ready, at most `max` sends. */
export function drain(deps: SenderDeps, connectionId: number, max = 50): Promise<SendStep[]> {
  return locked(connectionId, async () => {
    await settlePending(deps, connectionId)
    const steps: SendStep[] = []
    for (let i = 0; i < max; i++) {
      const s = await sendOne(deps, connectionId)
      if (s.kind === 'idle' || s.kind === 'busy') break
      steps.push(s)
    }
    return steps
  })
}
