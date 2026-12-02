/**
 * The switch for sending GitHub Issue Field values (src/desktop/fieldWrites.ts): GG_ISSUE_FIELD_WRITES in
 * Electron main's own environment, off by default. Main's writer refuses values while it is off, whatever
 * the server asks; the server's writer sends them only when main said so. No network.
 */
import { afterEach, describe, expect, it } from 'vitest'

import { ISSUE_FIELD_WRITES_DEFAULT, issueFieldWritesOn } from '@/desktop/fieldWrites'
import type { GitHubWriterLike, IssueSnapshot, WriteRequest } from '@/github/writeOps'
import { createGithubTaskWriter } from '@/tasks/providers/githubWriter'

import { createWriteGithub, createWriteHarness, ID, REPO_ID, type HarnessOptions, type WriteHarness } from '../helpers/githubWriteMock'

const made: { cleanup(): void }[] = []
afterEach(() => made.splice(0).forEach((m) => m.cleanup()))

async function ready(opts: HarnessOptions = {}): Promise<WriteHarness> {
  const h = createWriteHarness(createWriteGithub(), { ...opts, writer: { sleep: async () => undefined, ...opts.writer } })
  made.push(h)
  await h.setup()
  return h
}

const PRIORITY = 12

function update(h: WriteHarness, extra: Record<string, unknown>, fields?: { fieldId: number; value: string | null }[]): WriteRequest {
  const i = h.gh.issue(1)
  const args = { repoId: REPO_ID, number: 1, labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [], ...extra, ...(fields ? { fields } : {}) }
  const expected: IssueSnapshot = {}
  if (fields) expected.fields = Object.fromEntries(fields.map((f) => [String(f.fieldId), i.fields?.[String(f.fieldId)] ?? null]))
  if (extra.title !== undefined) expected.title = i.title
  return { accountId: ID, op: 'issue.update', args, expected: { snapshot: expected } } as WriteRequest
}

describe('GG_ISSUE_FIELD_WRITES', () => {
  it('is off by default; 1 turns it on, 0 off, anything else is the default', () => {
    expect(ISSUE_FIELD_WRITES_DEFAULT).toBe(false)
    expect(issueFieldWritesOn({})).toBe(false)
    expect(issueFieldWritesOn({ GG_ISSUE_FIELD_WRITES: '1' })).toBe(true)
    expect(issueFieldWritesOn({ GG_ISSUE_FIELD_WRITES: '0' })).toBe(false)
    expect(issueFieldWritesOn({ GG_ISSUE_FIELD_WRITES: 'yes' })).toBe(false)
  })
})

describe("main's writer, with the switch off", () => {
  it('refuses any write carrying Issue Field values, before any read or window; other writes still go', async () => {
    const h = await ready({ writer: { fieldWrites: false } })
    expect(await h.writer.write(update(h, {}, [{ fieldId: PRIORITY, value: 'High' }]))).toEqual({ kind: 'not_sent', reason: 'invalid' })
    expect(h.gh.writes()).toEqual([])
    expect(await h.writer.write(update(h, { title: 'New title' }))).toMatchObject({ kind: 'sent' })
    expect(h.gh.issue(1).title).toBe('New title')
  })

  it('sends them when main allows it', async () => {
    const h = await ready({ writer: { fieldWrites: true } })
    expect(await h.writer.write(update(h, {}, [{ fieldId: PRIORITY, value: 'High' }]))).toMatchObject({ kind: 'sent' })
  })
})

describe("the server's writer follows main's decision", () => {
  const main = { write: async () => ({ kind: 'not_sent', reason: 'busy' }), requestGrant: async () => ({ granted: false }), revoke: async () => undefined, state: async () => ({ stopped: false, repoIds: [] }) } as unknown as GitHubWriterLike
  it('sends custom field values only when told to', () => {
    expect(createGithubTaskWriter(main).customFields).toBe(false)
    expect(createGithubTaskWriter(main, { customFields: true }).customFields).toBe(true)
  })
})
