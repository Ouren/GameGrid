/**
 * A fake of main's GitHub writer (src/github/writeOps.ts; docs/integrations/github-two-way-sync.md
 * revision 7) over the same in-memory repos as FakeGithubBroker, so a test can write and read back what
 * landed. No network, no tokens, no real names. It does what GitHub does and what main promises:
 *  - an update: main reads its fields first, and answers `conflict` without a window when they differ from `expected`;
 *  - the person's answer in main's window is `decide` (Send by default; Cancel, or the window expiring);
 *  - main reads again just before the write: a change in between is a `conflict` too (`afterWindow`
 *    runs between the window and that read; `afterMainRead` between that read and the write: the gap);
 *  - writes only to granted repos (the repo grant is the whole limit);
 *  - without push access, labels and assignees are silently dropped (GitHub, §3.4);
 *  - `forced` outcomes come first: offline, signed-out, busy, rate-limited, and a lost answer after
 *    the write landed (`lost-landed`) or before it (`lost-unsent`), or a read-back that fails (`unverified`).
 */
import {
  matchesCommentSnapshot,
  matchesMilestoneSnapshot,
  matchesSnapshot,
  updatedFields,
  updatedMilestoneFields,
  normalState,
  parseWriteRequest,
  type Applied,
  type CommentSnapshot,
  type GitHubWriterLike,
  type IssueSnapshot,
  type MilestoneSnapshot,
  type WriteArgs,
  type WriteOutcome,
  type WriteRequest,
  type WriteState,
} from '@/github/writeOps'

import type { FakeGithubBroker, MockIssue, MockRepo } from './fakeGithubBroker'

export type ForcedWrite = 'offline' | 'signed-out' | 'busy' | 'rate-limited' | 'label-gone' | 'lost-landed' | 'lost-unsent' | 'unverified'

const STATUS = {
  Backlog: { name: 'Backlog', category: 'backlog' },
  Todo: { name: 'Todo', category: 'planned' },
  'In progress': { name: 'In progress', category: 'started' },
  'In review': { name: 'In review', category: 'started' },
}

export class FakeGithubWriter implements GitHubWriterLike {
  /** Every write that reached GitHub, in order, for assertions such as "one create, never two". */
  log: { op: string; number?: number }[] = []
  /** Every request main accepted as well-formed, in order. */
  requests: WriteRequest[] = []
  /** Outcomes to force on the next writes, first in first out. */
  forced: ForcedWrite[] = []
  /** The person's answer in main's window. */
  decide: 'send' | 'cancel' | 'expire' = 'send'
  /** How many windows main opened. */
  windows = 0
  /** Runs after the person clicked Send, before main's last read. */
  afterWindow?: (req: WriteRequest) => void
  /** Runs after main's last read, before the write: the gap GitHub leaves open. */
  afterMainRead?: (req: WriteRequest) => void
  stopped = false
  /** Granted repo ids. */
  granted = new Set<number>()
  private tick = 0

  constructor(private readonly broker: FakeGithubBroker) {}

  private now(): string {
    return new Date(Date.UTC(2026, 11, 1, 12, 0, this.tick++)).toISOString()
  }

  async requestGrant(_accountId: string, repoIds: number[]) {
    if (this.decide !== 'send') return { granted: false }
    for (const id of repoIds) this.granted.add(id)
    return { granted: true }
  }

  async revoke(_accountId: string, repoId?: number) {
    for (const id of repoId === undefined ? [...this.granted] : [repoId]) this.granted.delete(id)
  }

  async state(): Promise<WriteState> {
    return { stopped: this.stopped, repoIds: [...this.granted] }
  }

  /** An update's fields as GitHub holds them now (raw), for main's reads. */
  snapshot(req: WriteRequest): IssueSnapshot | null {
    const repo = this.repoOf(req)
    const a = req.args as WriteArgs<'issue.update'>
    const issue = repo?.issues.find((i) => i.number === a.number)
    if (!issue) return null
    const out: IssueSnapshot = {}
    for (const f of updatedFields(a)) {
      if (f === 'title') out.title = issue.title
      if (f === 'body') out.body = issue.body ?? ''
      if (f === 'state') out.state = normalState(issue.state ?? 'open', issue.state_reason) as IssueSnapshot['state']
      if (f === 'status') out.status = issue.status?.name ?? null
      if (f === 'milestone') out.milestone = issue.milestone ?? null
      if (f === 'labels') out.labels = [...(issue.labels ?? [])]
      if (f === 'assignees') out.assignees = [...(issue.assignees ?? [])]
      if (f === 'fields') out.fields = Object.fromEntries((a.fields ?? []).map((x) => [String(x.fieldId), issue.fields?.[String(x.fieldId)] ?? null]))
    }
    return out
  }

