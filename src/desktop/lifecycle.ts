/**
 * The words the Electron main process and its server share for quitting. They travel only on the
 * utilityProcess's own channel: no page and nothing on the network can send them. No imports, so
 * that both bundles can use this file.
 */
export const SHUTDOWN_MESSAGE = { channel: 'gamegrid-lifecycle', op: 'shutdown' } as const

export const isShutdownMessage = (m: unknown): boolean => {
  const v = m as { channel?: unknown; op?: unknown } | null
  return !!v && v.channel === SHUTDOWN_MESSAGE.channel && v.op === SHUTDOWN_MESSAGE.op
}

export const SERVER_READY_MESSAGE = { channel: 'gamegrid-lifecycle', op: 'ready' } as const

export const isServerReadyMessage = (m: unknown): boolean => {
  const v = m as { channel?: unknown; op?: unknown } | null
  return !!v && v.channel === SERVER_READY_MESSAGE.channel && v.op === SERVER_READY_MESSAGE.op
}

export const SERVER_LISTENING_MESSAGE = { channel: 'gamegrid-lifecycle', op: 'listening' } as const

export const isServerListeningMessage = (m: unknown): boolean => {
  const v = m as { channel?: unknown; op?: unknown } | null
  return !!v && v.channel === SERVER_LISTENING_MESSAGE.channel && v.op === SERVER_LISTENING_MESSAGE.op
}

/** How long the server may take to finish its writes and close the database. */
export const SERVER_DRAIN_MS = 5000
/** How long the main process waits for the server to exit: a little more, so the server's own limit comes first. */
export const SERVER_STOP_MS = SERVER_DRAIN_MS + 1500
