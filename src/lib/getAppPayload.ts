/**
 * Process-wide Payload cache on `globalThis` using dynamic imports so Next.js/Turbopack RSC
 * routes reuse an already-booted instance instead of loading a duplicate 2.9 MB SSR copy of
 * Payload and payload.config.
 */
import type { Payload } from 'payload'

const G = globalThis as unknown as {
  __ggPayload?: Payload
  __ggPayloadPromise?: Promise<Payload>
}

export async function getAppPayload(): Promise<Payload> {
  if (G.__ggPayload) return G.__ggPayload
  if (G.__ggPayloadPromise) return G.__ggPayloadPromise
  const pending = (async () => {
    const { bootPayload } = await import('./payloadBoot')
    const payload = await bootPayload()
    G.__ggPayload = payload
    return payload
  })()
  G.__ggPayloadPromise = pending
  try {
    return await pending
  } catch (err) {
    if (G.__ggPayloadPromise === pending) G.__ggPayloadPromise = undefined
    throw err
  }
}
