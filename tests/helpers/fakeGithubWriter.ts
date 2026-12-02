/**
 * A fake of main's GitHub writer (src/github/writeOps.ts; docs/integrations/github-two-way-sync.md
 * revision 7) over the same in-memory repos as FakeGithubBroker, so a test can write and read back what
 * landed. No network, no tokens, no real names. It does what GitHub does and what main promises:
 *  - main reads the field first, and answers `conflict` without a window when it differs from `expected`;
 *  - the person's answer in main's window is `decide` (Send by default; Cancel, or the window expiring);
 *  - main reads again just before the write: a change in between is a `conflict` too (`afterWindow`
 *    runs between the window and that read; `afterMainRead` between that read and the write: the gap);
 *  - writes only to granted repos (the repo grant is the whole limit);
 *  - without push access, labels and assignees are silently dropped (GitHub, §3.4);
 *  - a label the repo doesn't have is refused as `label-gone`, so no add ever creates one;
 *  - a removal of what's already gone is success;
 *  - `forced` outcomes come first: offline, signed-out, busy, rate-limited, and a lost answer after
 *    the write landed (`lost-landed`) or before it (`lost-unsent`), or a read-back that fails (`unverified`).
 */
import {
  matchesExpected,
  matchesSnapshot,
  updatedFields,
  fieldOf,
  normalState,
  parseWriteRequest,
  type Applied,
  type FieldValue,
  type GitHubWriterLike,
  type IssueSnapshot,
  type WriteArgs,
  type WriteOutcome,
  type WriteRequest,
  type WriteState,
} from '@/github/writeOps'

import type { FakeGithubBroker, MockIssue, MockRepo } from './fakeGithubBroker'

export type ForcedWrite = 'offline' | 'signed-out' | 'busy' | 'rate-limited' | 'lost-landed' | 'lost-unsent' | 'unverified'

export class FakeGithubWriter implements GitHubWriterLike {
  /** Every write that reached GitHub, in order, for assertions such as "one create, never two". */
  log: { op: string; number?: number }[] = []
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

  /** The op's field as GitHub holds it now (raw); null for a create, or no such issue. */
  read(req: Pick<WriteRequest, 'op' | 'args'>): FieldValue | null {
    const field = fieldOf(req.op)
    const repo = this.repoOf(req as WriteRequest)
    const issue = repo?.issues.find((i) => i.number === (req.args as { number?: number }).number)
    if (!field || !repo || !issue) return null
    switch (field) {
      case 'title':
        return { title: issue.title }
      case 'body':
        return { body: issue.body ?? '' }
      case 'state':
        return normalState(issue.state ?? 'open', issue.state_reason)
      case 'labels':
        return { labels: [...(issue.labels ?? [])] }
      case 'assignees':
        return { assignees: [...(issue.assignees ?? [])] }
    }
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
    if (req.op === 'issue.update') return this.update(req)
    const forced = this.forced.shift()
    if (forced === 'offline' || forced === 'signed-out' || forced === 'busy') return { kind: 'not_sent', reason: forced }
    if (forced === 'rate-limited') return { kind: 'not_sent', reason: 'rate-limited', retryAt: this.now() }
    if (this.stopped) return { kind: 'not_sent', reason: 'stopped' }
    const repo = this.repoOf(req)
    if (!repo) return { kind: 'not_sent', reason: 'not-found' }
    if (!this.granted.has(repo.id)) return { kind: 'not_sent', reason: 'no-grant' }
    const number = (req.args as { number?: number }).number
    if (number !== undefined) {
      const issue = repo.issues.find((i) => i.number === number)
      if (!issue || issue.fate === 'gone') return { kind: 'not_sent', reason: 'not-found' }
      if (issue.fate === 'moved') return { kind: 'not_sent', reason: 'moved' }
      if (issue.pull) return { kind: 'not_sent', reason: 'invalid' } // main refuses pull requests
    }
    // Main reads first: a known conflict never opens a window.
    const first = this.read(req)
    if (fieldOf(req.op) !== null && first !== null && !matchesExpected(req, first)) return { kind: 'conflict', current: first }
    this.windows++
    if (this.decide === 'cancel') return { kind: 'not_sent', reason: 'cancelled' }
    if (this.decide === 'expire') return { kind: 'not_sent', reason: 'expired' }
    this.afterWindow?.(req)
    // Main's last read, just before the write.
    const before = this.read(req)
    if (fieldOf(req.op) !== null && before !== null && !matchesExpected(req, before)) return { kind: 'conflict', current: before }
    if (forced === 'lost-unsent') return { kind: 'unknown', ...(before ? { current: before } : {}) }
    this.afterMainRead?.(req)
    const result = this.apply(repo, req, before)
    if (result.kind !== 'sent') return result
    this.log.push({ op: req.op, number: result.applied.number })
    if (forced === 'lost-landed') {
      const after = this.read({ op: req.op, args: { ...(req.args as object), number: result.applied.number } as never })
      return { kind: 'unknown', ...(after ? { current: after } : {}) }
    }
    if (forced === 'unverified') return { ...result, applied: { unverified: true } }
    return result
  }

