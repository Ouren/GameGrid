'use server'

import { setDebugLogging } from '@/runtime/logs'

/** Tells the server's logger about the debug switch as soon as it is flipped, without waiting for a page render. */
export async function applyDebugLogging(on: boolean): Promise<void> {
  setDebugLogging(on === true)
}
