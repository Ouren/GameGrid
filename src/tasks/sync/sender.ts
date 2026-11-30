/**
 * The outbox sender (docs/integrations/github-two-way-sync.md §5.1–§5.4, §7.6). Server only.
 *
 * One row at a time, in three steps, and never a network wait inside a transaction:
 *  1. Read (no transaction): pick the next row (outboxPlan's nextToSend) and read its issue from
 *     GitHub through the provider. That read is GameGrid's read just before sending.
 *  2. Claim (one transaction): pick again, check the row may still go (removal.ts' sendRefusal,
 *     two-way on), and compare GitHub's value with the target's base. If GitHub changed, the target
 *     takes the pass (a conflict, its rows held) and nothing is sent. Otherwise the row is marked
 *     `sending` and committed before the request.
 *  3. Send, then settle (one transaction): main's outcome becomes a fieldSync event; the target, the
 *     row and the recovery copy of GitHub's replaced value (§5.5) are written together. Main is told
 *     (ack) only after that commits.
 * A row left `sending` by a crash is settled at start-up through main's status(key).
 *
 * Main does the writing, with its own checks (B2: its read must match `expected`). Nothing here
 * talks HTTP. Not yet sent here: creates (they need the link made) and milestones (the provider
 * reads a milestone's title, main needs its number). Rows for them are never picked.
 */
import type { Payload, PayloadRequest } from 'payload'

import { normalState, type Applied, type FieldValue, type GitHubWriterLike, type WriteOp, type WriteOutcome, type WriteRequest, type WriteStatus } from '../../github/writeOps'
import { inTransaction } from '../../model/tx'
import type { RemoteItemData, TaskProvider } from '../providers/types'
import { ProviderError } from '../providers/types'
import { sameValue, transition, type Outcome, type SyncEvent, type TargetSync } from './fieldSync'
import { newOutboxKey } from './outbox'
import { afterUnapplied, nextToSend, TERMINAL, type OutboxState, type PlanRow } from './outboxPlan'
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

/** Row ids are the outbox sequence; padded so planChange's string order is numeric order. */
const seqText = (id: number) => String(id).padStart(15, '0')
const planRow = (r: Row): PlanRow => ({ id: r.id, target: r.target ?? null, state: r.state, createdAt: seqText(r.id), nextAttemptAt: r.nextAttemptAt ?? null, dependsOn: idOf(r.dependsOn) })

async function openRows(payload: Payload, connectionId: number, req?: PayloadRequest): Promise<Row[]> {
  const open: OutboxState[] = ['waiting', 'held', 'sending', 'unknown', 'failed']
  const rows = (await find(payload, ROWS, { and: [{ connection: { equals: connectionId } }, { state: { in: open } }] }, req)) as Row[]
  return rows.sort((a, b) => a.id - b.id)
}

