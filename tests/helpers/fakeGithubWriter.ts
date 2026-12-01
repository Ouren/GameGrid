/**
 * A fake of main's GitHub writer (src/github/writeOps.ts; docs/integrations/github-two-way-sync.md
 * §7.1, §7.6) over the same in-memory repos as FakeGithubBroker, so a test can send a write and
 * read back what landed. No network, no tokens, no real names. It does what GitHub does and what
 * main promises:
 *  - a key it has seen is refused (main's sent-keys record);
 *  - without push access, labels, milestone and assignees are silently dropped (GitHub, §6.1);
 *  - a comment to a locked issue is refused as `locked`;
 *  - a label the repo doesn't have is refused as `label-gone`, so no add ever creates one;
 *  - an assignee GitHub won't take is silently skipped;
 *  - a removal of what's already gone is success;
 *  - `forced` outcomes come first, including "it landed but no answer came" (`unknown-landed`).
 *  - B2 (§7.6): main reads the field just before the write, and refuses `changed-since-approval`
 *    (with its read as `current`) when that differs from the request's `expected` (b2Matches);
 *  - a sent write carries `before`, main's read, also through status(key) until ack(key) and the
 *    keep period end (dropBefore stands in for that end).
 * `read(req)` is GameGrid's own read just before sending, for building `expected`. `afterMainRead`
 * runs between main's read and the write: a test changes GitHub there to make the race of §5.4.
 */
import {
  b2Matches,
  fieldOf,
  normalState,
  parseWriteRequest,
  type Applied,
  type FieldValue,
  type GitHubWriterLike,
  type WriteOutcome,
  type WriteRequest,
  type WriteStatus,
} from '@/github/writeOps'

import type { FakeGithubBroker, MockIssue, MockRepo } from './fakeGithubBroker'

export type ForcedWrite = 'unknown-landed' | 'unknown-lost' | 'not-sent-network' | 'rate-limited' | 'signed-out' | 'moved' | 'rejected' | 'no-permission'

export class FakeGithubWriter implements GitHubWriterLike {
  /** Every request that reached GitHub, in order, for assertions such as "one create, never two". */
  log: { key: string; op: string }[] = []
  /** Outcomes to force on the next writes, first in first out. */
  forced: ForcedWrite[] = []
  /** Runs after main's read and B2 check, before the write: change GitHub here to make the race. */
  afterMainRead?: (req: WriteRequest) => void
  /** Keys the server has acknowledged (ack). */
  acked = new Set<string>()
  private keys = new Map<string, WriteStatus>()
  private tick = 0

  constructor(private readonly broker: FakeGithubBroker) {}

  private now(): string {
    return new Date(Date.UTC(2026, 10, 27, 12, 0, this.tick++)).toISOString()
  }

  /** status(key) answers 'sent' without the values main read back (Czar B11 after a restart). */
  bareStatus = false

  async status(key: string): Promise<WriteStatus> {
    const s = this.keys.get(key) ?? { kind: 'none' }
    return this.bareStatus && s.kind === 'sent' ? { ...s, applied: {} } : s
  }

  async ack(key: string): Promise<void> {
    if (this.keys.has(key)) this.acked.add(key)
  }

  /** Main's keep period has ended: status(key) no longer carries `before`. */
  dropBefore(key: string): void {
    const s = this.keys.get(key)
    if (s && (s.kind === 'sent' || s.kind === 'unknown')) {
      const rest: Record<string, unknown> = { ...s }
      delete rest.before
      this.keys.set(key, rest as WriteStatus)
    }
  }

