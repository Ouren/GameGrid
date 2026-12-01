/**
 * The GitHub TaskWriter: tracker-neutral writes (./types.ts) over main's GitHub writer and its contract
 * (src/github/writeOps.ts). Everything GitHub-only lives here: the named ops, `expected` from GitHub's
 * raw values, state_reason, label and login case, and the Markdown a description is sent as. Server only.
 */
import type { FieldValue, GitHubWriterLike, WriteOp, WriteOutcome } from '../../github/writeOps'
import { normalState } from '../../github/writeOps'
import { docToMarkdown } from '../markdownOut'
import type { RawIssueFields, TaskWriter, TrackerEdit, TrackerOutcome, WriteTarget } from './types'

const fold = (s: string) => s.toLowerCase()

/** The op and its arguments for an edit. */
function opOf(edit: TrackerEdit, repoId: number, number: number): { op: WriteOp; args: Record<string, unknown> } {
  switch (edit.field) {
    case 'title':
      return { op: 'issue.setTitle', args: { repoId, number, title: edit.value } }
    case 'body':
      // GameGrid's own Markdown, with `\n` endings: outbound text never holds a carriage return.
      return { op: 'issue.setBody', args: { repoId, number, body: docToMarkdown(edit.value) } }
    case 'state':
      return { op: 'issue.setState', args: { repoId, number, state: edit.value, stateReason: edit.value === 'closed' ? (edit.reason ?? 'completed') : null } }
    case 'labels':
      return { op: edit.present ? 'issue.labels.add' : 'issue.labels.remove', args: { repoId, number, label: edit.element } }
    case 'assignees':
      return { op: edit.present ? 'issue.assignees.add' : 'issue.assignees.remove', args: { repoId, number, login: edit.element } }
  }
}

/** The op's field as GitHub holds it, raw: main compares its own raw read with this. */
function expectedOf(edit: TrackerEdit, raw: RawIssueFields): FieldValue {
  switch (edit.field) {
    case 'title':
      return { title: raw.title }
    case 'body':
      return { body: raw.body }
    case 'state':
      return normalState(raw.state, raw.stateReason)
    case 'labels':
      return { labels: [...raw.labels] }
    case 'assignees':
      return { assignees: [...raw.assignees] }
  }
}

/** GitHub's value in the edit's own terms (the neutral `current`). */
function neutral(edit: TrackerEdit, value: FieldValue): unknown {
  const c = value as Record<string, unknown>
  if (edit.field === 'labels' || edit.field === 'assignees') return ((c[edit.field] as string[]) ?? []).some((x) => fold(x) === fold(edit.element))
  if (edit.field === 'state') return { state: c.state, stateReason: c.stateReason ?? null }
  return c[edit.field]
}

function outcome(edit: TrackerEdit | null, o: WriteOutcome): TrackerOutcome {
  switch (o.kind) {
    case 'sent':
      return { kind: 'saved', before: o.before, ...(o.applied.number !== undefined ? { number: o.applied.number } : {}) }
    case 'conflict':
      return { kind: 'conflict', current: edit ? neutral(edit, o.current) : undefined }
    case 'not_sent':
      return { kind: 'not_sent', reason: o.reason, ...(o.retryAt ? { retryAt: o.retryAt } : {}) }
    case 'unknown':
      return { kind: 'unknown', ...(edit && o.current ? { current: neutral(edit, o.current) } : {}) }
  }
}

async function call(run: () => Promise<WriteOutcome>): Promise<WriteOutcome> {
  try {
    return await run()
  } catch {
    // The call may have reached main: never resent by itself; the page shows what GitHub holds.
    return { kind: 'unknown' }
  }
}

export function createGithubTaskWriter(w: GitHubWriterLike): TaskWriter {
  return {
    async save(target: WriteTarget, edit: TrackerEdit, raw: RawIssueFields) {
      const { op, args } = opOf(edit, target.repoId, Number(target.number))
      return outcome(edit, await call(() => w.write({ accountId: target.accountId, op, args: args as never, expected: expectedOf(edit, raw) })))
    },
    async create(target, fields) {
      const args = { repoId: target.repoId, title: fields.title.slice(0, 256), body: docToMarkdown(fields.body), labels: [], assignees: fields.assignees.slice(0, 10) }
      return outcome(null, await call(() => w.write({ accountId: target.accountId, op: 'issue.create', args: args as never, expected: null })))
    },
    requestGrant: (accountId, repoIds) => w.requestGrant(accountId, repoIds),
    revoke: (accountId, repoId) => w.revoke(accountId, repoId),
    issueUrl: (repo, number) => `https://github.com/${repo}/issues${number === undefined ? '' : `/${number}`}`,
  }
}