  async write(raw: WriteRequest): Promise<WriteOutcome> {
    let req: WriteRequest
    try {
      req = parseWriteRequest(raw)
    } catch {
      return { kind: 'not_sent', reason: 'invalid' }
    }
    this.requests.push(req)
    if (req.op === 'issue.update') return this.update(req)
    if (req.op === 'comment.create' || req.op === 'comment.update' || req.op === 'comment.delete') return this.commentWrite(req)
    if (req.op === 'milestone.create' || req.op === 'milestone.update' || req.op === 'milestone.delete') return this.milestoneWrite(req)
    const forced = this.forced.shift()
    if (forced === 'offline' || forced === 'signed-out' || forced === 'busy' || forced === 'label-gone') return { kind: 'not_sent', reason: forced }
    if (forced === 'rate-limited') return { kind: 'not_sent', reason: 'rate-limited', retryAt: this.now() }
    if (this.stopped) return { kind: 'not_sent', reason: 'stopped' }
    const repo = this.repoOf(req)
    if (!repo) return { kind: 'not_sent', reason: 'not-found' }
    if (!this.granted.has(repo.id)) return { kind: 'not_sent', reason: 'no-grant' }
    // A create writes no existing field, so main has nothing to compare: it opens its window.
    this.windows++
    if (this.decide === 'cancel') return { kind: 'not_sent', reason: 'cancelled' }
    if (this.decide === 'expire') return { kind: 'not_sent', reason: 'expired' }
    this.afterWindow?.(req)
    if (forced === 'lost-unsent') return { kind: 'unknown' }
    this.afterMainRead?.(req)
    const result = this.apply(repo, req)
    if (result.kind !== 'sent') return result
    this.log.push({ op: req.op, number: result.applied.number })
    if (forced === 'lost-landed') return { kind: 'unknown' }
    if (forced === 'unverified') return { ...result, applied: { unverified: true } }
    return result
  }

  /** `issue.update`: one window for every change, main's reads compared per field, then the steps in order. */
  private async update(req: WriteRequest): Promise<WriteOutcome> {
    const forced = this.forced.shift()
    if (forced === 'offline' || forced === 'signed-out' || forced === 'busy' || forced === 'label-gone') return { kind: 'not_sent', reason: forced }
    if (forced === 'rate-limited') return { kind: 'not_sent', reason: 'rate-limited', retryAt: this.now() }
    if (this.stopped) return { kind: 'not_sent', reason: 'stopped' }
    const repo = this.repoOf(req)
    if (!repo) return { kind: 'not_sent', reason: 'not-found' }
    if (!this.granted.has(repo.id)) return { kind: 'not_sent', reason: 'no-grant' }
    const a = req.args as WriteArgs<'issue.update'>
    const issue = repo.issues.find((i) => i.number === a.number)
    if (!issue || issue.fate === 'gone') return { kind: 'not_sent', reason: 'not-found' }
    if (issue.pull) return { kind: 'not_sent', reason: 'invalid' }
    const expected = (req.expected as { snapshot: IssueSnapshot }).snapshot
    const first = this.snapshot(req)!
    if (!matchesSnapshot(a, expected, first)) return { kind: 'conflict', current: first }
    this.windows++
    if (this.decide === 'cancel') return { kind: 'not_sent', reason: 'cancelled' }
    if (this.decide === 'expire') return { kind: 'not_sent', reason: 'expired' }
    this.afterWindow?.(req)
    const before = this.snapshot(req)!
    if (!matchesSnapshot(a, expected, before)) return { kind: 'conflict', current: before }
    if (forced === 'lost-unsent') return { kind: 'unknown' }
    this.afterMainRead?.(req)
    const fold = (s: string) => s.toLowerCase()
    if (a.title !== undefined) issue.title = a.title
    if (a.body !== undefined) issue.body = a.body
    if (a.state !== undefined) {
      issue.state = a.state.state
      issue.state_reason = a.state.stateReason ?? 'reopened'
      // A reopened issue starts at Backlog; a closed one has the status of its reason.
      if (issue.status) issue.status = a.state.state === 'open' ? STATUS.Backlog : { name: 'Done', category: 'completed' }
    }
    const statusUnsent = a.status !== undefined && (repo.statusIgnored || !issue.status)
    if (a.status !== undefined && !statusUnsent) issue.status = STATUS[a.status]
    for (const f of a.fields ?? []) issue.fields = { ...(issue.fields ?? {}), [String(f.fieldId)]: f.value }
    if (a.milestone !== undefined) issue.milestone = a.milestone === null ? null : ((repo.milestones ?? []).find((m) => m.number === a.milestone)?.title ?? null)
    if (!repo.noPush) {
      for (const l of a.labelsAdd) {
        // GitHub makes a label the repository lacks.
        if (repo.labels && !repo.labels.some((x) => fold(x) === fold(l))) repo.labels.push(l)
        if (!(issue.labels ?? []).some((x) => fold(x) === fold(l))) issue.labels = [...(issue.labels ?? []), l]
      }
      issue.labels = (issue.labels ?? []).filter((x) => !a.labelsRemove.some((l) => fold(l) === fold(x)))
      for (const l of a.assigneesAdd) if (!(issue.assignees ?? []).includes(l)) issue.assignees = [...(issue.assignees ?? []), l]
      issue.assignees = (issue.assignees ?? []).filter((x) => !a.assigneesRemove.some((l) => fold(l) === fold(x)))
    }
    issue.updated_at = this.now()
    this.log.push({ op: req.op, number: issue.number })
    if (forced === 'lost-landed') return { kind: 'unknown' }
    return { kind: 'sent', applied: { ...this.applied(issue), ...(statusUnsent ? { statusUnsent: true } : {}) }, before: null }
  }