/** The next sendable row; rows the sender doesn't send yet stay where they are. */
function pick(rows: Row[], now: Date): Row | null {
  if (rows.some((r) => r.state === 'sending')) return rows.find((r) => r.state === 'sending') ?? null
  const chosen = nextToSend(rows.filter((r) => SENDABLE.has(r.op)).map(planRow), now.toISOString())
  return chosen ? (rows.find((r) => r.id === chosen.id) ?? null) : null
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

/** The op's field as an issue holds it (main's FieldValue): GameGrid's read becomes `expected`. */
function fieldFrom(op: WriteOp, item: RemoteItemData): FieldValue {
  switch (op) {
    case 'issue.setTitle':
      return { title: item.title }
    case 'issue.setBody':
      return { body: item.bodyMarkdown ?? '' }
    case 'issue.setState':
      return normalState(item.state, item.stateReason)
    case 'issue.labels.add':
    case 'issue.labels.remove':
      return { labels: [...item.labels] }
    default:
      return { assignees: [...item.assignees] }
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

async function targetOf(payload: Payload, link: number, target: string, req: PayloadRequest): Promise<TargetDoc | null> {
  return ((await find(payload, TARGETS, { and: [{ link: { equals: link } }, { target: { equals: target } }] }, req))[0] as TargetDoc | undefined) ?? null
}

/**
 * Applies a transition's outcome for `row`'s target: the target, the row, the target's other rows,
 * and the recovery copy of GitHub's replaced value, all in `req`'s transaction.
 */
async function apply(payload: Payload, req: PayloadRequest, row: Row, target: TargetDoc, out: Outcome<Value>, rowData: Record<string, unknown>, at: string): Promise<void> {
  const n = out.next
  await update(payload, TARGETS, target.id, { state: n.state, reason: n.reason ?? null, editSeq: n.editSeq, base: { value: n.base }, mirror: { value: n.mirror }, since: at }, req)
  if (out.recoverGithub) {
    // §5.5, GitHub's side: the value main read just before the write, before the base moves on.
    const taskId = idOf(row.task)
    const task = await byId(payload, 'tasks', taskId, req)
    if (taskId !== null) {
      await payload.create({
        collection: 'task-events' as never,
        data: {
          task: idOf(task?.ref) ?? taskId,
          taskTitle: String(task?.title ?? ''),
          at,
          source: 'sent',
          field: `github:${row.target}`,
          from: { value: out.recoverGithub.value },
          to: { value: sentValue(row) },
        } as never,
        req,
        depth: 0,
      })
    }
  }
  const others = (await find(payload, ROWS, { and: [{ link: { equals: idOf(row.link) } }, { target: { equals: row.target } }, { id: { not_equals: row.id } }] }, req)) as Row[]
  const open = others.filter((o) => !TERMINAL.has(o.state) && o.state !== 'sending' && o.state !== 'unknown')
  if (out.holdRows) for (const o of open) if (o.state !== 'held') await update(payload, ROWS, o.id, { state: 'held', holdReason: 'changed-since-approval' }, req)
  if (out.supersedeRows) for (const o of open) await update(payload, ROWS, o.id, { state: 'superseded' }, req)
  const closed = out.closeRow ? { state: out.closeRow } : {}
  const hold = out.holdForReview ? { state: 'held', holdReason: 'review-to-send' } : {}
  await update(payload, ROWS, row.id, { ...rowData, ...closed, ...hold }, req)
}

// ---- one step -------------------------------------------------------------------------------------

type Claim = { kind: 'go'; request: WriteRequest; row: Row } | { kind: 'stop'; step: SendStep }

/** Sends at most one row of the connection. Never throws for GitHub's or main's answers. */
export async function sendNext(deps: SenderDeps, connectionId: number): Promise<SendStep> {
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
  let read: RemoteItemData | null = null
  if (item) {
    try {
      const got = await provider.get(String(conn.accountId), String(item.repo), Number(item.number))
      if ('missing' in got) return holdRow(payload, first.id, got.reason === 'moved' ? 'moved' : 'missing')
      read = got.item
    } catch (e) {
      if (e instanceof ProviderError && e.kind === 'unauthorized') return holdRow(payload, first.id, 'signed-out')
      return { kind: 'idle' } // GitHub couldn't be read: try again later; nothing was sent
    }
  }

  // 2. Claim, in one transaction.
  const claim = await inTransaction<Claim>(payload, async (req) => {
    const c = await byId(payload, 'task-connections', connectionId, req)
    if (!c || c.mode !== 'two-way') return { kind: 'stop', step: { kind: 'idle' } }
    const row = pick(await openRows(payload, connectionId, req), now())
    if (!row || row.id !== first.id || row.state === 'sending') return { kind: 'stop', step: { kind: 'idle' } } // something changed: start again
    const repos = Array.isArray(c.repos) ? (c.repos as { repoId: number }[]) : []
    const refusal = sendRefusal({ op: row.op, connection: row.connection, task: row.task, link: row.link, args: row.args }, repos)
    const target = !refusal && row.target && idOf(row.link) !== null ? await targetOf(payload, idOf(row.link)!, row.target, req) : null
    const why = refusal ?? (!read ? 'no-link' : !target ? 'no-target' : null)
    if (why || !read || !target) {
      await update(payload, ROWS, row.id, { state: 'discarded' }, req)
      return { kind: 'stop', step: { kind: 'refused', row: row.id, why: why ?? 'no-target' } }
    }
    const expected = fieldFrom(row.op, read)
    const github = valueOf(expected, row.target!)
    const sync = asSync(target)
    if (!sameValue(github, sync.base)) {
      // GitHub changed since the base: the pass decides (T14), and this row is not sent.
      const out = transition(sync, { type: 'pass', remote: github }, sentValue(row))
      const rowData = out.holdRows ? { state: 'held', holdReason: 'changed-since-approval' } : out.supersedeRows ? { state: 'superseded' } : {}
      await apply(payload, req, row, target, out, rowData, now().toISOString())
      return { kind: 'stop', step: { kind: 'conflict', row: row.id } }
    }
    // Main keeps every key it was given, sent or not. A row that goes again after main answered it
    // (failed, or held and released) has never reached GitHub, so it goes under a new key; a row
    // that may have reached GitHub (unknown) is never sent again by itself.
    const key = (row.attempts ?? 0) > 0 ? newOutboxKey() : row.key
    await update(payload, ROWS, row.id, { state: 'sending', key, attempts: (row.attempts ?? 0) + 1, error: null, holdReason: null }, req)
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
  if (outcome.kind === 'sent') await writer.ack(claim.row.key).catch(() => undefined)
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
  'not-linked': 'missing',
  'label-gone': 'label-gone',
  stopped: 'paused',
}

/**
 * Main's outcome for a row that was `sending`, in one transaction: the row, its target and the
 * recovery copy. Also used at start-up with an outcome made from status(key).
 */
export async function settle(deps: SenderDeps, rowId: number, outcome: WriteOutcome): Promise<SendStep> {
  const { payload } = deps
  const at = (deps.now ?? (() => new Date()))().toISOString()
  return inTransaction(payload, async (req): Promise<SendStep> => {
    const row = (await byId(payload, ROWS, rowId, req)) as Row | null
    if (!row || row.state !== 'sending') return { kind: 'idle' }
    const all = (await find(payload, ROWS, { and: [{ link: { equals: idOf(row.link) } }, { target: { equals: row.target } }] }, req)) as Row[]
    const plans = all.map(planRow)
    const target = row.target && idOf(row.link) !== null ? await targetOf(payload, idOf(row.link)!, row.target, req) : null
    const sent = sentValue(row)
    const step = (state: OutboxState, extra: { holdReason?: HoldReason; error?: SendError } = {}): SendStep => ({ kind: 'settled', row: row.id, state, ...extra })
    const run = async (event: SyncEvent<Value>, rowData: Record<string, unknown>) => {
      if (!target) return update(payload, ROWS, row.id, rowData, req)
      await apply(payload, req, row, target, transition(asSync(target), event, sent), rowData, at)
    }
    const unapplied = async (as: 'failed' | 'held' | 'unknown', data: { holdReason?: HoldReason; error?: SendError; nextAttemptAt?: string | null; sentAt?: string }, event: SyncEvent<Value>): Promise<SendStep> => {
      const state = afterUnapplied(planRow(row), plans, as)
      await run(event, { ...data, state })
      return step(state, { holdReason: data.holdReason, error: data.error })
    }

    switch (outcome.kind) {
      case 'sent': {
        const value = appliedValue(row, outcome.applied)
        const before = outcome.before === null ? undefined : valueOf(outcome.before, row.target ?? '')
        const done = { result: { applied: outcome.applied }, sentAt: at }
        if (value === undefined) {
          // Main couldn't read its write back (Czar B7): settled by the next read, never resent.
          await run({ type: 'unknown', seq: row.id }, { ...done, state: 'unknown' })
          return step('unknown')
        }
        if (sameValue(value, sent)) {
          await run({ type: 'applied', seq: row.id, value, ...(before !== undefined ? { before } : {}) }, done)
          return step('sent')
        }
        // GitHub kept something else (without push access it drops labels and assignees: §6.1).
        await run({ type: 'not-applied', seq: row.id, remote: value }, done)
        return step('not-applied')
      }
      case 'unknown_outcome':
        return unapplied('unknown', { sentAt: at }, { type: 'unknown', seq: row.id })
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
          // Main has this key already: what became of it is main's to say (status at the next start).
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
 * Start-up (§5.3): a row left `sending` may have reached GitHub. Main's status(key) settles it; a
 * key main never saw was never sent, so the row may go again.
 */
export async function settleInFlight(deps: SenderDeps, connectionId: number): Promise<SendStep[]> {
  const steps: SendStep[] = []
  for (const row of (await openRows(deps.payload, connectionId)).filter((r) => r.state === 'sending')) {
    let status: WriteStatus
    try {
      status = await deps.writer.status(row.key)
    } catch {
      // Main didn't answer: the row stays `sending` and is asked about again (Czar). Never read as
      // 'none' (that would resend), nor as 'unknown' (main may well know).
      continue
    }
    if (status.kind === 'queued' || status.kind === 'in_flight') continue // main is still on it
    if (status.kind === 'none' || status.kind === 'not_sent') {
      await inTransaction(deps.payload, async (req) => {
        const fresh = (await byId(deps.payload, ROWS, row.id, req)) as Row | null
        if (fresh?.state === 'sending') await update(deps.payload, ROWS, row.id, { state: 'waiting' }, req)
      })
      steps.push({ kind: 'settled', row: row.id, state: 'waiting' })
      continue
    }
    const outcome: WriteOutcome = status.kind === 'sent' ? { kind: 'sent', applied: status.applied, before: status.before ?? null } : { kind: 'unknown_outcome' }
    steps.push(await settle(deps, row.id, outcome))
    if (status.kind === 'sent') await deps.writer.ack(row.key).catch(() => undefined)
  }
  return steps
}

/** Sends until nothing is ready, at most `max` steps. */
export async function drain(deps: SenderDeps, connectionId: number, max = 50): Promise<SendStep[]> {
  const steps: SendStep[] = []
  for (let i = 0; i < max; i++) {
    const s = await sendNext(deps, connectionId)
    if (s.kind === 'idle' || s.kind === 'busy') break
    steps.push(s)
  }
  return steps
}
