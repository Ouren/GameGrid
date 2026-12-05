/**
 * Starts GitHub issue sync in the desktop app (T2 S4 wiring, contract §2 and §4.3): the GitHub
 * provider over the Czar's broker (the main process makes every call and holds the tokens), the one
 * rate budget shared with commit polling, and the scheduler. Called once from onInit, after
 * startGithubPolling. Outside the desktop app there is no broker, and the task-sync routes keep
 * answering 503. Server only.
 */
import type { Payload } from 'payload'

import { getGithubBroker } from '../../github'
import type { GitHubWriterLike } from '../../github/writeOps'
import { getGithubBudget } from '../../github/budget'
import { createGithubProvider } from '../providers/github'
import { createGithubTaskWriter } from '../providers/githubWriter'
// Set by Electron main from its own decision (src/desktop/fieldWrites.ts): the server only follows it.
import { issueFieldWritesOn } from '../../desktop/fieldWrites'
import { createTaskSyncScheduler } from './scheduler'
import { setResendQueueDeps } from './resendQueue'
import { setTaskSyncRuntime } from './runtime'

export function startTaskSync(payload: Payload): boolean {
  const broker = getGithubBroker()
  if (!broker) return false
  const budget = getGithubBudget()
  const provider = createGithubProvider({ broker, budget })
  const accounts = () => broker.accounts()
  // In the desktop app the broker is main's IPC client, which also carries the writer (design revision 7).
  const writer = typeof (broker as Partial<GitHubWriterLike>).write === 'function' ? createGithubTaskWriter(broker as unknown as GitHubWriterLike, { customFields: issueFieldWritesOn(process.env) }) : undefined
  const scheduler = createTaskSyncScheduler({ payload, provider, accounts, budget, writer })
  setResendQueueDeps({ payload, provider, accounts, writer })
  setTaskSyncRuntime({ provider, accounts, scheduler, writer })
  void scheduler.start().catch((e) => payload.logger.error({ err: e }, 'task sync could not start'))
  return true
}