  private async commentWrite(req: WriteRequest): Promise<WriteOutcome> {
    const forced = this.forced.shift()
    if (forced === 'offline' || forced === 'signed-out' || forced === 'busy' || forced === 'label-gone') return { kind: 'not_sent', reason: forced }
    if (forced === 'rate-limited') return { kind: 'not_sent', reason: 'rate-limited', retryAt: this.now() }
    if (this.stopped) return { kind: 'not_sent', reason: 'stopped' }
    const repo = this.repoOf(req)
    if (!repo) return { kind: 'not_sent', reason: 'not-found' }
    if (!this.granted.has(repo.id)) return { kind: 'not_sent', reason: 'no-grant' }
    const a = req.args as { number: number; commentId?: number; body?: string }
    const issue = repo.issues.find((i) => i.number === a.number)
    if (!issue || issue.fate === 'gone') return { kind: 'not_sent', reason: 'not-found' }
    if (issue.pull) return { kind: 'not_sent', reason: 'invalid' }
    if ((repo.locked ?? []).includes(issue.number)) return { kind: 'not_sent', reason: 'locked' }
    const comments = (repo.comments ??= [])
    const signedInLogin = this.broker.accountList.find((x) => x.accountId === req.accountId)?.login ?? 'tester'

    if (req.op === 'comment.create') {
      this.windows++
      if (this.decide === 'cancel') return { kind: 'not_sent', reason: 'cancelled' }
      if (this.decide === 'expire') return { kind: 'not_sent', reason: 'expired' }
      this.afterWindow?.(req)
      if (forced === 'lost-unsent') return { kind: 'unknown' }
      this.afterMainRead?.(req)
      const id = Math.max(1000, ...comments.map((c) => c.id)) + 1
      const at = this.now()
      const created = { id, issueNumber: issue.number, body: a.body ?? '', author: signedInLogin, created_at: at, updated_at: at }
      comments.push(created)
      this.log.push({ op: req.op, number: issue.number })
      if (forced === 'lost-landed') return { kind: 'unknown' }
      return {
        kind: 'sent',
        applied: { number: issue.number, commentId: id, commentBody: created.body, commentAuthor: signedInLogin, commentCreatedAt: at, commentUpdatedAt: at },
        before: null,
      }
    }

    const existing = comments.find((c) => c.id === a.commentId && !c.fate)
    if (!existing) return { kind: 'not_sent', reason: 'not-found' }
    if (!existing.author || existing.author.toLowerCase() !== signedInLogin.toLowerCase()) return { kind: 'not_sent', reason: 'no-permission' }
    const expected = (req.expected as { comment: CommentSnapshot }).comment
    if (!matchesCommentSnapshot(expected, { body: existing.body })) return { kind: 'conflict', current: { body: existing.body } }
    this.windows++
    if (this.decide === 'cancel') return { kind: 'not_sent', reason: 'cancelled' }
    if (this.decide === 'expire') return { kind: 'not_sent', reason: 'expired' }
    this.afterWindow?.(req)
    if (existing.fate) return { kind: 'not_sent', reason: 'not-found' }
    if (!matchesCommentSnapshot(expected, { body: existing.body })) return { kind: 'conflict', current: { body: existing.body } }
    if (forced === 'lost-unsent') return { kind: 'unknown', current: { body: existing.body } }
    this.afterMainRead?.(req)
    const before = { body: existing.body }
    if (req.op === 'comment.update') {
      existing.body = a.body ?? ''
      existing.updated_at = this.now()
      this.log.push({ op: req.op, number: issue.number })
      if (forced === 'lost-landed') return { kind: 'unknown', current: { body: existing.body } }
      return {
        kind: 'sent',
        applied: { number: issue.number, commentId: existing.id, commentBody: existing.body, commentAuthor: existing.author, commentCreatedAt: existing.created_at, commentUpdatedAt: existing.updated_at },
        before,
      }
    }
    // comment.delete
    existing.fate = 'not_found'
    this.log.push({ op: req.op, number: issue.number })
    if (forced === 'lost-landed') return { kind: 'unknown' }
    return { kind: 'sent', applied: { number: issue.number, commentId: existing.id, deleted: true }, before }
  }

