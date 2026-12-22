'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef } from 'react'

import { AUDIT_API } from './auditView'
import { auditSignature, POLL_MS, scanSignature, wantsRefresh, type AuditStatus, type ScanStatus } from './overviewSignature'
import { useRuntimeEvents } from './useRuntimeEvents'

type Asked = { state: string; at: number }

/**
 * The Overview's numbers are counted on the server. This asks it to count again when the scan state differs from the
 * one they were counted at (`seen`). The state is compared, not only events: the event stream has no replay, so a
 * scan that finishes before the page is listening would otherwise leave the old numbers on screen.
 * `audits` is given only while a run can arrive or finish by itself: audits set to run after each scan finish after
 * the scan has reported.
 */
export function OverviewRefresh({ seen, audits }: { seen: string; audits?: { projectId: number; seen: string } }) {
  const router = useRouter()
  const shown = useRef({ scan: seen, audits })
  const asked = useRef<{ scan: Asked | null; audits: Asked | null }>({ scan: null, audits: null })
  useEffect(() => {
    shown.current = { scan: seen, audits }
  }, [seen, audits])
  // New numbers arrived: whatever differs from them is new again.
  useEffect(() => {
    asked.current.scan = null
  }, [seen])
  useEffect(() => {
    asked.current.audits = null
  }, [audits?.seen])

  const inflight = useRef(false)
  const pendingEvent = useRef<ReturnType<typeof setTimeout> | null>(null)
  const check = useCallback(async () => {
    if (inflight.current) return
    inflight.current = true
    try {
      const read = async (url: string): Promise<unknown> => {
        const res = await fetch(url, { cache: 'no-store' })
        return res.ok ? res.json() : null
      }
      const ask = (kind: 'scan' | 'audits', current: string, onScreen: string) => {
        const now = Date.now()
        if (!wantsRefresh(current, onScreen, asked.current[kind], now)) return
        asked.current[kind] = { state: current, at: now }
        router.refresh()
      }
      const status = (await read('/runtime/status')) as { sources?: ScanStatus[] } | null
      if (status?.sources) ask('scan', scanSignature(status.sources), shown.current.scan)
      const watched = shown.current.audits
      if (!watched) return
      const list = (await read(`${AUDIT_API}?project=${watched.projectId}`)) as { audits?: AuditStatus[] } | null
      if (list?.audits) ask('audits', auditSignature(list.audits), watched.seen)
    } catch {
      // The row's own status says that the server cannot be read; the next check tries again.
    } finally {
      inflight.current = false
    }
  }, [router])

  useEffect(() => {
    const first = setTimeout(() => void check(), 350)
    const t = setInterval(() => void check(), POLL_MS)
    return () => {
      clearTimeout(first)
      clearInterval(t)
      if (pendingEvent.current) clearTimeout(pendingEvent.current)
    }
  }, [check])

  useRuntimeEvents((e) => {
    if (e.name !== 'sourceStatus' && e.name !== 'reconnected') return
    if (pendingEvent.current) clearTimeout(pendingEvent.current)
    pendingEvent.current = setTimeout(() => {
      pendingEvent.current = null
      void check()
    }, 300)
  })
  return null
}
