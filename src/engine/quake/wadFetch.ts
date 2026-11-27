/**
 * Ranged reads of a WAD from the app's raw route (docs/engines/quake.md §2.5, "Reading large WADs").
 * Browser-safe: `fetch` only, and it can be replaced. Every answer must be a 206 whose Content-Range
 * is exactly the range asked for, with exactly that many bytes; the ETag and the file size must stay
 * what the first answer said. Requests and bytes are capped for one preview, and each is charged
 * before it is made.
 */
import { PALETTE_LMP_BYTES, parsePaletteLmp, type QuakePalette } from './palette'
import type { ByteRange } from './pixels'

export const WAD_READ_LIMITS = {
  /** Miptex headers read of one WAD (§2.5). */
  headersPerWad: 8192,
  /**
   * Requests of one preview, over all WADs and the palette. A texture costs at most two reads of its
   * own (its header, its pixels), so 2,000 textures that lie far apart still fit. On loopback this
   * many requests take seconds, not minutes.
   */
  requests: 4096,
  /**
   * Bytes asked for in one preview. The decoded budget (256 MiB of RGBA) can use at most 64 MiB of
   * mip 0 indices; the other half is for directories (2 MiB at most each), headers, palettes and the
   * bytes between joined reads.
   */
  bytes: 128 * 1024 * 1024,
  /**
   * Two reads this close are made as one. It holds the three smaller mips, the palette and the next
   * header of a texture of up to about 256 x 256, so a tightly packed WAD takes few requests.
   */
  coalesceGap: 32 * 1024,
  /**
   * No joined read is longer. A single needed read is never cut: the longest is the pixels of the
   * largest texture (4 MiB), and a full directory is 2 MiB.
   */
  requestBytes: 4 * 1024 * 1024,
  /** Requests in flight at once. */
  concurrency: 4,
  /**
   * Textures whose headers, then pixels, are read together. Reading all headers first would let a
   * request cap fall before the first picture.
   */
  batch: 256,
  /** Time for all WAD reading of one preview; the map worker's watchdog (90 s) is well above it. */
  totalMs: 30_000,
} as const

/** Each can only lower its cap. */
export interface WadLimits {
  headersPerWad?: number
  requests?: number
  bytes?: number
  coalesceGap?: number
  requestBytes?: number
  concurrency?: number
  batch?: number
}

export const loweredLimit = (value: number | undefined, cap: number): number => (value === undefined ? cap : value >= 0 ? Math.min(value, cap) : 0)

/** The requests and bytes that one preview has asked for. */
export class WadReadBudget {
  readonly maxRequests: number
  readonly maxBytes: number
  requests = 0
  bytes = 0

  constructor(limits: Pick<WadLimits, 'requests' | 'bytes'> = {}) {
    this.maxRequests = loweredLimit(limits.requests, WAD_READ_LIMITS.requests)
    this.maxBytes = loweredLimit(limits.bytes, WAD_READ_LIMITS.bytes)
  }

  /** Charges one request of `bytes` if both fit, else charges nothing. */
  take(bytes: number): boolean {
    if (this.requests >= this.maxRequests || !(bytes >= 0) || bytes > this.maxBytes - this.bytes) return false
    this.requests++
    this.bytes += bytes
    return true
  }
}

/** Why a file is given up: 'changed' when it is no longer what the first answer was about. */
export class WadReadError extends Error {
  override name = 'WadReadError'
  constructor(readonly kind: 'failed' | 'changed') {
    // Our own words only: nothing from a response or an error of the network.
    super(kind === 'changed' ? 'the file changed while it was read' : 'the file could not be read')
  }
}

export interface ContentRange {
  start: number
  end: number
  total: number
}

export function contentRangeOf(value: string | null): ContentRange | null {
  const found = value === null ? null : /^bytes (\d{1,15})-(\d{1,15})\/(\d{1,15})$/.exec(value)
  if (!found) return null
  const [start, end, total] = [Number(found[1]), Number(found[2]), Number(found[3])]
  return start <= end && end < total ? { start, end, total } : null
}

export interface JoinedRange extends ByteRange {
  /** Which of the given ranges lie in this one. */
  members: number[]
}

/** Joins ranges that overlap or lie within `gap` bytes, up to `maxBytes`; none is split or cut. */
export function coalesceRanges(ranges: readonly ByteRange[], gap: number, maxBytes: number): JoinedRange[] {
  const order = ranges.map((_, i) => i).sort((a, b) => ranges[a]!.offset - ranges[b]!.offset || a - b)
  const out: JoinedRange[] = []
  let current: JoinedRange | undefined
  for (const i of order) {
    const { offset, length } = ranges[i]!
    if (current) {
      const end = current.offset + current.length
      const joined = Math.max(end, offset + length) - current.offset
      if (offset + length <= end || (offset - end <= gap && joined <= maxBytes)) {
        current.length = joined
        current.members.push(i)
        continue
      }
    }
    out.push((current = { offset, length, members: [i] }))
  }
  return out
}

/** `work`, or a rejection as soon as `signal` aborts, whatever the work itself makes of the signal. */
function until<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Error('stopped'))
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

const drop = (response: Response) => void response.body?.cancel().catch(() => undefined)

