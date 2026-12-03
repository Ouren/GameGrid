/**
 * What the GitHub task screens say (src/components/tasks/github/githubTasksView.ts): both shapes of
 * a replaced description in the change log (contract §4.5), the link preview's lines and the connection states. Pure functions, no browser.
 */
import { describe, expect, it } from 'vitest'

import { changeLine, commitLine, connectionStateText, editsText, fieldsErrorText, halfRowsText, importOffer, oldDescriptionOf, repoSyncText, sortRepos, splitLoginRows, syncStateText, type TaskConnection } from '@/components/tasks/github/githubTasksView'

const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'old' }] }] }

describe('the replaced description in the change log', () => {
  it('reads both shapes: the document itself, and { truncated: true, doc }', () => {
    expect(oldDescriptionOf(doc)).toEqual({ doc, truncated: false })
    expect(oldDescriptionOf({ truncated: true, doc })).toEqual({ doc, truncated: true })
  })

  it('shows nothing for anything else', () => {
    for (const v of [null, undefined, 'text', 3, [], {}, { type: 'paragraph' }, { truncated: true }, { truncated: true, doc: 'x' }, { truncated: false, doc }]) expect(oldDescriptionOf(v)).toBeNull()
  })
})

describe('the link preview', () => {
  const names = new Map([
    [1, 'Ada'],
    [2, 'Bo'],
  ])
  it('says what each replaced field becomes', () => {
    expect(changeLine({ field: 'title', from: 'Mine', to: 'Theirs' }, names)).toBe('Title: “Mine” becomes “Theirs”')
    expect(changeLine({ field: 'description', from: doc, to: doc }, names)).toBe('Description: replaced by the issue’s text')
    expect(changeLine({ field: 'description', from: null, to: doc }, names)).toBe('Description: set to the issue’s text')
    expect(changeLine({ field: 'description', from: doc, to: null }, names)).toBe('Description: cleared (the issue has no text)')
    expect(changeLine({ field: 'status', from: 'blocked', to: 'done' }, names)).toBe('Status: Blocked becomes Done')
    expect(changeLine({ field: 'assignees', from: [1], to: [1, 2, 9] }, names)).toBe('Assignees: Ada become Ada, Bo, profile 9')
    expect(changeLine({ field: 'assignees', from: [], to: [2] }, names)).toBe('Assignees: nobody become Bo')
  })
})

describe('whether edits are allowed now', () => {
  it('never says more than main grants', () => {
    const c = (over: Partial<TaskConnection>): TaskConnection => ({ id: 1, project: 1, accountId: 'a', repos: [{ fullName: 'o/a', repoId: 1 }, { fullName: 'o/b', repoId: 2 }], pollSec: 300, loginMap: [], state: 'idle', lastPolledAt: null, lastError: null, mode: 'two-way', edits: 'on', ...over })
    const no = (repoId: number) => ({ fullName: `o/${repoId}`, repoId, noGrant: true as const })
    expect(editsText(c({}))).toBe('Edits to GitHub are allowed for this connection.')
    expect(editsText(c({ mode: 'read', edits: 'off' }))).toBe('GameGrid only reads from GitHub.')
    expect(editsText(c({ repos: [{ fullName: 'o/a', repoId: 1 }, no(2)] }))).toContain('allowed for some')
    expect(editsText(c({ repos: [no(1), no(2)] }))).toContain('not allowed for any repository now')
    expect(editsText(c({ edits: 'unknown' }))).toContain('couldn’t check')
    expect(editsText(c({ edits: 'stopped' }))).toBe('All writing to GitHub is stopped.')
  })
})

describe('why the Issue Fields can’t be read', () => {
  it('says the kind and the status, and what to do; nothing when they were read', () => {
    const at = '2026-12-02T16:44:26.000Z'
    expect(fieldsErrorText(null)).toBeNull()
    expect(fieldsErrorText({ kind: 'forbidden', status: 403, at })).toBe('GameGrid can’t read your Issue Fields: GitHub refused the read (403). Sign in again, or check the App’s Issue fields permission.')
    expect(fieldsErrorText({ kind: 'forbidden', status: 403, needs: 'issue_fields=read', at })).toBe('GameGrid can’t read your Issue Fields: GitHub refused the read (403). It needs issue_fields=read. Sign in again, or check the App’s Issue fields permission.')
    expect(fieldsErrorText({ kind: 'network', at })).toContain('couldn’t be reached. Try again.')
    expect(fieldsErrorText({ kind: 'corrupt', status: 422, at })).toContain('something unexpected came back (corrupt, 422)')
  })
})