  /** `issue.update`: one window for every change, main's reads compared per field, then the steps in order. */
  private async update(req: WriteRequest): Promise<WriteOutcome> {
    const forced = this.forced.shift()
    if (forced === 'offline' || forced === 'signed-out' || forced === 'busy') return { kind: 'not_sent', reason: forced }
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
    }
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
    return { kind: 'sent', applied: this.applied(issue), before: null }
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

  private apply(repo: MockRepo, req: WriteRequest, before: FieldValue | null): WriteOutcome {
    const a = req.args as Record<string, unknown>
    const canAssign = (login: string) => !repo.assignable || repo.assignable.includes(login)
    const findLabel = (name: unknown) => this.labelsOf(repo).find((x) => x.toLowerCase() === String(name).toLowerCase())
    if (req.op === 'issue.create') {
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
        fields: Object.fromEntries(((a.fields as { fieldId: number; value: string | number | null }[] | undefined) ?? []).map((f) => [String(f.fieldId), f.value])),
        assignees: repo.noPush ? [] : (a.assignees as string[]).filter(canAssign),
        updated_at: this.now(),
      }
      repo.issues.push(issue)
      return { kind: 'sent', applied: this.applied(issue), before: null }
    }
    const issue = repo.issues.find((i) => i.number === a.number)!
    switch (req.op) {
      case 'issue.setTitle':
        issue.title = a.title as string
        break
      case 'issue.setBody':
        issue.body = a.body as string
        break
      case 'issue.setState':
        issue.state = a.state as 'open' | 'closed'
        issue.state_reason = (a.stateReason as string | null) ?? (a.state === 'open' ? 'reopened' : null)
        break
      case 'issue.labels.add': {
        const name = findLabel(a.label)
        if (!name) return { kind: 'not_sent', reason: 'label-gone' }
        if (!repo.noPush && !(issue.labels ?? []).some((x) => x.toLowerCase() === name.toLowerCase())) issue.labels = [...(issue.labels ?? []), name]
        break
      }
      case 'issue.labels.remove':
        // Already gone is success: the intended state is reached.
        if (!repo.noPush) issue.labels = (issue.labels ?? []).filter((x) => x.toLowerCase() !== String(a.label).toLowerCase())
        break
      case 'issue.assignees.add':
        if (!repo.noPush && canAssign(a.login as string) && !(issue.assignees ?? []).includes(a.login as string)) issue.assignees = [...(issue.assignees ?? []), a.login as string]
        break
      case 'issue.assignees.remove':
        if (!repo.noPush) issue.assignees = (issue.assignees ?? []).filter((x) => x !== a.login)
        break
      default:
        return { kind: 'not_sent', reason: 'invalid' }
    }
    issue.updated_at = this.now()
    return { kind: 'sent', applied: this.applied(issue), before }
  }
}