/** The body, which must be exactly `length` bytes. Never holds more than that. */
async function exactBody(response: Response, length: number, signal: AbortSignal): Promise<Uint8Array> {
  const reader = response.body?.getReader()
  const out = new Uint8Array(length)
  let filled = 0
  try {
    while (reader) {
      const { done, value } = await until(reader.read(), signal)
      if (done) break
      if (value.length > length - filled) throw new WadReadError('failed')
      out.set(value, filled)
      filled += value.length
    }
  } catch (e) {
    void reader?.cancel().catch(() => undefined)
    throw e
  }
  if (filled !== length) throw new WadReadError('failed')
  return out
}

export interface FetchContext {
  fetchImpl: typeof fetch
  /** The time limit, and the preview going away. */
  signal: AbortSignal
  budget: WadReadBudget
  limits: WadLimits
}

export interface RangedResult {
  /** One per range asked for; null when it was not read. */
  data: (Uint8Array | null)[]
  /** Why some are null: a cap, or the time. */
  stopped: 'limit' | 'time' | null
}

export interface RangedFile {
  /** The file's size, as every answer so far has said it. 0 before the first. */
  size(): number
  /** Rejects with a WadReadError when the file must be given up. Ranges lie inside the file. */
  read(ranges: readonly ByteRange[]): Promise<RangedResult>
}

export function rangedFile(url: string, context: FetchContext): RangedFile {
  const { fetchImpl, budget, limits } = context
  let identity: { etag: string | null; size: number } | null = null
  /** What has arrived, so that a read inside it asks for nothing again. */
  const held: { offset: number; bytes: Uint8Array }[] = []

  const request = async (offset: number, length: number, signal: AbortSignal): Promise<Uint8Array> => {
    // Past the browser's cache: a kept range could be from an older file.
    const response = await until(fetchImpl(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` }, cache: 'no-store', signal }), signal)
    const range = response.status === 206 ? contentRangeOf(response.headers.get('content-range')) : null
    const etag = response.headers.get('etag')
    if (!range) {
      drop(response)
      throw new WadReadError('failed')
    }
    if (identity && (etag !== identity.etag || range.total !== identity.size)) {
      drop(response)
      throw new WadReadError('changed')
    }
    if (range.start !== offset || range.end !== offset + length - 1) {
      drop(response)
      throw new WadReadError('failed')
    }
    identity ??= { etag, size: range.total }
    return exactBody(response, length, signal)
  }

  return {
    size: () => identity?.size ?? 0,
    async read(ranges) {
      const data: (Uint8Array | null)[] = new Array<Uint8Array | null>(ranges.length).fill(null)
      const wanted: number[] = []
      ranges.forEach(({ offset, length }, i) => {
        const chunk = held.find((c) => offset >= c.offset && offset + length <= c.offset + c.bytes.length)
        if (chunk) data[i] = chunk.bytes.subarray(offset - chunk.offset, offset - chunk.offset + length)
        else wanted.push(i)
      })
      const joined = coalesceRanges(
        wanted.map((i) => ranges[i]!),
        loweredLimit(limits.coalesceGap, WAD_READ_LIMITS.coalesceGap),
        loweredLimit(limits.requestBytes, WAD_READ_LIMITS.requestBytes),
      )

      // Ends the other requests of this batch as soon as one gives the file up.
      const given = new AbortController()
      const signal = AbortSignal.any([context.signal, given.signal])
      let failure: WadReadError | null = null
      let capped = false
      let next = 0
      const worker = async () => {
        while (next < joined.length && !capped && !signal.aborted) {
          const chunk = joined[next++]!
          if (!budget.take(chunk.length)) {
            capped = true
            return
          }
          try {
            const bytes = await request(chunk.offset, chunk.length, signal)
            held.push({ offset: chunk.offset, bytes })
            for (const member of chunk.members) {
              const i = wanted[member]!
              const start = ranges[i]!.offset - chunk.offset
              data[i] = bytes.subarray(start, start + ranges[i]!.length)
            }
          } catch (e) {
            if (signal.aborted) return
            failure = e instanceof WadReadError ? e : new WadReadError('failed')
            given.abort()
          }
        }
      }
      const lanes = Math.max(1, loweredLimit(limits.concurrency, WAD_READ_LIMITS.concurrency))
      await Promise.all(Array.from({ length: Math.min(lanes, joined.length) }, worker))
      if (failure) throw failure
      const missing = data.includes(null)
      return { data, stopped: !missing ? null : context.signal.aborted ? 'time' : 'limit' }
    },
  }
}

/** The user's palette file, read whole: null unless it is exactly 768 bytes. Never rejects. */
export async function fetchPalette(url: string, context: FetchContext): Promise<QuakePalette | null> {
  const { fetchImpl, signal, budget } = context
  try {
    if (!budget.take(PALETTE_LMP_BYTES)) return null
    const response = await until(fetchImpl(url, { cache: 'no-store', signal }), signal)
    if (response.status !== 200) {
      drop(response)
      return null
    }
    return parsePaletteLmp(await exactBody(response, PALETTE_LMP_BYTES, signal))
  } catch {
    return null
  }
}
