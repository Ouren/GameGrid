/**
 * The Electron main-process GitHub broker (T2 auth). A mock GitHub, no network, no real tokens.
 * Token values here carry no GitHub prefix on purpose, so log redaction can't hide a leak.
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createAccountStore, LEGACY_FILE, STORE_FILE } from '@/desktop/githubAccountStore'
import { CONFIG_FILE } from '@/desktop/githubClientId'
import { decideMockBase } from '@/desktop/githubMockBase'
import { createIpcBroker, handleBrokerMessage, isBrokerMessage, type ParentPort } from '@/desktop/ipcBroker'
import { DEFAULT_ACCOUNT_ID, type BrokerRequest } from '@/github/broker'
import { readLogTail, redactContext } from '@/runtime/logs'
import { createGithubProvider } from '@/tasks/providers/github'

import { ACCESS_TOKEN_ROUTE, createMockGithub, DEVICE_CODE_ROUTE, deviceScript, deviceStart, FAKE_CLIENT_ID, FAKE_TOKEN, json, unauthorized } from '../helpers/fixturesGit'
import { createTestBroker, signedInAccount, testCipher, type TestBrokerOptions } from '../helpers/githubBroker'

/** Assembled so the secret scan doesn't read it as a repository URL. */
const MOVED = `${['https://api', 'github', 'com'].join('.')}/repositories/5`
const ID = DEFAULT_ACCOUNT_ID
const USER = 'GET /user'
const get = (p = '/user', extra: Partial<BrokerRequest> = {}): BrokerRequest => ({ accountId: ID, method: 'GET', path: p, ...extra })

const OLD_ACCESS = 'old-access-value-000000'
const OLD_REFRESH = 'old-refresh-value-000000'
const NEW_ACCESS = 'new-access-value-111111'
const NEW_REFRESH = 'new-refresh-value-111111'
const SECRETS = [OLD_ACCESS, OLD_REFRESH, NEW_ACCESS, NEW_REFRESH, FAKE_TOKEN]
const NOW = Date.parse('2026-06-01T00:00:00Z')
const at = (ms: number) => new Date(NOW + ms).toISOString()

const rotating = (expiresInMs = 60 * 60_000) => signedInAccount({ accessToken: OLD_ACCESS, refreshToken: OLD_REFRESH, expiresAt: at(expiresInMs) })
const grant = () => json({ access_token: NEW_ACCESS, refresh_token: NEW_REFRESH, expires_in: 28800, refresh_token_expires_in: 15897600 })
const bearer = (token: string) => `Bearer ${token}`
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

const made: { cleanup(): void }[] = []
afterEach(() => made.splice(0).forEach((m) => m.cleanup()))

function setup(opts: TestBrokerOptions = {}) {
  const gh = createMockGithub()
  gh.on(USER, () => json({ login: 'test-user', id: 1 }))
  const t = createTestBroker(gh.fetch, opts)
  made.push(t)
  return { gh, ...t }
}
const refreshCalls = (gh: ReturnType<typeof createMockGithub>) => gh.requests.filter((r) => r.body?.includes('grant_type=refresh_token'))

describe('device-flow sign-in', () => {
  it('signs in with no secret and no scope, keeps the device code in main and stores tokens encrypted', async () => {
    const t = setup({ account: null })
    t.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    t.gh.on(ACCESS_TOKEN_ROUTE, deviceScript(['pending', 'slow_down', 'success']))
    const start = await t.broker.startSignIn(ID)
    expect(Object.keys(start).sort()).toEqual(['expiresAt', 'intervalSec', 'userCode', 'verificationUri'])
    t.advance(5000)
    expect(await t.broker.pollSignIn(ID)).toEqual({ status: 'pending', intervalSec: 5 })
    t.advance(5000)
    const slow = await t.broker.pollSignIn(ID)
    expect(slow.status).toBe('pending')
    t.advance((slow as { intervalSec: number }).intervalSec * 1000)
    expect(await t.broker.pollSignIn(ID)).toEqual({ status: 'authorized' })
    for (const r of t.gh.requests) {
      expect(r.body ?? '').not.toContain('client_secret')
      expect(r.body ?? '').not.toContain('scope')
    }
    const accounts = await t.broker.accounts()
    expect(accounts).toMatchObject([{ accountId: ID, state: 'signed-in', login: 'test-user', userId: 1 }])
    expect(JSON.stringify(accounts)).not.toContain(FAKE_TOKEN)
    expect(fs.readFileSync(path.join(t.dir, STORE_FILE), 'utf8')).not.toContain(FAKE_TOKEN)
  })

  it('enforces the interval and shares one poll in flight', async () => {
    const t = setup({ account: null })
    t.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    t.gh.on(ACCESS_TOKEN_ROUTE, deviceScript(['pending']))
    await t.broker.startSignIn(ID)
    expect((await t.broker.pollSignIn(ID)).status).toBe('pending')
    expect(t.gh.count(ACCESS_TOKEN_ROUTE)).toBe(0) // too early: nothing sent
    t.advance(5000)
    await Promise.all([t.broker.pollSignIn(ID), t.broker.pollSignIn(ID)])
    expect(t.gh.count(ACCESS_TOKEN_ROUTE)).toBe(1)
  })

  it.each(['expired', 'denied'] as const)('ends on %s with nothing stored', async (step) => {
    const t = setup({ account: null })
    t.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    t.gh.on(ACCESS_TOKEN_ROUTE, deviceScript([step]))
    await t.broker.startSignIn(ID)
    t.advance(5000)
    expect(await t.broker.pollSignIn(ID)).toEqual({ status: step })
    expect(await t.broker.pollSignIn(ID)).toEqual({ status: 'none' })
    expect(await t.tokens()).toBeNull()
  })

  it('a sign-out while a poll is in flight wins', async () => {
    const t = setup({ account: null })
    const gate = deferred()
    t.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    t.gh.on(ACCESS_TOKEN_ROUTE, async () => {
      await gate.promise
      return grant()
    })
    await t.broker.startSignIn(ID)
    t.advance(5000)
    const poll = t.broker.pollSignIn(ID)
    await t.broker.signOut(ID)
    gate.resolve()
    expect(await poll).toEqual({ status: 'none' })
    expect(await t.tokens()).toBeNull()
  })

  it('refuses a verification address off github.com', async () => {
    const t = setup({ account: null })
    t.gh.on(DEVICE_CODE_ROUTE, () => json({ device_code: 'd', user_code: 'TEST-0000', verification_uri: 'https://evil.example.invalid/x', expires_in: 900 }))
    await expect(t.broker.startSignIn(ID)).rejects.toMatchObject({ kind: 'corrupt' })
  })

  it('without a client id: not configured, and nothing is sent', async () => {
    const t = setup({ account: null, clientId: undefined })
    expect(await t.broker.isConfigured()).toBe(false)
    await expect(t.broker.startSignIn(ID)).rejects.toMatchObject({ kind: 'not_configured' })
    expect(t.gh.requests).toEqual([])
  })

  it('without OS encryption: refuses before the user is asked to type a code', async () => {
    const t = setup({ account: null, cipher: { ...testCipher, isEncryptionAvailable: () => false } })
    await expect(t.broker.startSignIn(ID)).rejects.toMatchObject({ kind: 'store_unavailable' })
    expect(t.gh.requests).toEqual([])
  })
})

