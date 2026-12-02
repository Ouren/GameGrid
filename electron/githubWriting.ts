/**
 * Puts main's GitHub writer together (src/desktop/githubWrites.ts): its encrypted store and audit
 * log in userData, flushed to disk; the content check in its worker; and its own two windows.
 */
import { safeStorage, type BrowserWindow } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

import { writerPortOf, type MainGithubBroker } from '../src/desktop/githubBroker'
import { createWorkerContentCheck } from '../src/desktop/githubContentCheck'
import { createWriteAudit } from '../src/desktop/githubWriteAudit'
import { createWriteStore } from '../src/desktop/githubWriteStore'
import { createGithubWriter, type GithubWriter } from '../src/desktop/githubWrites'
import { createWriteWindows } from './writeWindows'

function flushFileSync(file: string): void {
  const handle = fs.openSync(file, 'r+')
  try {
    fs.fsyncSync(handle)
  } finally {
    fs.closeSync(handle)
  }
}

export interface GithubWritingDeps {
  broker: MainGithubBroker
  userData: string
  /** GG_E2E=1: without the mock GitHub, nothing is ever written. */
  e2e: boolean
  /** Whether Issue Field values may be written (src/desktop/fieldWrites.ts). */
  fieldWrites: boolean
  appWindow(): BrowserWindow | undefined
  inputRecently(): boolean
  /** True once per real click or key (src/desktop/inputRecency.ts take()): what lets the Send click arm main. */
  takeInput(): boolean
  icon: string
  devTools: boolean
}

export function createGithubWriting(deps: GithubWritingDeps): GithubWriter {
  const io = { ...fs, flushFileSync }
  // A worker can't be started from inside the app archive: this one file is unpacked beside it.
  const worker = path.join(__dirname, 'github-content.worker.cjs').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`)
  return createGithubWriter({
    fetch: (url, init) => fetch(url, init),
    port: writerPortOf(deps.broker),
    store: createWriteStore(deps.userData, safeStorage, io),
    audit: createWriteAudit(deps.userData, io),
    contentCheck: createWorkerContentCheck(worker),
    windows: createWriteWindows({ parent: deps.appWindow, dir: __dirname, icon: deps.icon, devTools: deps.devTools }),
    inputRecently: deps.inputRecently,
    takeInput: deps.takeInput,
    e2e: deps.e2e,
    fieldWrites: deps.fieldWrites,
    log: (line) => console.warn(line),
  })
}
