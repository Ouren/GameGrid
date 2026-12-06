/**
 * The IPC between the server (an Electron utilityProcess) and the main process, which owns the
 * GitHub tokens. Both halves are here. The server can name only the operations in OPS: there is
 * none that reads or refreshes a token, none that changes the client id, and none that confirms a
 * write: only main's own window does that.
 *
 * Outside Electron (tests, `next dev` in a browser) there is no parentPort and no GitHub.
 */
import type { BrokerRequest, GitHubBroker } from '../github/broker'
import { GitHubError } from '../github/types'
import type { GitHubErrorKind } from '../github/types'
import type { GitHubWriterLike, WriteOutcome, WriteRequest, WriteState } from '../github/writeOps'
import { fetchAvatar } from './githubAvatar'
import { WRITE_CALL_TIMEOUT_MS } from './githubWriteLimits'
import type { GithubWriter } from './githubWrites'
import { BROKER_CHANNEL, isBrokerMessage } from './ipcBrokerGuard'

export const CHANNEL = BROKER_CHANNEL
export { isBrokerMessage }

const OPS = {
  'github.isConfigured': (b: GitHubBroker) => b.isConfigured(),
  'github.accounts': (b: GitHubBroker) => b.accounts(),
  'github.signIn.start': (b: GitHubBroker, arg: unknown) => b.startSignIn(arg as string),
  'github.signIn.poll': (b: GitHubBroker, arg: unknown) => b.pollSignIn(arg as string),
  'github.signIn.cancel': (b: GitHubBroker, arg: unknown) => b.cancelSignIn(arg as string),
  'github.signOut': (b: GitHubBroker, arg: unknown) => b.signOut(arg as string),
  'github.request': (b: GitHubBroker, arg: unknown) => b.request(arg as BrokerRequest),
  // One person's avatar from GitHub's avatar host only, with no token, and only while signed in (./githubAvatar.ts).
  'github.avatar': (b: GitHubBroker, arg: unknown) => fetchAvatar({ fetch: (url, init) => fetch(url, init), accounts: () => b.accounts() }, arg),
  // Writes. Confirming is main's own (./githubWrites.ts). The server can ask for a grant, which only
  // main's window gives, and for a revocation, which only takes permission away.
  'github.write': async (_b: GitHubBroker, arg: unknown, w?: GithubWriter, signal?: AbortSignal): Promise<WriteOutcome> =>
    w ? w.write(arg as WriteRequest, signal) : { kind: 'not_sent', reason: 'stopped' },
  'github.grant.request': async (_b: GitHubBroker, arg: unknown, w?: GithubWriter, signal?: AbortSignal): Promise<{ granted: boolean }> => {
    const a = arg as { accountId?: string; repoIds?: number[] } | null
    return w ? w.requestGrant(a?.accountId as string, a?.repoIds as number[], signal) : { granted: false }
  },
  'github.grant.revoke': async (_b: GitHubBroker, arg: unknown, w?: GithubWriter): Promise<void> => {
    const a = arg as { accountId?: unknown; repoId?: unknown } | null
    if (typeof a?.accountId !== 'string' || (a.repoId !== undefined && !Number.isInteger(a.repoId))) throw new GitHubError('network')
    await w?.revoke(a.accountId, a.repoId as number | undefined)
  },
  'github.grant.state': async (_b: GitHubBroker, arg: unknown, w?: GithubWriter): Promise<WriteState> =>
    w ? w.state(arg as string) : { stopped: true, repoIds: [] },
  /** The server stopped waiting for call `arg`: main must send nothing for it from now on. */
  'github.abandon': async (): Promise<void> => undefined,
}
type Op = keyof typeof OPS

/** Main gives each fetch 30 s; one request can be refresh, GET, refresh, GET. */
const NETWORK_TIMEOUT_MS = 150_000
const LOCAL_TIMEOUT_MS = 10_000
const LOCAL: Op[] = ['github.isConfigured', 'github.signIn.cancel', 'github.signOut', 'github.grant.revoke', 'github.grant.state', 'github.abandon']
/** These wait for the person in main's window. */
const WAITS_FOR_PERSON: Op[] = ['github.write', 'github.grant.request']

export interface BrokerMessage {
  channel: typeof CHANNEL
  id: number
  op: Op
  arg?: unknown
}
export type BrokerReply = { channel: typeof CHANNEL; id: number } & ({ ok: true; result: unknown } | { ok: false; kind: GitHubErrorKind })