describe('races and failures found in review', () => {
  const OTHER = 'another-client-id'

  it('a client id change drops a sign-in that is still starting', async () => {
    const t = setup({ account: null })
    const gate = deferred()
    const asked = deferred()
    t.gh.on(DEVICE_CODE_ROUTE, async () => {
      asked.resolve()
      await gate.promise
      return deviceStart(5, 900)
    })
    const start = t.broker.startSignIn(ID).catch((e: unknown) => e)
    await asked.promise
    await t.broker.changeClientId(OTHER, async () => true)
    gate.resolve()
    expect(await start).toMatchObject({ kind: 'refused' })
    expect(await t.broker.pollSignIn(ID)).toEqual({ status: 'none' })
  })

  it('an id change drops a migrated sign-in, even when no id was configured before', async () => {
    const t = setup({ account: { kind: 'github-app', state: 'signed-in', login: 'test-user', tokens: { accessToken: FAKE_TOKEN } }, clientId: undefined })
    expect(await t.broker.changeClientId(OTHER, async () => true)).toBe('saved')
    expect(await t.tokens()).toBeNull()
    expect(fs.existsSync(path.join(t.dir, STORE_FILE))).toBe(false)
  })

  it('a repeat sign-in that cannot be saved keeps the previous one', async () => {
    let broken = true
    const io = {
      ...fs,
      renameSync: (a: fs.PathLike, b: fs.PathLike) => {
        if (broken) throw Object.assign(new Error('no'), { code: 'EIO' })
        fs.renameSync(a, b)
      },
    }
    const t = setup({ account: rotating(), io })
    t.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    t.gh.on(ACCESS_TOKEN_ROUTE, deviceScript(['success']))
    await t.broker.startSignIn(ID)
    t.advance(5000)
    expect(await t.broker.pollSignIn(ID)).toEqual({ status: 'error', error: 'store_unavailable' })
    broken = false
    await t.broker.accounts()
    expect(await t.tokens()).toMatchObject({ refreshToken: OLD_REFRESH })
    expect(testCipher.decryptString(fs.readFileSync(path.join(t.dir, STORE_FILE)))).toContain(OLD_REFRESH)
  })

  it('keeps the interval after a poll that failed on the network', async () => {
    let calls = 0
    const t = createTestBroker(
      (async (url: string) => {
        if (String(url).endsWith('/login/device/code')) return deviceStart(5, 900)
        calls++
        throw new TypeError('offline')
      }) as unknown as typeof fetch,
      { account: null },
    )
    made.push(t)
    await t.broker.startSignIn(ID)
    t.advance(5000)
    for (let i = 0; i < 4; i++) await t.broker.pollSignIn(ID)
    expect(calls).toBe(1)
  })

  it('sign-out deletes the files even when the OS cannot encrypt', async () => {
    const t = setup({ cipher: { ...testCipher, isEncryptionAvailable: () => false } })
    await t.broker.signOut(ID)
    expect(fs.existsSync(path.join(t.dir, STORE_FILE))).toBe(false)
  })
})

