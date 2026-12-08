/**
 * The /runtime/events stream (backlog B7): server-sent events built from the runtime event bus.
 *
 * - Throttled: events are batched and flushed every `flushMs`; `sourceStatus` keeps only the latest
 *   per source; a burst of file events of one kind for one source becomes one summary event.
 * - Heartbeats: a ": ping" comment every `heartbeatMs` keeps proxies and the client honest.
 * - Cleanup: the subscription, timers and controller are released when the client disconnects,
 *   when the stream is cancelled, or when a slow client stops reading (it reconnects and refetches).
 * - Payloads hold ids, counts and root-relative paths only (see events.ts); a source's unreadable folders are never
 *   sent here (GET /runtime/status has them). A burst of `taskSync` for one project becomes one event.
 */
import { sourceStatusEventData, subscribeRuntimeEvents, runtimeSubscriberCount } from './events'
import type { RuntimeEvent } from './events'
import { getRuntimeStatus } from './state'

export const MAX_SUBSCRIBERS = 16
const MAX_PER_KIND_PER_FLUSH = 200

export interface SseOptions {
  flushMs?: number
  heartbeatMs?: number
}

const HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  'X-Accel-Buffering': 'no',
  'X-Content-Type-Options': 'nosniff',
}

export function eventStreamResponse(req: Request, opts: SseOptions = {}): Response {
  if (runtimeSubscriberCount() >= MAX_SUBSCRIBERS) {
    return Response.json({ error: 'too many open event streams' }, { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '5' } })
  }
  const flushMs = opts.flushMs ?? 250
  const heartbeatMs = opts.heartbeatMs ?? 15000
  const enc = new TextEncoder()

  let unsubscribe: (() => void) | undefined
  let flushTimer: NodeJS.Timeout | undefined
  let beatTimer: NodeJS.Timeout | undefined
  let closed = false
  let ctrl: ReadableStreamDefaultController<Uint8Array> | undefined

  const statusLatest = new Map<string, RuntimeEvent>()
  let queue: RuntimeEvent[] = []

  const frame = (name: string, data: unknown) => enc.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)

  const close = () => {
    if (closed) return
    closed = true
    unsubscribe?.()
    if (flushTimer) clearInterval(flushTimer)
    if (beatTimer) clearInterval(beatTimer)
    req.signal?.removeEventListener('abort', close)
    try {
      ctrl?.close()
    } catch {
      // already closed by the client
    }
  }

  const send = (chunk: Uint8Array): boolean => {
    if (closed || !ctrl) return false
    // A client that stopped reading must not make the server buffer without limit.
    if ((ctrl.desiredSize ?? 1) <= 0) {
      close()
      return false
    }
    try {
      ctrl.enqueue(chunk)
      return true
    } catch {
      close()
      return false
    }
  }

  const flush = () => {
    if (closed) return
    const statuses = [...statusLatest.values()]
    statusLatest.clear()
    const batch = queue
    queue = []
    const perKind = new Map<string, RuntimeEvent[]>()
    for (const e of batch) {
      const k = `${e.name}|${e.data.sourceId}`
      ;(perKind.get(k) ?? perKind.set(k, []).get(k)!).push(e)
    }
    for (const events of perKind.values()) {
      if (events.length > MAX_PER_KIND_PER_FLUSH) {
        const { name, data } = events[0]
        if (!send(frame(name, { sourceId: data.sourceId, overflow: true, count: events.length }))) return
      } else {
        for (const e of events) if (!send(frame(e.name, e.data))) return
      }
    }
    for (const e of statuses) if (!send(frame(e.name, e.data))) return
  }

  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        ctrl = controller
        controller.enqueue(enc.encode('retry: 3000\n\n: connected\n\n'))
        // Tell a new client where every source stands right now.
        for (const s of getRuntimeStatus().sources) {
          controller.enqueue(frame('sourceStatus', sourceStatusEventData(s.id, s)))
        }
        unsubscribe = subscribeRuntimeEvents((e) => {
          if (closed) return
          // Status-like events keep only the latest: per source, for the queue, and per project for task sync.
          if (e.name === 'sourceStatus' || e.name === 'queueStatus') statusLatest.set(`${e.name}|${e.data.sourceId}`, e)
          else if (e.name === 'taskSync') statusLatest.set(`taskSync|${String(e.data.projectId)}`, e)
          else queue.push(e)
        })
        flushTimer = setInterval(flush, flushMs)
        beatTimer = setInterval(() => void send(enc.encode(': ping\n\n')), heartbeatMs)
        flushTimer.unref?.()
        beatTimer.unref?.()
        if (req.signal?.aborted) close()
        else req.signal?.addEventListener('abort', close)
      },
      cancel() {
        close()
      },
    },
    { highWaterMark: 64 },
  )
  return new Response(stream, { status: 200, headers: HEADERS })
}
