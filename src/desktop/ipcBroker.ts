/**
 * The IPC between the server (an Electron utilityProcess) and the main process, which owns the
 * GitHub tokens. Both halves are here. The server can name only the operations in OPS: there is
 * none that reads, writes or refreshes a token, and none that changes the client id.
 *
 * Outside Electron (tests, `next dev` in a browser) there is no parentPort and no GitHub.
 */
import type { BrokerRequest, GitHubBroker } from '../github/broker'
import { GitHubError } from '../github/types'
import type { GitHubErrorKind } from '../github/types'
import type { GitHubWriterLike, WriteOutcome, WriteRequest, WriteStatus } from '../github/writeOps'

export const CHANNEL = 'gamegrid'

const OPS = {
  'github.isConfigured': (b: GitHubBroker) => b.isConfigured(),
  'github.accounts': (b: GitHubBroker) => b.accounts(),
  'github.signIn.start': (b: GitHubBroker, arg: unknown) => b.startSignIn(arg as string),
  'github.signIn.poll': (b: GitHubBroker, arg: unknown) => b.pollSignIn(arg as string),
  'github.signIn.cancel': (b: GitHubBroker, arg: unknown) => b.cancelSignIn(arg as string),
  'github.signOut': (b: GitHubBroker, arg: unknown) => b.signOut(arg as string),
  'github.request': (b: GitHubBroker, arg: unknown) => b.request(arg as BrokerRequest),
  // Writes: these three only. Approvals, grants and the rest are main's own (./githubWrites.ts).
  'github.write': async (_b: GitHubBroker, arg: unknown, w?: GitHubWriterLike): Promise<WriteOutcome> =>
    w ? w.write(arg as WriteRequest) : { kind: 'refused', reason: 'stopped' },
  'github.write.status': async (_b: GitHubBroker, arg: unknown, w?: GitHubWriterLike): Promise<WriteStatus> =>
    w ? w.status(arg as string) : { kind: 'unknown' },
  'github.write.ack': async (_b: GitHubBroker, arg: unknown, w?: GitHubWriterLike): Promise<void> => w?.ack(arg as string),
}
type Op = keyof typeof OPS

/** Main gives each fetch 30 s; one request can be refresh, GET, refresh, GET. */
const NETWORK_TIMEOUT_MS = 150_000
const LOCAL_TIMEOUT_MS = 10_000
const LOCAL: Op[] = ['github.isConfigured', 'github.signIn.cancel', 'github.signOut', 'github.write.ack']

export interface BrokerMessage {
  channel: typeof CHANNEL
  id: number
  op: Op
  arg?: unknown
}
export type BrokerReply = { channel: typeof CHANNEL; id: number } & ({ ok: true; result: unknown } | { ok: false; kind: GitHubErrorKind })

export const isBrokerMessage = (m: unknown): m is BrokerMessage => {
  const v = m as Partial<BrokerMessage> | null
  return !!v && v.channel === CHANNEL && typeof v.id === 'number' && typeof v.op === 'string' && Object.hasOwn(OPS, v.op)
}

/** Main-process side. Never throws, and a failure is only a kind. */
export async function handleBrokerMessage(broker: GitHubBroker, msg: BrokerMessage, writer?: GitHubWriterLike): Promise<BrokerReply> {
  const base = { channel: CHANNEL, id: msg.id } as const
  try {
    return { ...base, ok: true, result: await OPS[msg.op](broker, msg.arg, writer) }
  } catch (e) {
    return { ...base, ok: false, kind: e instanceof GitHubError ? e.kind : 'network' }
  }
}

export interface ParentPort {
  postMessage(message: unknown): void
  on(event: 'message', listener: (e: { data: unknown }) => void): void
}

export const parentPort = (): ParentPort | undefined => (process as unknown as { parentPort?: ParentPort }).parentPort

export const hasDesktopParent = (): boolean => Boolean(parentPort())

/** Server side. */
export function createIpcBroker(port: ParentPort | undefined = parentPort()): GitHubBroker & GitHubWriterLike {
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
      const timer = setTimeout(
        () => {
          waiting.delete(id)
          reject(new GitHubError('network'))
        },
        LOCAL.includes(op) ? LOCAL_TIMEOUT_MS : NETWORK_TIMEOUT_MS,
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
    // Once a write is posted, no failure here says whether it was sent (Czar A6): never 'network',
    // which would be retried.
    write: (r) => call<WriteOutcome>('github.write', r).catch((): WriteOutcome => ({ kind: 'unknown_outcome' })),
    status: (key) => call('github.write.status', key),
    ack: (key) => call('github.write.ack', key),
  }
}