describe('sign-out sticks (security review)', () => {
  const OTHER = 'another-client-id'
  const storeFile = (dir: string) => path.join(dir, STORE_FILE)

  it('a client id change over a store that cannot be read erases it', async () => {
    const locked = {
      ...testCipher,
      decryptString: (): string => {
        throw new Error('keyring locked')
      },
    }
    const t = setup({ cipher: locked })
    expect(await t.broker.changeClientId(OTHER, async () => true)).toBe('saved')
    expect(fs.existsSync(storeFile(t.dir))).toBe(false)
    expect(t.clientId.get()).toBe(OTHER)
  })

  it('a client id change is not saved when the old tokens cannot be removed', async () => {
    const io = {
      ...fs,
      rmSync: () => {
        throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      },
    }
    const t = setup({ io })
    await expect(t.broker.changeClientId(OTHER, async () => true)).rejects.toMatchObject({ kind: 'store_unavailable' })
    expect(t.clientId.get()).toBe(FAKE_CLIENT_ID)
  })

  it('retrying a change whose erase failed keeps failing until the file is really gone', async () => {
    let locked = true
    const io = {
      ...fs,
      rmSync: (f: fs.PathLike, o?: fs.RmOptions) => {
        if (locked && String(f).endsWith(STORE_FILE)) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
        fs.rmSync(f, o)
      },
    }
    const t = setup({ io })
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(t.broker.changeClientId(OTHER, async () => true)).rejects.toMatchObject({ kind: 'store_unavailable' })
      expect(t.clientId.get()).toBe(FAKE_CLIENT_ID)
    }
    locked = false
    expect(await t.broker.changeClientId(OTHER, async () => true)).toBe('saved')
    expect(fs.readdirSync(t.dir)).toEqual([CONFIG_FILE])
  })

  it.each([
    ['no account is kept', null],
    ['an account of the new App is kept', { ...signedInAccount(), clientId: 'another-client-id' }],
  ])('a client id change removes set-aside token files when %s', async (_name, account) => {
    const t = setup({ account, clientId: undefined })
    const copies = [`${STORE_FILE}.unreadable`, `${LEGACY_FILE}.unreadable`].map((f) => path.join(t.dir, f))
    for (const f of copies) fs.writeFileSync(f, testCipher.encryptString('{"accessToken":"set-aside-value"}'))
    expect(await t.broker.changeClientId(OTHER, async () => true)).toBe('saved')
    expect(copies.filter((f) => fs.existsSync(f))).toEqual([])
    expect(await t.tokens()).toEqual(account ? account.tokens : null)
  })

  it('no sign-in can start on the old App while the id is changing', async () => {
    const t = setup()
    t.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    const recover = t.store.recover
    let during: unknown
    t.store.recover = async () => {
      t.store.recover = recover
      // The change is signing the old account out: the new id is not saved yet.
      during = await t.broker.startSignIn(ID).catch((e: unknown) => e)
      return recover()
    }
    expect(await t.broker.changeClientId(OTHER, async () => true)).toBe('saved')
    expect(during).toMatchObject({ kind: 'refused' })
    expect(t.gh.count(DEVICE_CODE_ROUTE)).toBe(0)
  })

  it('at startup, tokens from another App are dropped and nothing is sent with them', async () => {
    const t = setup({ account: rotating(), clientId: OTHER })
    await expect(t.broker.request(get())).rejects.toMatchObject({ kind: 'unauthorized' })
    expect(t.gh.requests).toEqual([])
    expect(await t.broker.accounts()).toMatchObject([{ state: 'needs-signin', login: 'test-user' }])
    expect(testCipher.decryptString(fs.readFileSync(storeFile(t.dir)))).not.toContain(OLD_REFRESH)
  })

  it('a sign-out during a failing save is not undone', async () => {
    let broken = true
    const retrying = deferred()
    const io = {
      ...fs,
      renameSync: (a: fs.PathLike, b: fs.PathLike) => {
        if (!broken) return fs.renameSync(a, b)
        retrying.resolve() // the store now waits on a timer before it tries again
        throw Object.assign(new Error('locked'), { code: 'EPERM' })
      },
    }
    const t = setup({ account: rotating(), io })
    t.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    t.gh.on(ACCESS_TOKEN_ROUTE, deviceScript(['success']))
    await t.broker.startSignIn(ID)
    t.advance(5000)
    const poll = t.broker.pollSignIn(ID)
    await retrying.promise
    await t.broker.signOut(ID)
    expect(await poll).toEqual({ status: 'none' })
    broken = false
    expect(await t.broker.accounts()).toEqual([])
    expect(await t.tokens()).toBeNull()
    expect(fs.existsSync(storeFile(t.dir))).toBe(false)
  })

  it('a sign-out while the store is being opened for a new sign-in wins', async () => {
    const t = setup({ account: null })
    t.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    t.gh.on(ACCESS_TOKEN_ROUTE, grant)
    const recover = t.store.recover
    await t.broker.startSignIn(ID)
    let signedOut: Promise<void> | undefined
    t.store.recover = async () => {
      t.store.recover = recover
      const accounts = await recover()
      signedOut = t.broker.signOut(ID)
      await signedOut
      return accounts
    }
    t.advance(5000)
    expect(await t.broker.pollSignIn(ID)).toEqual({ status: 'none' })
    await t.broker.accounts()
    expect(await t.tokens()).toBeNull()
  })
})

