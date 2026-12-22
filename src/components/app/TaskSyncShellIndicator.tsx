'use client'

import { Text } from '@mantine/core'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'

import { GameIcon } from './GameIcon'
import { onProjectsChange } from './projectView'
import { useRuntimeEvents } from './useRuntimeEvents'

export interface ShellSyncSummary {
  unsent: number
  conflict: number
  remoteMissing: number
  pendingCreate: number
  queuedResend: number
  importable?: number
  connectionAttention?: 'needs-signin' | 'paused' | 'error'
}

export interface ShellSyncLine {
  key: 'attention' | 'unsent' | 'conflict' | 'pending-create' | 'importable' | 'queued-resend'
  text: string
  /** The task list or setup section for these items; none for queued Sends, which have no filter of their own. */
  href?: string
}

const tasksWhere = (clause: string) => `/tasks?c=${encodeURIComponent(clause)}`
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * What the sidebar says about the project's linked tasks: only what needs a person (unsent changes,
 * conflicts, creates and Sends still waiting), each pointing at the tasks it counts. Nothing when all is in step.
 */
export function shellSyncLines(s: ShellSyncSummary | null): ShellSyncLine[] {
  if (!s) return []
  const out: ShellSyncLine[] = []
  if (s.connectionAttention) {
    out.push({
      key: 'attention',
      text: s.connectionAttention === 'needs-signin' ? 'GitHub sign-in needed for issue sync' : 'GitHub issue sync needs attention',
      href: '/settings#h-gh',
    })
  }
  if (s.conflict > 0) out.push({ key: 'conflict', text: count(s.conflict, 'task differs from the tracker', 'tasks differ from the tracker'), href: tasksWhere('sync:is:conflict') })
  if (s.unsent > 0) out.push({ key: 'unsent', text: count(s.unsent, 'task with unsent changes', 'tasks with unsent changes'), href: tasksWhere('sync:is:unsent') })
  if (s.pendingCreate > 0) out.push({ key: 'pending-create', text: count(s.pendingCreate, 'issue being created', 'issues being created'), href: tasksWhere('sync:is:pending-create') })
  if ((s.importable ?? 0) > 0) {
    out.push({ key: 'importable', text: count(s.importable!, 'GitHub issue ready to import', 'GitHub issues ready to import'), href: '/tasks' })
  }
  if (s.queuedResend > 0) out.push({ key: 'queued-resend', text: count(s.queuedResend, 'Send waiting for a connection', 'Sends waiting for a connection') })
  return out
}

const isSummary = (v: unknown): v is ShellSyncSummary =>
  !!v && typeof v === 'object' && (['unsent', 'conflict', 'remoteMissing', 'pendingCreate', 'queuedResend'] as const).every((k) => typeof (v as Record<string, unknown>)[k] === 'number')

/**
 * The sidebar's sync line. Reads GET /runtime/tasks/sync-summary on mount, on a page change, when the window
 * gets focus, when the project changes and when the server says the project's links changed: never on a timer,
 * and it never syncs or sends anything itself.
 */
export function TaskSyncShellIndicator() {
  const pathname = usePathname()
  const { prefs } = usePrefs()
  const project = prefs.currentProject ?? null
  const [summary, setSummary] = useState<ShellSyncSummary | null>(null)
  const seq = useRef(0)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const load = useCallback(async () => {
    const mine = ++seq.current
    try {
      const r = await fetch(`/runtime/tasks/sync-summary${project ? `?project=${project}` : ''}`, { cache: 'no-store' })
      const body: unknown = r.ok ? await r.json() : null
      // A slower, older answer never replaces a newer one; a failed read keeps what was shown.
      if (mine === seq.current && isSummary(body)) setSummary(body)
    } catch {
      /* offline or reloading: the next focus or page change reads again */
    }
  }, [project])

  const scheduleLoad = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null
      void load()
    }, 250)
  }, [load])

  useEffect(
    () => () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
    },
    [],
  )

  // On mount (deferred past first paint), on a page change and when the project changes.
  useEffect(() => {
    let stale = false
    seq.current++
    const t = setTimeout(() => {
      if (!stale) void load()
    }, 150)
    return () => {
      stale = true
      clearTimeout(t)
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
    }
  }, [load, pathname])

  useEffect(() => {
    const onFocus = () => scheduleLoad()
    window.addEventListener('focus', onFocus)
    const off = onProjectsChange(() => scheduleLoad())
    return () => {
      window.removeEventListener('focus', onFocus)
      off()
    }
  }, [scheduleLoad])

  useRuntimeEvents(
    (e) => {
      if (e.name === 'reconnected') return scheduleLoad()
      if (e.name !== 'taskSync') return
      const about = e.data?.projectId
      if (project === null || about === undefined || Number(about) === project) scheduleLoad()
    },
    ['taskSync'],
  )

  const lines = shellSyncLines(summary)
  if (!lines.length) return null
  return (
    <ul data-testid="shell-sync-summary" aria-label="Tracker sync" style={{ listStyle: 'none', margin: '0 0 6px', padding: '0 6px' }}>
      {lines.map((l) => (
        <li key={l.key} data-testid={`shell-sync-${l.key}`} className="gg-sync-line">
          <GameIcon name="warning" size={16} />
          {l.href ? (
            <Link prefetch={false} className="gg-link" href={l.href} style={{ fontSize: 'var(--mantine-font-size-xs)' }}>
              {l.text}
            </Link>
          ) : (
            <Text span size="xs" c="dimmed">
              {l.text}
            </Text>
          )}
        </li>
      ))}
    </ul>
  )
}
