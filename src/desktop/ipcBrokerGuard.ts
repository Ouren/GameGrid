/**
 * Zero-dependency type guard and channel constant for GitHub IPC broker messages so Electron's
 * startup main bundle does not need to eagerly load src/github or zod before a message arrives.
 */
export const BROKER_CHANNEL = 'gamegrid'

export type BrokerOp =
  | 'github.isConfigured'
  | 'github.accounts'
  | 'github.signIn.start'
  | 'github.signIn.poll'
  | 'github.signIn.cancel'
  | 'github.signOut'
  | 'github.request'
  | 'github.avatar'
  | 'github.write'
  | 'github.grant.request'
  | 'github.grant.revoke'
  | 'github.grant.state'
  | 'github.abandon'

const BROKER_OPS = new Set<string>([
  'github.isConfigured',
  'github.accounts',
  'github.signIn.start',
  'github.signIn.poll',
  'github.signIn.cancel',
  'github.signOut',
  'github.request',
  'github.avatar',
  'github.write',
  'github.grant.request',
  'github.grant.revoke',
  'github.grant.state',
  'github.abandon',
])

export interface BrokerMessageGuardShape {
  channel: typeof BROKER_CHANNEL
  id: number
  op: BrokerOp
  arg?: unknown
}

export const isBrokerMessage = (m: unknown): m is BrokerMessageGuardShape => {
  const v = m as { channel?: unknown; id?: unknown; op?: unknown } | null
  return !!v && v.channel === BROKER_CHANNEL && typeof v.id === 'number' && typeof v.op === 'string' && BROKER_OPS.has(v.op)
}
