/** What the GitHub sign-in screens show for each state (the Settings section and the Sources line). */
import { describe, expect, it } from 'vitest'

import { clientIdMessage, connectState, pollStep, signInError, sourcesLine, type GithubStatus } from '@/components/app/githubView'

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