describe('states in words', () => {
  const conn = (over: Partial<TaskConnection>): TaskConnection => ({ id: 1, project: 1, accountId: 'a', repos: [], pollSec: 300, loginMap: [], state: 'idle', lastPolledAt: null, lastError: null, ...over })
  it('a rate limit is a wait, not a failure', () => {
    const s = connectionStateText(conn({ lastError: 'rate_limited until 2026-11-26T10:00:00.000Z' }))
    expect(s.attention).toBe(false)
    expect(s.text).toContain('GitHub asked GameGrid to wait')
  })
  it('a changed account and a sign-in need attention', () => {
    expect(connectionStateText(conn({ state: 'paused', lastError: 'account-changed' }))).toMatchObject({ attention: true })
    expect(connectionStateText(conn({ state: 'needs-signin' }))).toMatchObject({ attention: true })
    expect(connectionStateText(conn({})).text).toContain('every 5 minutes')
  })
  it('a missing or errored link says the task is kept', () => {
    const link = { syncState: 'remote-missing', linkedAt: null, lastSyncedAt: null, lastError: null, connection: 1 }
    expect(syncStateText(link, null)).toMatchObject({ attention: true })
    expect(syncStateText(link, null).text).toContain('The task is kept')
    expect(syncStateText({ ...link, syncState: 'error', lastError: 'refused' }, null).text).toContain('(refused)')
  })
})

describe('the repo picker', () => {
  it('lists the chosen repos first, then by name', () => {
    const r = (fullName: string, repoId: number) => ({ fullName, repoId })
    expect(sortRepos([r('z/a', 1), r('a/b', 2), r('m/c', 3)], [r('m/c', 3)]).map((x) => x.fullName)).toEqual(['m/c', 'a/b', 'z/a'])
  })
})

describe('commits that mention the issue', () => {
  const c = { oid: '0123456789abcdef', subject: 'Fix the foot', authorName: 'Ada', authoredAt: '2026-11-20T10:00:00Z', closes: false }
  it('short id, subject, author and date', () => {
    const line = commitLine(c)
    expect(line.startsWith('0123456 Fix the foot (Ada, ')).toBe(true)
    expect(line).toContain(new Date(c.authoredAt).toLocaleDateString())
  })
  it('leaves out what is not known, and says when it closes the issue', () => {
    expect(commitLine({ ...c, authorName: '', authoredAt: 'not a date' })).toBe('0123456 Fix the foot')
    expect(commitLine({ ...c, authorName: '', authoredAt: '', closes: true })).toBe('0123456 Fix the foot, will close it')
  })
})

describe('login matches with a half-filled row (UX review, item 5)', () => {
  it('saves the full rows and names the half ones, empty rows ignored', () => {
    const { loginMap, half } = splitLoginRows([
      { login: ' ada ', profile: '1' },
      { login: 'bo', profile: '' },
      { login: '', profile: '2' },
      { login: '  ', profile: '' },
    ])
    expect(loginMap).toEqual([{ login: 'ada', profile: 1 }])
    expect(half.map((h) => h.login)).toEqual(['bo', ''])
    expect(halfRowsText(loginMap.length, half)).toBe('Saved 1 match. 2 rows need both a GitHub user and a profile and were not saved: bo, (no user).')
  })
  it('nothing half filled: nothing to say', () => {
    expect(splitLoginRows([{ login: 'a', profile: '1' }]).half).toEqual([])
  })
})

describe('each repo’s last read, and the import offer', () => {
  const repo = (sync: Parameters<typeof repoSyncText>[0]['sync']) => ({ fullName: 'studio/game', repoId: 1, sync })
  it('says a repo not read yet, its last read, and its last error in words', () => {
    expect(repoSyncText(repo({ unread: true, lastSyncedAt: null, error: null }))).toMatchObject({ text: 'Not read yet', unread: true, attention: false })
    expect(repoSyncText(repo({ unread: false, lastSyncedAt: '2026-12-01T10:00:00Z', error: null })).text).toMatch(/^Last synced /)
    const failed = repoSyncText(repo({ unread: false, lastSyncedAt: null, error: { kind: 'not_found', at: '2026-12-01T10:00:00Z' } }))
    expect(failed).toMatchObject({ attention: true, unread: false })
    expect(failed.text).toContain('GitHub can’t find this repository')
    expect(failed.text).not.toContain('not_found')
    expect(repoSyncText(repo({ unread: false, lastSyncedAt: null, error: { kind: 'odd', at: null } })).text).toContain('Something unexpected came back (odd)')
  })
  it('offers the import only when issues wait, for the one repo just added when it has some', () => {
    expect(importOffer(undefined)).toBeNull()
    expect(importOffer({ count: 0, capped: false, byRepo: {} })).toBeNull()
    const i = { count: 5, capped: false, byRepo: { 'studio/a': 4, 'studio/b': 1 } }
    expect(importOffer(i)).toEqual({ repo: '', count: 5, text: 'Import 5 issues as tasks' })
    expect(importOffer(i, ['studio/b'])).toEqual({ repo: 'studio/b', count: 1, text: 'Import 1 issue as tasks' })
    // Two repos added, or one with nothing new: every repo's issues.
    expect(importOffer(i, ['studio/a', 'studio/b'])!.repo).toBe('')
    expect(importOffer(i, ['studio/c'])!.count).toBe(5)
  })
})
