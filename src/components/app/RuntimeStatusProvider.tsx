'use client'

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { useRuntimeEvents, useRuntimeStreamConnected, type RuntimeEvent } from './useRuntimeEvents'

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
  revision?: number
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

const PHASES = new Set(['idle', 'scanning', 'analyzing'])
const COUNTS = ['pendingAnalysis', 'filesSeen', 'analysisDone', 'analysisTotal', 'revision'] as const

/**
 * A `sourceStatus` event applied to the list in place: its state, phase and counts, nothing else (the last scan's
 * report, with its unreadable folders, only comes from GET /runtime/status). `read` says the event needs that read
 * too: an unknown source, a change of state (offline, error, back to watching) or a scan or analysis that finished.
 * Returns the list unchanged (same array) when the event says nothing new.
 */
export function applySourceStatusEvent(sources: SourceStatus[], data: RuntimeEvent['data']): { sources: SourceStatus[]; read: boolean } {
  if (!data || data.sourceId === undefined) return { sources, read: true }
  const at = sources.findIndex((x) => String(x.id) === String(data.sourceId))
  if (at < 0) return { sources, read: true }
  const before = sources[at]!
  const next: SourceStatus = { ...before }
  if (typeof data.state === 'string') next.state = data.state
  if (typeof data.phase === 'string' && PHASES.has(data.phase)) next.phase = data.phase as SourceStatus['phase']
  for (const k of COUNTS) {
    const v = data[k]
    if (typeof v === 'number' && Number.isFinite(v)) next[k] = v
  }
  if (data.filesTotal === null || (typeof data.filesTotal === 'number' && Number.isFinite(data.filesTotal))) next.filesTotal = data.filesTotal
  const settled = (before.phase ?? 'idle') !== 'idle' && (next.phase ?? 'idle') === 'idle'
  const read = next.state !== before.state || settled || (next.revision !== undefined && next.revision !== before.revision)
  const same = (Object.keys(next) as (keyof SourceStatus)[]).every((k) => next[k] === before[k])
  if (same) return { sources, read }
  const copy = sources.slice()
  copy[at] = next
  return { sources: copy, read }
}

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
  /** The list as last set, for events that arrive between renders. */
  const latest = useRef<SourceStatus[]>([])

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
          latest.current = Array.isArray(body.sources) ? body.sources : []
          setSources(latest.current)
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

  // A status event moves the rows at once; the full read follows only when the event says it is due.
  useRuntimeEvents((e) => {
    if (!enabled) return
    if (e.name === 'reconnected') return void refresh()
    if (e.name !== 'sourceStatus') return
    const out = applySourceStatusEvent(latest.current, e.data)
    if (out.sources !== latest.current) {
      latest.current = out.sources
      setSources(out.sources)
    }
    if (out.read) void refresh()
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

/** Reads the shared /runtime/status store when present, or null outside RuntimeStatusProvider. */
export function useOptionalRuntimeStatus(): RuntimeStatusStore | null {
  return useContext(Ctx)
}

/** One source's status from the shared store; without a provider above, the caller reads its own. */
export function useRuntimeSourceStatus(sourceId: string): { status: SourceStatus | null; reached: boolean; refresh: () => Promise<void> } {
  const shared = useContext(Ctx)
  const own = useStatusStore(shared === null)
  const store = shared ?? own
  const status = useMemo(() => store.sources.find((x) => String(x.id) === sourceId) ?? null, [store.sources, sourceId])
  return { status, reached: store.reached, refresh: store.refresh }
}