  private async milestoneWrite(req: WriteRequest): Promise<WriteOutcome> {
    const forced = this.forced.shift()
    if (forced === 'offline' || forced === 'signed-out' || forced === 'busy' || forced === 'label-gone') return { kind: 'not_sent', reason: forced }
    if (forced === 'rate-limited') return { kind: 'not_sent', reason: 'rate-limited', retryAt: this.now() }
    if (this.stopped) return { kind: 'not_sent', reason: 'stopped' }
    const repo = this.repoOf(req)
    if (!repo) return { kind: 'not_sent', reason: 'not-found' }
    if (!this.granted.has(repo.id)) return { kind: 'not_sent', reason: 'no-grant' }
    const list = (repo.milestones ??= [])
    const dayOf = (v: string | null | undefined) => (typeof v === 'string' && v.length >= 10 ? v.slice(0, 10) : null)

    if (req.op === 'milestone.create') {
      const a = req.args as WriteArgs<'milestone.create'>
      this.windows++
      if (this.decide === 'cancel') return { kind: 'not_sent', reason: 'cancelled' }
      if (this.decide === 'expire') return { kind: 'not_sent', reason: 'expired' }
      this.afterWindow?.(req)
      if (forced === 'lost-unsent') return { kind: 'unknown' }
      this.afterMainRead?.(req)
      const number = Math.max(0, ...list.map((m) => m.number)) + 1
      const made = {
        number,
        title: a.title,
        description: a.description ?? null,
        due_on: a.dueOn ? `${a.dueOn}T23:59:59Z` : null,
        state: (a.state ?? 'open') as 'open' | 'closed',
      }
      list.push(made)
      this.log.push({ op: req.op, number })
      if (forced === 'lost-landed') {
        return { kind: 'unknown', current: { title: made.title, description: made.description, dueOn: dayOf(made.due_on), state: made.state } }
      }
      return {
        kind: 'sent',
        applied: {
          milestoneNumber: made.number,
          milestoneTitle: made.title,
          milestoneDescription: made.description,
          milestoneDueOn: dayOf(made.due_on),
          milestoneState: made.state,
        },
        before: null,
      }
    }

    const a = req.args as WriteArgs<'milestone.update'> | WriteArgs<'milestone.delete'>
    const idx = list.findIndex((m) => m.number === a.number)
    if (idx === -1) return { kind: 'not_sent', reason: 'not-found' }
    const existing = list[idx]!
    const snap = (fields?: readonly (keyof MilestoneSnapshot)[]): MilestoneSnapshot => {
      const full: MilestoneSnapshot = {
        title: existing.title,
        description: existing.description ?? null,
        dueOn: dayOf(existing.due_on),
        state: existing.state ?? 'open',
      }
      if (!fields) return full
      const out: MilestoneSnapshot = {}
      for (const f of fields) out[f] = full[f] as never
      return out
    }
    const fields = req.op === 'milestone.update' ? updatedMilestoneFields(req.args as WriteArgs<'milestone.update'>) : (['title'] as const)
    const expected = (req.expected as { milestone: MilestoneSnapshot }).milestone
    const first = snap(fields)
    if (!matchesMilestoneSnapshot(fields, expected, first)) return { kind: 'conflict', current: first }
    this.windows++
    if (this.decide === 'cancel') return { kind: 'not_sent', reason: 'cancelled' }
    if (this.decide === 'expire') return { kind: 'not_sent', reason: 'expired' }
    this.afterWindow?.(req)
    const liveIdx = list.findIndex((m) => m.number === a.number)
    if (liveIdx === -1) return { kind: 'not_sent', reason: 'not-found' }
    const before = snap(fields)
    if (!matchesMilestoneSnapshot(fields, expected, before)) return { kind: 'conflict', current: before }
    if (forced === 'lost-unsent') return { kind: 'unknown', current: snap() }
    this.afterMainRead?.(req)

    if (req.op === 'milestone.update') {
      const u = req.args as WriteArgs<'milestone.update'>
      if (u.title !== undefined) existing.title = u.title
      if (u.description !== undefined) existing.description = u.description
      if (u.dueOn !== undefined) existing.due_on = u.dueOn ? `${u.dueOn}T23:59:59Z` : null
      if (u.state !== undefined) existing.state = u.state
      this.log.push({ op: req.op, number: existing.number })
      if (forced === 'lost-landed') return { kind: 'unknown', current: snap() }
      return {
        kind: 'sent',
        applied: {
          milestoneNumber: existing.number,
          milestoneTitle: existing.title,
          milestoneDescription: existing.description ?? null,
          milestoneDueOn: dayOf(existing.due_on),
          milestoneState: existing.state ?? 'open',
        },
        before,
      }
    }

    // milestone.delete
    list.splice(liveIdx, 1)
    this.log.push({ op: req.op, number: a.number })
    if (forced === 'lost-landed') return { kind: 'unknown' }
    return { kind: 'sent', applied: { milestoneNumber: a.number, deleted: true }, before }
  }

