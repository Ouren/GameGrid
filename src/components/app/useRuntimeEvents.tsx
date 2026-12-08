'use client'

import { useEffect, useRef, useSyncExternalStore } from 'react'

export type RuntimeEventName = 'fileAdded' | 'fileChanged' | 'fileRemoved' | 'fileMoved' | 'analysisDone' | 'sourceStatus'

export interface RuntimeEvent {
  name: RuntimeEventName | 'reconnected'
  /** Parsed JSON data. `overflow: true` (after a big scan, with a `count`) means "refetch your list". */
  data: { sourceId?: string | number; fileId?: string | number; overflow?: boolean; count?: number; phase?: string; state?: string } | null
}

const NAMES: RuntimeEventName[] = ['fileAdded', 'fileChanged', 'fileRemoved', 'fileMoved', 'analysisDone', 'sourceStatus']

/** First wait before reconnecting after the stream fails; it doubles on each failure in a row, up to the cap. */
export const RECONNECT_BASE_MS = 1000
export const RECONNECT_MAX_MS = 30_000

type Handler = (e: RuntimeEvent) => void

// One shared stream per page: File IO allows only 16 open streams (a 17th gets a 503), and every status row and the
// file browser would otherwise open its own.
let source: EventSource | null = null
let retry: ReturnType<typeof setTimeout> | null = null
let failures = 0
/** The stream failed since the last open: the next open emits `reconnected`, because events were missed. */
let missed = false
let connected = false
const handlers = new Set<Handler>()
const watchers = new Set<() => void>()

function emit(e: RuntimeEvent) {
  for (const h of [...handlers]) h(e)
}

function setConnected(next: boolean) {
  if (connected === next) return
  connected = next
  for (const w of [...watchers]) w()
}

function reconnectDelay(failuresInARow: number): number {
  return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.max(0, failuresInARow - 1))
}

function connect() {
  retry = null
  const es = new EventSource('/runtime/events')
  source = es
  es.onopen = () => {
    if (source !== es) return
    failures = 0
    setConnected(true)
    if (missed) {
      missed = false
      emit({ name: 'reconnected', data: {} })
    }
  }
  // A refused stream (503 when too many are open) closes for good, and a dropped one retries at the browser's own
  // pace: close it either way and try again on a capped, growing delay.
  es.onerror = () => {
    if (source !== es) return
    es.close()
    source = null
    missed = true
    failures += 1
    setConnected(false)
    if (handlers.size > 0 && !retry) retry = setTimeout(connect, reconnectDelay(failures))
  }
  for (const name of NAMES) {
    es.addEventListener(name, (ev) => {
      let data: RuntimeEvent['data'] = null
      try {
        data = JSON.parse((ev as MessageEvent<string>).data) as RuntimeEvent['data']
      } catch {
        /* ignore a malformed event */
      }
      emit({ name, data })
    })
  }
}

function teardown() {
  if (retry) clearTimeout(retry)
  retry = null
  source?.close()
  source = null
  failures = 0
  missed = false
  setConnected(false)
}

function subscribe(h: Handler): () => void {
  if (typeof EventSource === 'undefined') return () => undefined
  handlers.add(h)
  if (!source && !retry) connect()
  return () => {
    handlers.delete(h)
    if (handlers.size === 0) teardown()
  }
}

function watchConnected(onChange: () => void): () => void {
  watchers.add(onChange)
  // Asking for the state keeps the stream open, as a handler does (a fresh function, so each watcher counts once).
  const unsubscribe = subscribe(() => undefined)
  return () => {
    watchers.delete(onChange)
    unsubscribe()
  }
}

/**
 * Subscribes to File IO's GET /runtime/events (server-sent events). The stream has no replay, so
 * after a reconnect the handler gets a `reconnected` event and should refetch.
 */
export function useRuntimeEvents(handler: Handler): void {
  const ref = useRef(handler)
  useEffect(() => {
    ref.current = handler
  })
  useEffect(() => subscribe((e) => ref.current(e)), [])
}

/** Whether the shared event stream is open now. False while it connects, after it fails, and on the server. */
export function useRuntimeStreamConnected(): boolean {
  return useSyncExternalStore(
    watchConnected,
    () => connected,
    () => false,
  )
}
