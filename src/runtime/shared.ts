/**
 * Process-wide singletons. Next.js can load this module once per bundle (the Payload init and each
 * route handler), so state lives on globalThis rather than in module variables.
 */
import type { Payload } from 'payload'

import { createFileAccess, localAdapter } from '../storage'
import type { FileAccess } from '../storage'

interface Shared {
  __ggFileAccess?: FileAccess
}
const G = globalThis as unknown as Shared

/** One FileAccess (and so one set of cached mounts) for the whole server. */
export function sharedFileAccess(payload: Payload): FileAccess {
  return (G.__ggFileAccess ??= createFileAccess({ payload, adapter: localAdapter }))
}

/** Drops cached mounts, e.g. after a folder source's paths changed. They remount on next use. */
export async function resetSharedFileAccess(): Promise<void> {
  const a = G.__ggFileAccess
  G.__ggFileAccess = undefined
  await a?.close().catch(() => undefined)
}