/** Main-process side. Never throws, and a failure is only a kind. `running` holds the calls that can be abandoned. */
export async function handleBrokerMessage(broker: GitHubBroker, msg: BrokerMessage, writer?: GithubWriter, running: Map<number, AbortController> = new Map()): Promise<BrokerReply> {
  const base = { channel: CHANNEL, id: msg.id } as const
  if (msg.op === 'github.abandon') running.get(msg.arg as number)?.abort()
  const abort = WAITS_FOR_PERSON.includes(msg.op) ? new AbortController() : undefined
  if (abort) running.set(msg.id, abort)
  try {
    return { ...base, ok: true, result: await OPS[msg.op](broker, msg.arg, writer, abort?.signal) }
  } catch (e) {
    return { ...base, ok: false, kind: e instanceof GitHubError ? e.kind : 'network' }
  } finally {
    if (abort) running.delete(msg.id)
  }
}

export interface ParentPort {
  postMessage(message: unknown): void
  on(event: 'message', listener: (e: { data: unknown }) => void): void
}

let nodeIpcPort: ParentPort | undefined

export const parentPort = (): ParentPort | undefined => {
  const up = (process as unknown as { parentPort?: ParentPort }).parentPort
  if (up) return up
  if (typeof process.send === 'function') {
    if (!nodeIpcPort) {
      nodeIpcPort = {
        postMessage: (message: unknown) => {
          process.send?.(message)
        },
        on: (_event: 'message', listener: (e: { data: unknown }) => void) => {
          process.on('message', (data: unknown) => listener({ data }))
        },
      }
    }
    return nodeIpcPort
  }
  return undefined
}

export const hasDesktopParent = (): boolean => Boolean(parentPort())

/** Server side. */
export function createIpcBroker(port: ParentPort | undefined = parentPort(), opts: { writeMs?: number } = {}): GitHubBroker & GitHubWriterLike {
  if (!port) throw new Error('the GitHub broker needs the Electron main process')
  let next = 1
  const waiting = new Map<number, { resolve: (r: BrokerReply) => void; timer: NodeJS.Timeout }>()

  port.on('message', (e) => {
    const r = e.data as BrokerReply
    if (!r || r.channel !== CHANNEL || typeof r.id !== 'number') return
    const w = waiting.get(r.id)
    if (!w) return
    clearTimeout(w.timer)
    waiting.delete(r.id)
    w.resolve(r)
  })

  async function call<T>(op: Op, arg?: unknown): Promise<T> {
    const reply = await new Promise<BrokerReply>((resolve, reject) => {
      const id = next++
      const waits = WAITS_FOR_PERSON.includes(op)
      const timer = setTimeout(
        () => {
          waiting.delete(id)
          // Main must not send what nobody is waiting for any more.
          if (waits) port!.postMessage({ channel: CHANNEL, id: next++, op: 'github.abandon', arg: id })
          reject(new GitHubError('network'))
        },
        waits ? (opts.writeMs ?? WRITE_CALL_TIMEOUT_MS) : LOCAL.includes(op) ? LOCAL_TIMEOUT_MS : NETWORK_TIMEOUT_MS,
      )
      timer.unref?.()
      waiting.set(id, { resolve, timer })
      port!.postMessage({ channel: CHANNEL, id, op, arg })
    })
    if (!reply.ok) throw new GitHubError(reply.kind)
    return reply.result as T
  }

  return {
    isConfigured: () => call('github.isConfigured'),
    accounts: () => call('github.accounts'),
    startSignIn: (accountId) => call('github.signIn.start', accountId),
    pollSignIn: (accountId) => call('github.signIn.poll', accountId),
    cancelSignIn: (accountId) => call('github.signIn.cancel', accountId),
    signOut: (accountId) => call('github.signOut', accountId),
    request: (r) => call('github.request', r),
    avatar: (accountId, url) => call<Uint8Array | null>('github.avatar', { accountId, url }).catch(() => null),
    // Once a write is posted, no failure here says whether it was sent.
    write: (r) => call<WriteOutcome>('github.write', r).catch((): WriteOutcome => ({ kind: 'unknown' })),
    requestGrant: (accountId, repoIds) => call<{ granted: boolean }>('github.grant.request', { accountId, repoIds }).catch(() => ({ granted: false })),
    revoke: (accountId, repoId) => call<void>('github.grant.revoke', { accountId, repoId }),
    state: (accountId) => call<WriteState>('github.grant.state', accountId),
  }
}
