/**
 * Bytes from an app route, never more than `maxBytes`: the cap is enforced on the response itself,
 * both on the length it declares and on what actually arrives. The result has a buffer of its own,
 * so it can be moved into a worker.
 */
export async function fetchCapped(url: string, maxBytes: number, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetchImpl(url, { signal })
  const refuse = async (why: string): Promise<never> => {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(why)
  }
  if (!response.ok) return refuse(`the request failed (${response.status})`)
  if (Number(response.headers.get('content-length') ?? 0) > maxBytes) return refuse('the file is too large')

  const reader = response.body?.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new Error('the file is too large')
    }
    parts.push(value)
  }
  signal.throwIfAborted()
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}
