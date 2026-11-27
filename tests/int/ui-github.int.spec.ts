/** What the GitHub sign-in screens show for each state (the Settings section and the Sources line). */
import { describe, expect, it } from 'vitest'

import { checkMessage, clientIdMessage, connectState, pollStep, signInError, sourcesLine, type CheckReport, type GithubStatus } from '@/components/app/githubView'

const status = (over: Partial<GithubStatus> = {}): GithubStatus => ({ available: true, configured: true, signedIn: false, poller: 'idle', ...over })

describe('the state the sign-in section shows', () => {
  it.each([
    ['desktop-only', status({ available: false, configured: false })],
    ['not-configured', status({ configured: false })],
    ['store-problem', status({ storeProblem: true })],
    ['signed-in', status({ signedIn: true, login: 'test-user' })],
    ['needs-signin', status({ needsSignIn: true, login: 'test-user' })],
    ['signed-out', status()],
  ] as const)('%s', (expected, s) => {
    expect(connectState(s)).toBe(expected)
  })
})

describe('the line on Sources', () => {
  it('names the signed-in account', () => {
    expect(sourcesLine(status({ signedIn: true, login: 'test-user' }))).toEqual({ text: 'GitHub: signed in as test-user.', action: 'GitHub settings', attention: false })
    expect(sourcesLine(status({ signedIn: true })).text).toBe('GitHub: signed in.')
  })

  it('asks for attention when GitHub wants a new sign-in or the saved one is unreadable', () => {
    expect(sourcesLine(status({ needsSignIn: true, login: 'test-user' }))).toMatchObject({ action: 'Sign in again', attention: true })
    expect(sourcesLine(status({ storeProblem: true }))).toMatchObject({ attention: true })
  })

  it('says plainly when sign-in is not configured, signed out, or not possible here', () => {
    expect(sourcesLine(status({ configured: false })).text).toBe('GitHub sign-in isn’t configured.')
    expect(sourcesLine(status()).action).toBe('Sign in to GitHub')
    expect(sourcesLine(status({ available: false, configured: false }))).toMatchObject({ action: null })
  })
})

describe('the result of Check now', () => {
  const report = (over: Partial<CheckReport> = {}): CheckReport => ({ at: '2026-11-27T12:22:43.000Z', linked: 3, checked: 3, newCommits: 0, waiting: 0, failed: [], ...over })
  const say = (c: CheckReport | undefined) => checkMessage(c, () => '12:22:43')

  it('says there is nothing to check when no folder is linked', () => {
    expect(say(report({ linked: 0, checked: 0 }))).toBe('Checked at 12:22:43: no folders are linked to a GitHub repository yet. Link one on the Sources page.')
  })

  it('counts repositories and new commits, in singular and plural', () => {
    expect(say(report({ newCommits: 2 }))).toBe('Checked at 12:22:43: 3 repositories, 2 new commits.')
    expect(say(report({ linked: 1, checked: 1, newCommits: 1 }))).toBe('Checked at 12:22:43: 1 repository, 1 new commit.')
    expect(say(report())).toBe('Checked at 12:22:43: 3 repositories, no new commits.')
  })

  it('puts a failure in plain words, next to what did work', () => {
    const text = say(report({ checked: 2, newCommits: 1, failed: [{ repo: 'owner/gone', kind: 'not_found' }] }))
    expect(text).toContain('2 repositories, 1 new commit.')
    expect(text).toContain('Couldn’t check owner/gone: GitHub can’t find it, or your GitHub App isn’t installed on it.')
    expect(text).not.toContain('not_found')
  })

  it('does not claim a count when nothing could be checked', () => {
    const text = say(report({ linked: 1, checked: 0, failed: [{ repo: 'owner/a', kind: 'network' }] }))
    expect(text).toBe('Checked at 12:22:43: Couldn’t check owner/a: GitHub couldn’t be reached.')
  })

  it('does not blame the connection for a problem on this computer', () => {
    const text = say(report({ linked: 1, checked: 0, failed: [{ repo: 'owner/a', kind: 'internal' }] }))
    expect(text).toContain('a problem on this computer')
    expect(text).not.toContain('reached')
  })

  it('names three failures at most', () => {
    const failed = ['a', 'b', 'c', 'd', 'e'].map((n) => ({ repo: `owner/${n}`, kind: 'forbidden' as const }))
    const text = say(report({ linked: 5, checked: 0, failed }))
    expect(text).toContain('owner/c')
    expect(text).not.toContain('owner/d')
    expect(text).toContain('2 more repositories couldn’t be checked.')
  })

  it('explains waiting, pausing, a needed sign-in and a check that did not run', () => {
    expect(say(report({ checked: 2, waiting: 1 }))).toContain('1 repository is waiting for GitHub’s usage limit and will be checked later.')
    expect(say(report({ checked: 0, failed: [{ repo: 'o/a', kind: 'network' }], stopped: 'paused' }))).toContain('Automatic checking is paused')
    expect(say(report({ stopped: 'needs-signin' }))).toBe('Checked at 12:22:43: GitHub wants you to sign in again.')
    expect(say(report({ stopped: 'not-configured' }))).toContain('isn’t configured')
    expect(say(undefined)).toBe('The check didn’t finish. Try again.')
  })
})

describe('messages', () => {
  it('a client id change: saved, cancelled, busy, invalid and refused each say what happened', () => {
    expect(clientIdMessage({ ok: true })).toContain('GG_GITHUB_CLIENT_ID')
    expect(clientIdMessage({ ok: false, reason: 'busy' })).toBe('A change is already in progress.')
    expect(clientIdMessage({ ok: false, reason: 'cancelled' })).toBe('The Client ID wasn’t changed.')
    expect(clientIdMessage({ ok: false, reason: 'invalid' })).toContain('doesn’t look like a Client ID')
    for (const reason of ['failed', 'not-allowed', undefined]) expect(clientIdMessage({ ok: false, reason })).toContain('couldn’t be changed')
  })

  it('keeps waiting while pending, and through a lost connection', () => {
    expect(pollStep({ status: 'pending', intervalSec: 10 })).toEqual({ again: true, intervalSec: 10, message: null })
    expect(pollStep({ status: 'error', error: 'network' })).toMatchObject({ again: true, message: expect.stringContaining('Still trying') })
  })

  it('stops with the reason otherwise', () => {
    expect(pollStep({ status: 'authorized' })).toMatchObject({ again: false, message: 'Signed in to GitHub.' })
    expect(pollStep({ status: 'denied' })).toMatchObject({ again: false, message: 'Sign-in was denied.' })
    expect(pollStep({ status: 'expired' })).toMatchObject({ again: false, message: 'The code expired. Start again.' })
    expect(pollStep({ status: 'error', error: 'store_unavailable' }).message).toContain('secure storage')
    expect(pollStep({ status: 'error', error: 'not_configured' }).message).toContain('device flow')
    expect(pollStep({ status: 'none' })).toMatchObject({ again: false })
  })

  it('a sign-in that cannot start says why', () => {
    expect(signInError('unavailable')).toContain('desktop app')
    expect(signInError('not_configured')).toContain('Client ID')
    expect(signInError('store_unavailable')).toContain('secure storage')
    expect(signInError('network')).toContain('Could not reach GitHub')
    for (const other of ['refused', 'corrupt', undefined]) expect(signInError(other)).not.toContain('Could not reach')
  })
})