  /** The op's field as GitHub holds it now; null for an op with no field, or no such issue. */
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
      case 'milestone':
        return { milestone: issue.milestone ? (repo.milestones?.find((m) => m.title === issue.milestone)?.number ?? null) : null }
      case 'labels':
        return { labels: [...(issue.labels ?? [])] }
      case 'assignees':
        return { assignees: [...(issue.assignees ?? [])] }
    }
  }

  async write(raw: WriteRequest): Promise<WriteOutcome> {
    let req: WriteRequest
    try {
      req = parseWriteRequest(raw)
    } catch {
      return { kind: 'refused', reason: 'invalid' }
    }
    if (this.keys.has(req.key)) return { kind: 'refused', reason: 'key-seen' }
    const repo = this.repoOf(req)
    if (!repo) return { kind: 'not_sent', error: 'gone' }
    // Main's own read just before the write, and B2.
    const before = this.read(req)
    if (fieldOf(req.op) !== null && before !== null && !b2Matches(req, before)) {
      this.keys.set(req.key, { kind: 'not_sent' })
      return { kind: 'refused', reason: 'changed-since-approval', current: before }
    }
    const forced = this.forced.shift()
    switch (forced) {
      case 'not-sent-network':
      case 'rejected':
      case 'no-permission':
        this.keys.set(req.key, { kind: 'not_sent' })
        return { kind: 'not_sent', error: forced === 'not-sent-network' ? 'network' : forced }
      case 'rate-limited':
        this.keys.set(req.key, { kind: 'not_sent' })
        return { kind: 'rate_limited', retryAt: this.now() }
      case 'signed-out':
        this.keys.set(req.key, { kind: 'not_sent' })
        return { kind: 'signed_out' }
      case 'moved':
        this.keys.set(req.key, { kind: 'not_sent' })
        return { kind: 'moved' }
      case 'unknown-lost':
        // The request never reached GitHub, but the caller can't know that. Main had read the field.
        this.keys.set(req.key, { kind: 'unknown', before })
        return { kind: 'unknown_outcome' }
    }
    this.afterMainRead?.(req)
    const result = this.apply(repo, req, before)
    if (result.kind !== 'sent') {
      this.keys.set(req.key, { kind: 'not_sent' })
      return result
    }
    this.log.push({ key: req.key, op: req.op })
    this.keys.set(req.key, result)
    return forced === 'unknown-landed' ? { kind: 'unknown_outcome' } : result
  }

  private repoOf(req: WriteRequest): MockRepo | undefined {
    const id = (req.args as { repoId?: number }).repoId
    return [...this.broker.repos.values()].find((r) => r.id === id)
  }

  private labelsOf(repo: MockRepo): string[] {
    return repo.labels ?? [...new Set(repo.issues.flatMap((i) => i.labels ?? []))]
  }

  private applied(repo: MockRepo, issue: MockIssue): Applied {
    return {
      number: issue.number,
      title: issue.title,
      state: issue.state ?? 'open',
      labels: [...(issue.labels ?? [])],
      assignees: [...(issue.assignees ?? [])],
      milestone: issue.milestone ? (repo.milestones?.find((m) => m.title === issue.milestone)?.number ?? null) : null,
    }
  }

  private apply(repo: MockRepo, req: WriteRequest, before: FieldValue | null): WriteOutcome {
    const a = req.args as Record<string, unknown>
    const canAssign = (login: string) => !repo.assignable || repo.assignable.includes(login)
    const findLabel = (name: unknown) => this.labelsOf(repo).find((x) => x.toLowerCase() === String(name).toLowerCase())
    if (req.op === 'issue.create') {
      const labels = a.labels as string[]
      if (labels.some((l) => !findLabel(l))) return { kind: 'refused', reason: 'label-gone' }
      const number = Math.max(0, ...repo.issues.map((i) => i.number)) + 1
      const milestone = a.milestone === null ? null : (repo.milestones?.find((m) => m.number === a.milestone)?.title ?? null)
      const issue: MockIssue = {
        number,
        title: a.title as string,
        body: a.body as string,
        state: 'open',
        // Without push access these are silently dropped (§6.1).
        labels: repo.noPush ? [] : labels.map((l) => findLabel(l)!),
        assignees: repo.noPush ? [] : (a.assignees as string[]).filter(canAssign),
        milestone: repo.noPush ? null : milestone,
        updated_at: this.now(),
      }
      repo.issues.push(issue)
      return { kind: 'sent', applied: this.applied(repo, issue), before: null }
    }
    const issue = repo.issues.find((i) => i.number === a.number)
    if (!issue || issue.fate === 'gone') return { kind: 'not_sent', error: 'gone' }
    if (issue.fate === 'moved') return { kind: 'moved' }
    if (issue.pull) return { kind: 'refused', reason: 'invalid' } // main refuses pull requests (Czar B2)
    let commentId: number | undefined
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
      case 'issue.setMilestone':
        if (!repo.noPush) issue.milestone = a.milestone === null ? null : (repo.milestones?.find((m) => m.number === a.milestone)?.title ?? issue.milestone)
        break
      case 'issue.labels.add': {
        const name = findLabel(a.label)
        if (!name) return { kind: 'refused', reason: 'label-gone' }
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
      case 'issue.comment.create':
        if (repo.locked?.includes(issue.number)) return { kind: 'not_sent', error: 'locked' }
        commentId = 5000 + this.log.length + 1
        break
      default:
        return { kind: 'refused', reason: 'invalid' }
    }
    issue.updated_at = this.now()
    return { kind: 'sent', applied: { ...this.applied(repo, issue), ...(commentId ? { commentId } : {}) }, before }
  }
}