  private repoOf(req: Pick<WriteRequest, 'args'>): MockRepo | undefined {
    const id = (req.args as { repoId?: number }).repoId
    return [...this.broker.repos.values()].find((r) => r.id === id)
  }

  private labelsOf(repo: MockRepo): string[] {
    return repo.labels ?? [...new Set(repo.issues.flatMap((i) => i.labels ?? []))]
  }

  private applied(issue: MockIssue): Applied {
    return {
      number: issue.number,
      title: issue.title,
      body: issue.body ?? '',
      state: issue.state ?? 'open',
      stateReason: issue.state_reason ?? null,
      labels: [...(issue.labels ?? [])],
      assignees: [...(issue.assignees ?? [])],
    }
  }

  private apply(repo: MockRepo, req: WriteRequest): WriteOutcome {
    const a = req.args as Record<string, unknown>
    const canAssign = (login: string) => !repo.assignable || repo.assignable.includes(login)
    const findLabel = (name: unknown) => this.labelsOf(repo).find((x) => x.toLowerCase() === String(name).toLowerCase())
    {
      const labels = a.labels as string[]
      // GitHub makes a label the repository lacks.
      for (const l of labels) if (!findLabel(l) && repo.labels) repo.labels.push(l)
      const number = Math.max(0, ...repo.issues.map((i) => i.number)) + 1
      const issue: MockIssue = {
        number,
        title: a.title as string,
        body: a.body as string,
        state: 'open',
        // Without push access these are silently dropped.
        labels: repo.noPush ? [] : labels.map((l) => findLabel(l) ?? l),
        fields: repo.fieldsIgnored ? {} : Object.fromEntries(((a.fields as { fieldId: number; value: string | number | null }[] | undefined) ?? []).map((f) => [String(f.fieldId), f.value])),
        assignees: repo.noPush ? [] : (a.assignees as string[]).filter(canAssign),
        updated_at: this.now(),
        ...(repo.statuses ? { status: STATUS[(!repo.statusIgnored && (a.status as keyof typeof STATUS)) || 'Backlog'] } : {}),
      }
      repo.issues.push(issue)
      // As main reads a create back: a status not taken, and field values not there, are unsent.
      const setFields = ((a.fields as { value: unknown }[] | undefined) ?? []).some((f) => f.value !== null)
      const statusUnsent = a.status !== undefined && (!repo.statuses || !!repo.statusIgnored)
      return { kind: 'sent', applied: { ...this.applied(issue), ...(statusUnsent ? { statusUnsent: true } : {}), ...(setFields && repo.fieldsIgnored ? { fieldsUnsent: true } : {}) }, before: null }
    }
  }
}
