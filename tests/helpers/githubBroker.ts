/**
 * The real main-process broker over a mock GitHub, a temp folder and a stand-in for safeStorage.
 * No network and no Electron. For GitHub adapter, poller and sync tests.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createAccountStore, STORE_FILE, type Cipher, type StoreFs, type StoredAccount } from '../../src/desktop/githubAccountStore'
import { createGithubBroker, type GithubBrokerDeps } from '../../src/desktop/githubBroker'
import { createClientIdSetting } from '../../src/desktop/githubClientId'
import { DEFAULT_ACCOUNT_ID } from '../../src/github/broker'
import { FAKE_CLIENT_ID, FAKE_TOKEN } from './fixturesGit'

/** Reversible and obviously not real encryption: enough to prove nothing is written as plain text. */
export const testCipher: Cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (plain) => Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`),
  decryptString: (blob) => {
    const text = blob.toString('utf8')
    if (!text.startsWith('enc:')) throw new Error('cannot decrypt')
    return Buffer.from(text.slice(4), 'base64').toString('utf8')
  },
}

export const signedInAccount = (tokens: StoredAccount['tokens'] = { accessToken: FAKE_TOKEN }): StoredAccount => ({
  kind: 'github-app',
  state: 'signed-in',
  login: 'test-user',
  userId: 1,
  clientId: FAKE_CLIENT_ID,
  tokens,
})

export interface TestBrokerOptions {
  /** null: signed out. Default: signed in with FAKE_TOKEN. */
  account?: StoredAccount | null
  /** Pass the key with undefined for "no client id". */
  clientId?: string
  start?: number
  cipher?: Cipher
  io?: StoreFs
  env?: Record<string, string | undefined>
  deps?: Partial<GithubBrokerDeps>
}

export function createTestBroker(fetchImpl: typeof fetch, opts: TestBrokerOptions = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-github-'))
  const account = opts.account === undefined ? signedInAccount() : opts.account
  if (account) {
    fs.writeFileSync(path.join(dir, STORE_FILE), testCipher.encryptString(JSON.stringify({ v: 1, accounts: { [DEFAULT_ACCOUNT_ID]: account } })))
  }
  const clientId = createClientIdSetting(dir, fs, opts.env ?? {})
  const configured = 'clientId' in opts ? opts.clientId : FAKE_CLIENT_ID
  if (configured) clientId.set(configured)
  const clock = { t: opts.start ?? Date.parse('2026-06-01T00:00:00Z') }
  const store = createAccountStore(dir, opts.cipher ?? testCipher, opts.io ?? fs)
  const broker = createGithubBroker({ fetch: fetchImpl, store, clientId, now: () => clock.t, ...opts.deps })
  return {
    broker,
    store,
    clientId,
    clock,
    dir,
    advance: (ms: number) => (clock.t += ms),
    account: async () => (await store.load()).get(DEFAULT_ACCOUNT_ID),
    tokens: async () => (await store.load()).get(DEFAULT_ACCOUNT_ID)?.tokens ?? null,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  }
}
