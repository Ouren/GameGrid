/**
 * Lazy-loaded GitHub broker and confirmed-write coordinator for Electron's main process.
 * Bundled separately to dist-electron/github-bridge.cjs so electron/main.ts stays minimal at boot.
 */
import type { BrowserWindow, safeStorage as ElectronSafeStorage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

import { createAccountStore } from '../src/desktop/githubAccountStore'
import { createGithubBroker, type MainGithubBroker } from '../src/desktop/githubBroker'
import { createClientIdSetting } from '../src/desktop/githubClientId'
import { decideMockBase } from '../src/desktop/githubMockBase'
import type { GithubWriter } from '../src/desktop/githubWrites'
import { handleBrokerMessage } from '../src/desktop/ipcBroker'
import { createGithubWriting } from './githubWriting'

export { handleBrokerMessage }

export interface GithubBridgeOptions {
  userData: string
  tempDir: string
  env: NodeJS.ProcessEnv
  safeStorage: typeof ElectronSafeStorage
  e2e: boolean
  fieldWrites: boolean
  appWindow: () => BrowserWindow | undefined
  inputRecently: () => boolean
  takeInput: () => boolean
  icon: string
  devTools: boolean
}

export function createGithubBridge(opts: GithubBridgeOptions): { broker: MainGithubBroker; writer: GithubWriter } {
  const real = (p: string) => {
    try {
      return fs.realpathSync.native(p)
    } catch {
      return path.resolve(p)
    }
  }
  const mock = decideMockBase({ env: opts.env, userDataDir: real(opts.userData), tempDir: real(opts.tempDir) })
  if (mock.refused) console.warn(`[github] mock base refused: ${mock.refused}`)
  const broker = createGithubBroker({
    mockBase: mock.base,
    fetch: (url, init) => fetch(url, init),
    store: createAccountStore(opts.userData, opts.safeStorage, fs),
    clientId: createClientIdSetting(opts.userData, fs),
  })
  // Made with the broker, so it hears of every sign-out and re-sign-in from the start.
  const writer = createGithubWriting({
    broker,
    userData: opts.userData,
    e2e: opts.e2e,
    fieldWrites: opts.fieldWrites,
    appWindow: opts.appWindow,
    inputRecently: opts.inputRecently,
    takeInput: opts.takeInput,
    icon: opts.icon,
    devTools: opts.devTools,
  })
  return { broker, writer }
}