describe('broker follow-ups', () => {
  const OTHER = 'another-client-id'

  it('a locked temp file during sign-out neither brings the tokens back nor stays for good', async () => {
    let renameFails = true
    let tempLocked = true
    const retrying = deferred()
    const io = {
      ...fs,
      renameSync: (a: fs.PathLike, b: fs.PathLike) => {
        if (renameFails) {
          renameFails = false // the next try, after the sign-out, would succeed
          retrying.resolve()
          throw Object.assign(new Error('scanner'), { code: 'EPERM' })
        }
        fs.renameSync(a, b)
      },
      rmSync: (f: fs.PathLike, o?: fs.RmOptions) => {
        if (tempLocked && String(f).endsWith('.tmp')) throw Object.assign(new Error('scanner'), { code: 'EBUSY' })
        fs.rmSync(f, o)
      },
    }
    const t = setup({ account: rotating(), io })
    t.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    t.gh.on(ACCESS_TOKEN_ROUTE, deviceScript(['success']))
    await t.broker.startSignIn(ID)
    t.advance(5000)
    const poll = t.broker.pollSignIn(ID)
    await retrying.promise
    await expect(t.broker.signOut(ID)).rejects.toMatchObject({ kind: 'store_unavailable' })
    expect(await poll).toEqual({ status: 'none' })
    expect(await t.tokens()).toBeNull()
    // Everything that could be deleted is gone, the token file included.
    expect(fs.existsSync(path.join(t.dir, STORE_FILE))).toBe(false)
    tempLocked = false
    expect(await t.broker.flush()).toBe(true)
    expect(fs.readdirSync(t.dir)).toEqual([CONFIG_FILE])
  })

  it('a deletion still owed never removes a newer sign-in', async () => {
    let locked = true
    const io = {
      ...fs,
      rmSync: (f: fs.PathLike, o?: fs.RmOptions) => {
        if (locked && String(f).endsWith(STORE_FILE)) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
        fs.rmSync(f, o)
      },
    }
    const t = setup({ io })
    await expect(t.broker.signOut(ID)).rejects.toMatchObject({ kind: 'store_unavailable' })
    t.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    t.gh.on(ACCESS_TOKEN_ROUTE, deviceScript(['success']))
    await t.broker.startSignIn(ID)
    t.advance(5000)
    expect(await t.broker.pollSignIn(ID)).toEqual({ status: 'authorized' })
    locked = false
    await t.broker.flush()
    await t.broker.accounts()
    expect(fs.existsSync(path.join(t.dir, STORE_FILE))).toBe(true)
    expect(await t.tokens()).toMatchObject({ accessToken: FAKE_TOKEN })
  })

  it.each([STORE_FILE, LEGACY_FILE])('a sign-out before anything was loaded sticks while %s is held, and after a restart', async (held) => {
    let locked = true
    const io = {
      ...fs,
      rmSync: (f: fs.PathLike, o?: fs.RmOptions) => {
        if (locked && String(f).endsWith(held)) throw Object.assign(new Error('scanner'), { code: 'EBUSY' })
        fs.rmSync(f, o)
      },
    }
    let canDecrypt = false
    const cipher = { ...testCipher, isEncryptionAvailable: () => canDecrypt }
    const t = setup({ account: held === STORE_FILE ? signedInAccount() : null, cipher, io })
    if (held === LEGACY_FILE) fs.writeFileSync(path.join(t.dir, LEGACY_FILE), testCipher.encryptString(JSON.stringify({ accessToken: FAKE_TOKEN })))
    await expect(t.broker.signOut(ID)).rejects.toMatchObject({ kind: 'store_unavailable' })
    canDecrypt = true
    expect(await t.broker.accounts()).toEqual([])
    // A restart while the file is still held.
    const again = createAccountStore(t.dir, testCipher, io)
    expect([...(await again.load()).values()].filter((a) => a.tokens)).toEqual([])
    locked = false
    await t.broker.flush()
    expect(fs.existsSync(path.join(t.dir, held))).toBe(false)
  })

  it('a migrated sign-in takes the configured id, so a later change outside the app is noticed', async () => {
    const t = setup({ account: { kind: 'github-app', state: 'signed-in', login: 'test-user', tokens: { accessToken: FAKE_TOKEN } } })
    expect(await t.broker.accounts()).toMatchObject([{ state: 'signed-in' }])
    t.clientId.set(OTHER) // the file edited by hand
    await expect(t.broker.request(get())).rejects.toMatchObject({ kind: 'unauthorized' })
    expect(t.gh.requests).toEqual([])
  })

  it('a second client id change is told one is in progress, without asking the user', async () => {
    const t = setup()
    const gate = deferred()
    const first = t.broker.changeClientId(OTHER, async () => {
      await gate.promise
      return true
    })
    const confirm = vi.fn(async () => true)
    expect(await t.broker.changeClientId('a-third-client-id', confirm)).toBe('busy')
    expect(confirm).not.toHaveBeenCalled()
    gate.resolve()
    expect(await first).toBe('saved')
    expect(t.clientId.get()).toBe(OTHER)
    expect(await t.broker.changeClientId('a-third-client-id', confirm)).toBe('saved')
  })
})

describe('cancelling a sign-in', () => {
  it('ends the waiting code and leaves the saved account alone', async () => {
    const t = setup({ account: { kind: 'github-app', state: 'needs-signin', login: 'test-user', userId: 1, clientId: FAKE_CLIENT_ID } })
    t.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    t.gh.on(ACCESS_TOKEN_ROUTE, deviceScript(['success']))
    await t.broker.startSignIn(ID)
    await t.broker.cancelSignIn(ID)
    t.advance(5000)
    expect(await t.broker.pollSignIn(ID)).toEqual({ status: 'none' })
    expect(t.gh.count(ACCESS_TOKEN_ROUTE)).toBe(0)
    expect(await t.broker.accounts()).toMatchObject([{ state: 'needs-signin', login: 'test-user' }])
  })

  it('wins over a sign-in that is being saved, and keeps the account that was there', async () => {
    let hold = true
    const retrying = deferred()
    const io = {
      ...fs,
      renameSync: (a: fs.PathLike, b: fs.PathLike) => {
        if (hold) {
          hold = false // the next try, after the cancel, succeeds
          retrying.resolve()
          throw Object.assign(new Error('scanner'), { code: 'EPERM' })
        }
        fs.renameSync(a, b)
      },
    }
    const t = setup({ account: rotating(), io })
    t.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    t.gh.on(ACCESS_TOKEN_ROUTE, deviceScript(['success']))
    await t.broker.startSignIn(ID)
    t.advance(5000)
    const poll = t.broker.pollSignIn(ID)
    await retrying.promise
    await t.broker.cancelSignIn(ID)
    expect(await poll).toEqual({ status: 'none' })
    expect(await t.tokens()).toMatchObject({ accessToken: OLD_ACCESS })
    expect(testCipher.decryptString(fs.readFileSync(path.join(t.dir, STORE_FILE)))).not.toContain(FAKE_TOKEN)
  })
})

