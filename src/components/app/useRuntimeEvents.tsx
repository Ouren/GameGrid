'use client'

import { useEffect, useRef } from 'react'

export type RuntimeEventName = 'fileAdded' | 'fileChanged' | 'fileRemoved' | 'fileMoved' | 'analysisDone' | 'sourceStatus'

export interface RuntimeEvent {
  name: RuntimeEventName | 'reconnected'
  /** Parsed JSON data. `overflow: true` (after a big scan, with a `count`) means "refetch your list". */
  data: { sourceId?: string | number; fileId?: string | number; overflow?: boolean; count?: number; phase?: string; state?: string } | null
}

const NAMES: RuntimeEventName[] = ['fileAdded', 'fileChanged', 'fileRemoved', 'fileMoved', 'analysisDone', 'sourceStatus']

type Handler = (e: RuntimeEvent) => void

// One shared stream per page: File IO allows only 16 open streams, and every status badge and the file
// browser would otherwise open its own.
let source: EventSource | null = null
let opened = false
const handlers = new Set<Handler>()

function emit(e: RuntimeEvent) {
  for (const h of [...handlers]) h(e)
}

function connect() {
  const es = new EventSource('/runtime/events')
  source = es
  opened = false
  es.onopen = () => {
    if (opened) emit({ name: 'reconnected', data: null })
    opened = true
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

function subscribe(h: Handler): () => void {
  if (typeof EventSource === 'undefined') return () => undefined
  handlers.add(h)
  if (!source) connect()
  return () => {
    handlers.delete(h)
    if (handlers.size === 0 && source) {
      source.close()
      source = null
    }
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
