'use client'

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { useRuntimeEvents, useRuntimeStreamConnected } from './useRuntimeEvents'

/** One source as File IO's GET /runtime/status reports it. */
export interface SourceStatus {
  id: string | number
  state: string
  phase?: 'idle' | 'scanning' | 'analyzing'
  pendingAnalysis: number
  filesSeen?: number
  filesTotal?: number | null
  analysisDone?: number
  analysisTotal?: number
  lastReconcile?: {
    unreadableFolders?: string[]
    unreadableTotal?: number
  }
}

export interface RuntimeStatusStore {
  sources: SourceStatus[]
  /** False after the last read of /runtime/status failed. */
  reached: boolean
  refresh: () => Promise<void>
}

/** How often /runtime/status is read while something is moving or the event stream is down. */
export const STATUS_POLL_MS = 3000

/** A source that is scanning, analyzing or not healthy changes without always telling the stream: keep reading it. */
export function needsWatching(s: SourceStatus): boolean {
  return s.phase === 'scanning' || s.phase === 'analyzing' || s.state === 'starting' || s.state === 'offline' || s.state === 'error'
}

const Ctx = createContext<RuntimeStatusStore | null>(null)

/**
 * The status store. `enabled: false` makes it inert (no reads, no timers), so a row can call it unconditionally
 * and use it only when no provider is above it.
 */
function useStatusStore(enabled: boolean): RuntimeStatusStore {
  const [sources, setSources] = useState<SourceStatus[]>([])
  const [reached, setReached] = useState(true)
  const connected = useRuntimeStreamConnected()
  const inflight = useRef<Promise<void> | null>(null)
  const again = useRef(false)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // Many asks while a read is out share it, plus one more read afterwards so nothing asked mid-read is lost.
  const refresh = useCallback((): Promise<void> => {
    if (inflight.current) {
      again.current = true
      return inflight.current
    }
    const run = async (): Promise<void> => {
      do {
        again.current = false
        try {
          const res = await fetch('/runtime/status', { cache: 'no-store' })
          if (!res.ok) throw new Error('status')
          const body = (await res.json()) as { sources?: SourceStatus[] }
          if (!alive.current) return
          setSources(Array.isArray(body.sources) ? body.sources : [])
          setReached(true)
        } catch {
          if (alive.current) setReached(false)
        }
      } while (again.current && alive.current)
    }
    const p = run().finally(() => {
      inflight.current = null
    })
    inflight.current = p
    return p
  }, [])

  useEffect(() => {
    if (!enabled) return
    const first = setTimeout(() => void refresh(), 0)
    return () => clearTimeout(first)
  }, [enabled, refresh])

  useRuntimeEvents((e) => {
    if (enabled && (e.name === 'sourceStatus' || e.name === 'reconnected')) void refresh()
  })

  // A quiet page with the stream open reads nothing on a timer: events say when to read.
  const poll = enabled && (!connected || !reached || sources.some(needsWatching))
  useEffect(() => {
    if (!poll) return
    const t = setInterval(() => void refresh(), STATUS_POLL_MS)
    return () => clearInterval(t)
  }, [poll, refresh])

  return useMemo(() => ({ sources, reached, refresh }), [sources, reached, refresh])
}

/** One shared /runtime/status store for the app, so every status row reads the same answer. */
export function RuntimeStatusProvider({ children }: { children: React.ReactNode }) {
  const store = useStatusStore(true)
  return <Ctx.Provider value={store}>{children}</Ctx.Provider>
}

/** One source's status from the shared store; without a provider above, the caller reads its own. */
export function useRuntimeSourceStatus(sourceId: string): { status: SourceStatus | null; reached: boolean; refresh: () => Promise<void> } {
  const shared = useContext(Ctx)
  const own = useStatusStore(shared === null)
  const store = shared ?? own
  const status = useMemo(() => store.sources.find((x) => String(x.id) === sourceId) ?? null, [store.sources, sourceId])
  return { status, reached: store.reached, refresh: store.refresh }
}
