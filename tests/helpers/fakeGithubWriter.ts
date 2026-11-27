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
 * Projects are not here yet: they come with T4 and its constant GraphQL documents.
 */
import { parseWriteRequest, type Applied, type GitHubWriterLike, type WriteOutcome, type WriteRequest, type WriteStatus } from '@/github/writeOps'

import type { FakeGithubBroker, MockIssue, MockRepo } from './fakeGithubBroker'

export type ForcedWrite = 'unknown-landed' | 'unknown-lost' | 'not-sent-network' | 'rate-limited' | 'signed-out' | 'moved' | 'rejected' | 'no-permission'

export class FakeGithubWriter implements GitHubWriterLike {
  /** Every request that reached GitHub, in order, for assertions such as "one create, never two". */
  log: { key: string; op: string }[] = []
  /** Outcomes to force on the next writes, first in first out. */
  forced: ForcedWrite[] = []
  private keys = new Map<string, WriteStatus>()
  private tick = 0

  constructor(private readonly broker: FakeGithubBroker) {}

  private now(): string {
    return new Date(Date.UTC(2026, 10, 27, 12, 0, this.tick++)).toISOString()
  }

  async status(key: string): Promise<WriteStatus> {
    return this.keys.get(key) ?? { kind: 'none' }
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
        // The request never reached GitHub, but the caller can't know that.
        this.keys.set(req.key, { kind: 'unknown' })
        return { kind: 'unknown_outcome' }
    }
    const result = this.apply(repo, req)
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

  private apply(repo: MockRepo, req: WriteRequest): WriteOutcome {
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
      return { kind: 'sent', applied: this.applied(repo, issue) }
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
        return { kind: 'refused', reason: 'invalid' } // Projects come with T4
    }
    issue.updated_at = this.now()
    return { kind: 'sent', applied: { ...this.applied(repo, issue), ...(commentId ? { commentId } : {}) } }
  }
}