describe('what a request may do', () => {
  it.each([
    ['a write', get('/repos/o/r/issues', { method: 'POST' as 'GET' })],
    ['a delete', get('/repos/o/r', { method: 'DELETE' as 'GET' })],
    ['a body', { ...get('/user'), body: '{}' } as BrokerRequest],
    ['a full URL', get('https://evil.example.invalid/user')],
    ['a protocol-relative path', get('//evil.example.invalid/user')],
    ['a backslash', get('/\\evil.example.invalid')],
    ['file contents', get('/repos/o/r/contents/secret.txt')],
    ['git objects', get('/repos/o/r/git/blobs/abc')],
    ['an archive', get('/repos/o/r/zipball')],
    ['dot segments out of an allowed route', get('/repos/o/r/issues/../contents/a')],
    ['encoded dot segments', get('/repos/o/r/%2e%2e/%2e%2e/gists')],
    ['an unlisted route', get('/gists')],
    ['file contents by repository number', get('/repositories/5/contents/secret.txt')],
    ['git trees by repository number', get('/repositories/5/git/trees/abc')],
    ['an oauth path', get('/login/oauth/access_token')],
    ['a header injection in the ETag', get('/user', { etag: 'a\r\nX: y' })],
    ['an unknown account', { ...get(), accountId: '__proto__' }],
  ])('refuses %s without sending anything', async (_name, request) => {
    const t = setup()
    await expect(t.broker.request(request)).rejects.toMatchObject({ kind: 'refused' })
    expect(t.gh.requests).toEqual([])
  })

  it.each([
    '/user',
    '/user/installations',
    '/user/installations/42/repositories?per_page=100',
    '/repos/o/r',
    '/repos/o/r/commits?per_page=100',
    '/repos/o/r/issues?state=all&since=2026-01-01T00:00:00Z',
    '/repos/o/r/issues/7',
    '/repos/o/r/issues/7/comments',
    '/repos/o/r/issues/comments',
    '/repos/o/r/pulls',
    '/repos/o/r/labels',
    '/repos/o/r/milestones',
    '/repos/o/r/assignees',
    '/repositories/5/commits?per_page=100&page=2',
    '/repositories/5/issues?page=2',
    '/repositories/5/issues/7/comments?page=2',
  ])('allows %s, on api.github.com only', async (p) => {
    const t = setup()
    await t.broker.request(get(p))
    expect(new URL(t.gh.requests[0]!.url).origin).toBe('https://api.github.com')
    expect(t.gh.requests[0]!.headers.authorization).toBe(bearer(FAKE_TOKEN))
  })

  it('returns only listed headers and strips a temporary clone credential', async () => {
    const t = setup()
    t.gh.on('GET /repos/o/r', () => json({ id: 1, temp_clone_token: 'clone-credential' }, { headers: { etag: 'e1', 'set-cookie': 'a=b', 'x-oauth-scopes': 'repo' } }))
    const res = await t.broker.request(get('/repos/o/r'))
    expect(res.headers).toEqual({ etag: 'e1' })
    expect(res.json).toEqual({ id: 1 })
  })

  it('returns a redirect without following it, with movedTo only for the API host', async () => {
    const t = setup()
    t.gh.on('GET /repos/o/r', () => new Response(null, { status: 301, headers: { location: MOVED } }))
    expect(await t.broker.request(get('/repos/o/r'))).toMatchObject({ status: 301, json: null, movedTo: '/repositories/5' })
    t.gh.on('GET /repos/o/r', () => new Response(null, { status: 302, headers: { location: 'https://evil.example.invalid/' } }))
    expect((await t.broker.request(get('/repos/o/r'))).movedTo).toBeUndefined()
    expect(t.gh.requests).toHaveLength(2)
  })

  it('the real fetch reports the redirect status and does not follow it', async () => {
    let hits = 0
    const server = http.createServer((_q, res) => {
      hits++
      res.writeHead(301, { location: MOVED }).end()
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const local = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
    const t = createTestBroker(((_url: string, init: RequestInit) => fetch(local, init)) as typeof fetch)
    made.push(t)
    try {
      expect(await t.broker.request(get('/repos/o/r'))).toMatchObject({ status: 301, movedTo: '/repositories/5' })
      expect(hits).toBe(1)
    } finally {
      server.close()
    }
  })

  it('error bodies stay in main; rate limits are only flagged', async () => {
    const t = setup()
    t.gh.on(USER, () => json({ message: 'You have exceeded a secondary rate limit.' }, { status: 403 }))
    expect(await t.broker.request(get())).toMatchObject({ status: 403, json: null, limited: 'secondary' })
    t.gh.on(USER, () => json({ message: 'API rate limit exceeded' }, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }))
    expect((await t.broker.request(get())).limited).toBe('primary')
    t.gh.on(USER, () => json({ message: 'Resource not accessible' }, { status: 403 }))
    expect((await t.broker.request(get())).limited).toBeUndefined()
  })

  it('caps the response size and the time a call may take', async () => {
    const big = setup({ deps: { maxBytes: 64 } })
    big.gh.on(USER, () => json({ pad: 'x'.repeat(500) }))
    await expect(big.broker.request(get())).rejects.toMatchObject({ kind: 'too_large' })

    const hang = ((_u: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted'))))) as unknown as typeof fetch
    const slow = createTestBroker(hang, { deps: { timeoutMs: 20 } })
    made.push(slow)
    await expect(slow.broker.request(get())).rejects.toMatchObject({ kind: 'network' })
  })

  it('a bad 2xx body is corrupt', async () => {
    const t = setup()
    t.gh.on(USER, () => new Response('<html>', { status: 200 }))
    await expect(t.broker.request(get())).rejects.toMatchObject({ kind: 'corrupt' })
  })
})

describe('the e2e mock base', () => {
  const temp = path.resolve('/tmp-root')
  const good = {
    env: { GG_E2E: '1', GG_GITHUB_MOCK_BASE: 'http://127.0.0.1:4321', GG_USER_DATA: path.join(temp, 'run-1') },
    userDataDir: path.join(temp, 'run-1'),
    tempDir: temp,
  }
  const withEnv = (env: Record<string, string | undefined>) => decideMockBase({ ...good, env: { ...good.env, ...env } })

  it('is allowed when every condition holds, on either loopback address', () => {
    expect(decideMockBase(good)).toEqual({ base: 'http://127.0.0.1:4321' })
    expect(withEnv({ GG_GITHUB_MOCK_BASE: 'http://[::1]:4321' })).toEqual({ base: 'http://[::1]:4321' })
    expect(withEnv({ GG_GITHUB_MOCK_BASE: undefined })).toEqual({})
  })

  it.each([
    ['GG_E2E unset', () => withEnv({ GG_E2E: undefined })],
    ['GG_E2E not 1', () => withEnv({ GG_E2E: 'true' })],
    ['no user-data folder from the launcher', () => withEnv({ GG_USER_DATA: undefined })],
    ['a user-data folder outside temp', () => decideMockBase({ ...good, userDataDir: path.resolve('/home/someone/GameGrid') })],
    ['the temp folder itself', () => decideMockBase({ ...good, userDataDir: temp })],
    ['a sibling of temp', () => decideMockBase({ ...good, userDataDir: `${temp}-other` })],
  ])('is refused with %s', (_name, decide) => {
    const decision = decide()
    expect(decision.base).toBeUndefined()
    expect(decision.refused).toBeTruthy()
  })

  it.each([
    'http://192.0.2.1:4321',
    'http://evil.example.invalid:4321',
    'http://localhost:4321',
    'http://127.0.0.1.evil.example.invalid:4321',
    'http://127.0.0.1:4321@evil.example.invalid',
    'http://user@127.0.0.1:4321',
    'http://127.0.0.1',
    'http://127.0.0.1:4321/api',
    'http://127.1:4321',
    'https://127.0.0.1:4321',
    'nonsense',
  ])('refuses the address %s', (base) => {
    expect(withEnv({ GG_GITHUB_MOCK_BASE: base }).base).toBeUndefined()
  })

  it('stands in for both GitHub hosts, with the same request rules', async () => {
    const t = setup({ account: null, deps: { mockBase: 'http://127.0.0.1:4321' } })
    t.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    t.gh.on(ACCESS_TOKEN_ROUTE, deviceScript(['success']))
    await t.broker.startSignIn(ID)
    t.advance(5000)
    await t.broker.pollSignIn(ID)
    await t.broker.request(get('/repos/o/r'))
    expect(t.gh.requests.map((r) => new URL(r.url).origin)).toEqual(t.gh.requests.map(() => 'http://127.0.0.1:4321'))
    await expect(t.broker.request(get('/gists'))).rejects.toMatchObject({ kind: 'refused' })
  })
})

describe('token refresh', () => {
  it('refreshes before an expiring token is used, with no client secret, and saves before using it', async () => {
    const t = setup({ account: rotating(60_000) })
    t.gh.on(ACCESS_TOKEN_ROUTE, grant)
    let storedAtUse = ''
    t.gh.on('GET /repos/o/r', () => {
      storedAtUse = testCipher.decryptString(fs.readFileSync(path.join(t.dir, STORE_FILE)))
      return json({})
    })
    await t.broker.request(get('/repos/o/r'))
    expect(storedAtUse).toContain(NEW_REFRESH)
    expect(t.gh.requests.at(-1)!.headers.authorization).toBe(bearer(NEW_ACCESS))
    expect(refreshCalls(t.gh)).toHaveLength(1)
    expect(refreshCalls(t.gh)[0]!.body).not.toContain('client_secret')
  })

  it('does not refresh a token with time left', async () => {
    const t = setup({ account: rotating() })
    await t.broker.request(get())
    expect(refreshCalls(t.gh)).toHaveLength(0)
  })

  it('many requests at once cause one refresh', async () => {
    const t = setup({ account: rotating(1000) })
    t.gh.on(ACCESS_TOKEN_ROUTE, grant)
    await Promise.all([t.broker.request(get()), t.broker.request(get()), t.broker.request(get())])
    expect(refreshCalls(t.gh)).toHaveLength(1)
  })

  it('on a 401: refreshes once and retries; a second 401 means sign in again', async () => {
    const t = setup({ account: rotating() })
    t.gh.on(ACCESS_TOKEN_ROUTE, grant)
    t.gh.on(USER, (r) => (r.headers.authorization === bearer(NEW_ACCESS) ? json({ ok: 1 }) : unauthorized()))
    expect((await t.broker.request(get())).json).toEqual({ ok: 1 })
    t.gh.on(USER, () => unauthorized())
    await expect(t.broker.request(get())).rejects.toMatchObject({ kind: 'unauthorized' })
    expect(await t.account()).toMatchObject({ state: 'needs-signin', login: 'test-user' })
    expect(await t.tokens()).toBeNull()
  })

  it('a late 401 for a replaced token retries without rotating again', async () => {
    const t = setup({ account: rotating() })
    const gate = deferred()
    const asked = deferred()
    t.gh.on(ACCESS_TOKEN_ROUTE, grant)
    t.gh.on('GET /repos/o/r', async (r) => {
      if (r.headers.authorization === bearer(NEW_ACCESS)) return json({ ok: 1 })
      asked.resolve()
      await gate.promise
      return unauthorized()
    })
    t.gh.on(USER, (r) => (r.headers.authorization === bearer(NEW_ACCESS) ? json({}) : unauthorized()))
    const slow = t.broker.request(get('/repos/o/r'))
    await asked.promise
    await t.broker.request(get()) // refreshes while the other is still out
    gate.resolve()
    expect((await slow).json).toEqual({ ok: 1 })
    expect(refreshCalls(t.gh)).toHaveLength(1)
  })

  it('bad_refresh_token drops the tokens and keeps who it was', async () => {
    const t = setup({ account: rotating(-1000) })
    t.gh.on(ACCESS_TOKEN_ROUTE, () => json({ error: 'bad_refresh_token' }))
    await expect(t.broker.request(get())).rejects.toMatchObject({ kind: 'unauthorized' })
    expect(await t.broker.accounts()).toMatchObject([{ state: 'needs-signin', login: 'test-user' }])
    expect(await t.tokens()).toBeNull()
  })

  it('wrong client credentials: sign in again, but the tokens are kept', async () => {
    const t = setup({ account: rotating(-1000) })
    t.gh.on(ACCESS_TOKEN_ROUTE, () => json({ error: 'incorrect_client_credentials' }))
    await expect(t.broker.request(get())).rejects.toMatchObject({ kind: 'unauthorized' })
    expect(await t.tokens()).toMatchObject({ refreshToken: OLD_REFRESH })
  })

  it('a failed refresh is a network error, never a sign-out, and can be retried', async () => {
    const t = setup({ account: rotating(-1000) })
    t.gh.on(ACCESS_TOKEN_ROUTE, () => new Response('bad gateway', { status: 502 }))
    await expect(t.broker.request(get())).rejects.toMatchObject({ kind: 'network' })
    expect(await t.account()).toMatchObject({ state: 'signed-in' })
    t.gh.on(ACCESS_TOKEN_ROUTE, grant)
    await expect(t.broker.request(get())).resolves.toMatchObject({ status: 200 })
  })

  it('a failed early refresh still uses a token that has not expired', async () => {
    const t = setup({ account: rotating(60_000) })
    t.gh.on(ACCESS_TOKEN_ROUTE, () => new Response('x', { status: 503 }))
    await expect(t.broker.request(get())).resolves.toMatchObject({ status: 200 })
    expect(t.gh.requests.at(-1)!.headers.authorization).toBe(bearer(OLD_ACCESS))
  })

  it('a local clock far ahead does not delete a sign-in: GitHub decides', async () => {
    const t = setup({ account: rotating(), start: NOW + 400 * 24 * 3600_000 })
    t.gh.on(ACCESS_TOKEN_ROUTE, grant)
    await expect(t.broker.request(get())).resolves.toMatchObject({ status: 200 })
  })

  it('a sign-out during a refresh wins', async () => {
    const t = setup({ account: rotating(-1000) })
    const gate = deferred()
    const asked = deferred()
    t.gh.on(ACCESS_TOKEN_ROUTE, async () => {
      asked.resolve()
      await gate.promise
      return grant()
    })
    const pending = t.broker.request(get()).catch((e: unknown) => e)
    await asked.promise
    await t.broker.signOut(ID)
    gate.resolve()
    expect(await pending).toMatchObject({ kind: 'unauthorized' })
    expect(await t.tokens()).toBeNull()
    expect(fs.existsSync(path.join(t.dir, STORE_FILE))).toBe(false)
    expect(t.gh.count(USER)).toBe(0)
  })

  it('keeps a pair it could not save, and writes it on a later request', async () => {
    let broken = true
    const io = {
      ...fs,
      renameSync: (a: fs.PathLike, b: fs.PathLike) => {
        if (broken) throw Object.assign(new Error('locked'), { code: 'EPERM' })
        fs.renameSync(a, b)
      },
    }
    const t = setup({ account: rotating(-1000), io })
    t.gh.on(ACCESS_TOKEN_ROUTE, grant)
    await expect(t.broker.request(get())).resolves.toMatchObject({ status: 200 })
    expect(t.gh.requests.at(-1)!.headers.authorization).toBe(bearer(NEW_ACCESS))
    broken = false
    await t.broker.request(get())
    expect(testCipher.decryptString(fs.readFileSync(path.join(t.dir, STORE_FILE)))).toContain(NEW_REFRESH)
  })
})

describe('token store and migration', () => {
  const legacy = (dir: string) => path.join(dir, LEGACY_FILE)
  const writeLegacy = (dir: string, value: unknown) => fs.writeFileSync(legacy(dir), testCipher.encryptString(JSON.stringify(value)))

  it('moves the old single token into the new file, without a new sign-in', async () => {
    const t = setup({ account: null })
    writeLegacy(t.dir, { accessToken: FAKE_TOKEN })
    expect(await t.broker.accounts()).toMatchObject([{ accountId: ID, state: 'signed-in', login: 'test-user' }])
    expect(fs.existsSync(legacy(t.dir))).toBe(false)
    expect(fs.existsSync(path.join(t.dir, STORE_FILE))).toBe(true)
  })

  it('keeps the old file when the new one cannot be written, and still works', async () => {
    const io = {
      ...fs,
      renameSync: () => {
        throw Object.assign(new Error('no'), { code: 'EIO' })
      },
    }
    const t = setup({ account: null, io })
    writeLegacy(t.dir, { accessToken: FAKE_TOKEN })
    await expect(t.broker.request(get())).resolves.toMatchObject({ status: 200 })
    expect(fs.existsSync(legacy(t.dir))).toBe(true)
  })

  it('an unreadable store is an error, left in place until a sign-in or sign-out moves it aside', async () => {
    const t = setup({ account: null })
    const file = path.join(t.dir, STORE_FILE)
    fs.writeFileSync(file, 'garbage')
    await expect(t.broker.accounts()).rejects.toMatchObject({ kind: 'store_unavailable' })
    await expect(t.broker.request(get())).rejects.toMatchObject({ kind: 'store_unavailable' })
    expect(fs.readFileSync(file, 'utf8')).toBe('garbage')
    t.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    await t.broker.startSignIn(ID)
    expect(fs.readFileSync(`${file}.unreadable`, 'utf8')).toBe('garbage')
  })

  it('sign-out leaves no token file behind, so nothing can be imported again', async () => {
    const t = setup()
    writeLegacy(t.dir, { accessToken: FAKE_TOKEN })
    await t.broker.signOut(ID)
    expect(fs.readdirSync(t.dir).filter((f) => f !== CONFIG_FILE)).toEqual([])
  })
})

describe('changing the client id', () => {
  const OTHER = 'another-client-id'

  it('does nothing without a confirmation', async () => {
    const t = setup()
    const confirm = vi.fn(async () => false)
    expect(await t.broker.changeClientId(OTHER, confirm)).toBe('cancelled')
    expect(confirm).toHaveBeenCalledWith(OTHER)
    expect(t.clientId.get()).toBe(FAKE_CLIENT_ID)
    expect(await t.tokens()).not.toBeNull()
  })

  it('does nothing when the confirmation fails', async () => {
    const t = setup()
    await expect(t.broker.changeClientId(OTHER, async () => Promise.reject(new Error('dialog')))).rejects.toThrow()
    expect(t.clientId.get()).toBe(FAKE_CLIENT_ID)
  })

  it('refuses a malformed id without asking', async () => {
    const t = setup()
    const confirm = vi.fn(async () => true)
    for (const bad of ['', 'short', 'has space in it', 'x'.repeat(81), 42, undefined]) {
      expect(await t.broker.changeClientId(bad, confirm)).toBe('invalid')
    }
    expect(confirm).not.toHaveBeenCalled()
  })

  it('when confirmed, saves it and signs out the account on the old App', async () => {
    const t = setup()
    expect(await t.broker.changeClientId(OTHER, async () => true)).toBe('saved')
    expect(t.clientId.get()).toBe(OTHER)
    expect(await t.tokens()).toBeNull()
  })

  it('the environment variable wins, so nothing is signed out', async () => {
    const t = setup({ env: { GG_GITHUB_CLIENT_ID: FAKE_CLIENT_ID } })
    await t.broker.changeClientId(OTHER, async () => true)
    expect(t.clientId.get()).toBe(FAKE_CLIENT_ID)
    expect(await t.tokens()).not.toBeNull()
  })
})

/** The server and main halves joined by two in-memory ports. */
function ipcPair(broker: ReturnType<typeof setup>['broker']) {
  const wire: unknown[] = []
  let listener: (e: { data: unknown }) => void = () => undefined
  const port: ParentPort = {
    on: (_e, l) => (listener = l),
    postMessage: (m) => {
      wire.push(m)
      if (!isBrokerMessage(m)) return
      void handleBrokerMessage(broker, m).then((reply) => {
        wire.push(reply)
        listener({ data: reply })
      })
    },
  }
  return { client: createIpcBroker(port), wire }
}

describe('IPC', () => {
  it('has no operation that reads, writes or refreshes a token, or sets the client id', () => {
    for (const op of ['tokens.get', 'tokens.set', 'tokens.clear', 'github.refresh', 'github.setClientId', 'toString', '__proto__']) {
      expect(isBrokerMessage({ channel: 'gamegrid', id: 1, op })).toBe(false)
    }
  })

  it('carries sign-in and requests with no token or device code on the wire', async () => {
    const t = setup({ account: null })
    t.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    t.gh.on(ACCESS_TOKEN_ROUTE, deviceScript(['success']))
    const { client, wire } = ipcPair(t.broker)
    await client.startSignIn(ID)
    t.advance(5000)
    expect(await client.pollSignIn(ID)).toEqual({ status: 'authorized' })
    await client.accounts()
    await client.request(get('/repos/o/r'))
    await expect(client.request(get('/gists'))).rejects.toMatchObject({ kind: 'refused' })
    const sent = JSON.stringify(wire)
    expect(sent).not.toContain(FAKE_TOKEN)
    expect(sent).not.toContain('device_code')
    expect(sent).not.toContain('deviceCode')
  })

  it('the server reads Issue Field definitions through it: the exact path, its API version, and the HTTP status of a refusal', async () => {
    const t = setup()
    const DEFS = 'GET /user/issue-fields'
    t.gh.on(DEFS, () => json([{ id: 12, name: 'Stage', data_type: 'single_select', options: [{ id: 1, name: 'Todo' }] }]))
    const provider = createGithubProvider({ broker: ipcPair(t.broker).client })
    expect(await provider.issueFieldDefs!(ID)).toEqual([{ id: 12, name: 'Stage', type: 'single_select', options: ['Todo'] }])
    const asked = t.gh.requests.filter((r) => r.url.includes('/user/issue-fields'))
    expect(asked).toHaveLength(1)
    expect(new URL(asked[0]!.url).search).toBe('?per_page=100')
    expect(new Headers(asked[0]!.headers).get('x-github-api-version')).toBe('2026-03-10')
    for (const [status, kind] of [[403, 'forbidden'], [404, 'not_found'], [500, 'network']] as const) {
      t.gh.on(DEFS, () => json({ message: 'no' }, { status }))
      await expect(provider.issueFieldDefs!(ID)).rejects.toMatchObject({ kind, status, needs: undefined })
    }
    t.gh.on(DEFS, () => json({ message: 'no' }, { status: 403, headers: { 'x-accepted-github-permissions': 'issue_fields=read' } }))
    await expect(provider.issueFieldDefs!(ID)).rejects.toMatchObject({ kind: 'forbidden', status: 403, needs: 'issue_fields=read' })
  })

  it('no broker failure, even mid-refresh, puts a token on the wire or in the Diagnostics log tail', async () => {
    const logged: string[] = []
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(' '))),
    )
    // Everything a careless implementation might pass on: errors and bodies that quote the secrets.
    const quoting = `refresh ${OLD_REFRESH} ${NEW_REFRESH} access ${OLD_ACCESS} ${NEW_ACCESS}`
    const failures: ((init: RequestInit) => Promise<Response>)[] = [
      async (init) => {
        throw new TypeError(`${quoting} ${String(init.body)}`)
      },
      async () => new Response(quoting, { status: 502 }),
      async () => new Response(`{"broken": "${quoting}`, { status: 200 }),
      async () => json({ error: 'something_new', error_description: quoting }),
      async () => json({ error: 'incorrect_client_credentials', error_description: quoting }),
      async () => json({ error: 'bad_refresh_token', error_description: quoting }),
    ]
    const outcomes: string[] = []
    try {
      for (const fail of failures) {
        const t = createTestBroker(((_u: string, init: RequestInit) => fail(init)) as typeof fetch, { account: rotating(-1000) })
        made.push(t)
        const { client, wire } = ipcPair(t.broker)
        const error = (await client.request(get()).catch((e: unknown) => e)) as Error
        outcomes.push(`[github] ${String(error)} ${error.stack ?? ''} ${JSON.stringify(wire)}`)
      }
    } finally {
      spies.forEach((s) => s.mockRestore())
    }
    const text = [...logged, ...outcomes].join('\n')
    const tail = await readLogTail({
      part: 'server',
      context: redactContext({}),
      read: async () => ({ text, partial: false, sizeBytes: text.length }),
    })
    expect(outcomes).toHaveLength(failures.length)
    for (const secret of SECRETS) {
      expect(outcomes.join('\n')).not.toContain(secret)
      expect(tail.lines.join('\n')).not.toContain(secret)
    }
  })
})
