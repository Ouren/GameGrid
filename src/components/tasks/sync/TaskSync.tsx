'use client'

/**
 * One task's standing against its tracker, shared by everything on the task page: the fields' notes, the
 * header, the floating Send button. It reads GET /runtime/tasks/:id/github (the issue, and `sync`: every
 * synced field with its value here and there, what is pending and what is in conflict), and does the two
 * things a person can do about them: Send (one confirmation in main's window for every pending change, or
 * a create for a task not linked yet) and Resolve (one conflicting field). Nothing is ever sent by itself:
 * not on reconnect, not after an edit. Only the Send button sends.
 */
import { NativeSelect, Text } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { apiSend } from '@/components/app/taskApi'
import type { HybridField, SendAnswer, TaskSyncView } from '@/tasks/sync/screenTypes'

import { CreatedNotLinked, MayExist } from '../github/writeParts'
import { cannotWriteText, sendFailText } from '../github/writeText'
import type { TaskConnection, TaskGithubData } from '../github/githubTasksView'
import { SendButton } from './SendButton'
import { fieldSyncs, heldText } from './syncView'
import type { FieldKey, FieldSync, SendPhase, SendView } from './syncView'

type CreatePending = NonNullable<NonNullable<TaskSyncView['create']>['pending']>

interface TaskSyncValue {
  /** undefined while loading, null when it could not be read. */
  data: TaskGithubData | null | undefined
  connections: TaskConnection[]
  sync: TaskSyncView | null
  linked: boolean
  /** How each page field stands against the tracker (only the fields not in step). */
  notes: Partial<Record<FieldKey, FieldSync>>
  /** The floating button's view, or null when the task has no tracker to send to. */
  view: SendView | null
  notice: string | null
  repo: string
  setRepo: (v: string) => void
  repos: string[]
  createPending: CreatePending | null
  send: (anyway?: boolean) => Promise<void>
  resolve: (field: HybridField, choice: 'mine' | 'theirs') => Promise<void>
  /** Read the issue and its sync state again (after a save, a send, a link). */
  reload: () => Promise<void>
  /** Why the description cannot be edited here, or null when it can. */
  bodyLocked: 'does-not-round-trip' | 'cut' | 'not-read-yet' | null
  /** The tracker's option names for a select field (Priority, Effort), when it has them. */
  optionsOf: (field: HybridField) => string[] | undefined
  waiting: boolean
}

const Ctx = createContext<TaskSyncValue | null>(null)

export function useTaskSync(): TaskSyncValue {
  const v = useContext(Ctx)
  if (!v) throw new Error('useTaskSync needs a TaskSyncProvider')
  return v
}

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const r = await fetch(url, { cache: 'no-store' })
    return r.ok ? ((await r.json()) as T) : null
  } catch {
    return null
  }
}

const SENT_SHOWN_MS = 4000
const POLL_MS = 30_000
const BODY_WHY = ['does-not-round-trip', 'cut', 'not-read-yet'] as const

export function TaskSyncProvider({ taskId, projectId, children }: { taskId: number; projectId: number; children: React.ReactNode }) {
  const router = useRouter()
  const [data, setData] = useState<TaskGithubData | null | undefined>(undefined)
  const [connections, setConnections] = useState<TaskConnection[]>([])
  const [phase, setPhase] = useState<SendPhase>('idle')
  const [error, setError] = useState<string | undefined>(undefined)
  const [sentCount, setSentCount] = useState<number | undefined>(undefined)
  const [notice, setNotice] = useState<string | null>(null)
  const [online, setOnline] = useState(true)
  const [learnedOffline, setLearnedOffline] = useState(false)
  const [repo, setRepo] = useState('')
  const running = useRef(false)

  const reload = useCallback(async () => {
    const [d, c] = await Promise.all([getJson<TaskGithubData>(`/runtime/tasks/${taskId}/github`), getJson<{ connections: TaskConnection[] }>(`/runtime/task-connections?project=${projectId}`)])
    setData(d)
    setConnections((c?.connections ?? []).filter((x) => x.repos.length))
  }, [taskId, projectId])

  useEffect(() => {
    const first = setTimeout(() => void reload(), 0)
    const again = () => void reload()
    window.addEventListener('gg:tasks-changed', again)
    window.addEventListener('focus', again)
    const poll = setInterval(() => {
      if (document.visibilityState === 'visible') void reload()
    }, POLL_MS)
    const on = () => {
      setOnline(true)
      setLearnedOffline(false)
    }
    const off = () => setOnline(false)
    const initial = setTimeout(() => setOnline(navigator.onLine), 0)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      clearTimeout(first)
      clearTimeout(initial)
      clearInterval(poll)
      window.removeEventListener('gg:tasks-changed', again)
      window.removeEventListener('focus', again)
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [reload])

  const linked = Boolean(data && data.link)
  const sync: TaskSyncView | null = data?.sync ?? null
  const repos = !linked ? (sync?.create?.repos ?? []) : []
  const createPending = !linked ? (sync?.create?.pending ?? null) : null
  const chosen = repo && repos.includes(repo) ? repo : (createPending?.repo ?? repos[0] ?? '')

  const send = useCallback(
    async (anyway = false) => {
      if (running.current) return
      running.current = true
      setPhase('sending')
      setError(undefined)
      setNotice(null)
      // A Done task closes the issue as completed and a Cancelled one as not planned: the status says it.
      const body = linked ? {} : { repo: chosen, anyway }
      const r = await apiSend<SendAnswer>(`/runtime/tasks/${taskId}/github/send`, 'POST', body, 'GameGrid got no answer. Check the issue on GitHub before sending again.')
      running.current = false
      if (!r.ok) {
        setPhase('failed')
        setError(r.error)
      } else {
        const a = r.doc
        const held = heldText(a.held)
        if (a.kind === 'sent') {
          setSentCount(a.sent.length)
          setPhase('sent')
          setNotice(held)
          setTimeout(() => setPhase('idle'), SENT_SHOWN_MS)
        } else if (a.kind === 'nothing') {
          setPhase('idle')
          setNotice(held ?? 'Nothing to send.')
        } else if (a.kind === 'conflict') {
          setPhase('idle')
          setNotice('GitHub changed some of these fields too. Choose which value to keep for each, then send again.')
        } else if (a.kind === 'not-sent') {
          if (a.reason === 'offline') setLearnedOffline(true)
          const why = sendFailText(a.reason, a.retryAt)
          if (why === null || a.reason === 'offline') setPhase('idle')
          else {
            setPhase('failed')
            setError(why)
          }
        } else {
          setPhase('failed')
          setError('GitHub did not answer, so it is not known whether this went through. Check the issue on GitHub before sending again.')
        }
      }
      await reload()
      router.refresh()
    },
    [linked, chosen, taskId, reload, router],
  )

  const resolve = useCallback(
    async (field: HybridField, choice: 'mine' | 'theirs') => {
      const r = await apiSend(`/runtime/tasks/${taskId}/github/resolve`, 'POST', { field, choice }, 'Could not apply your choice.')
      if (!r.ok) setNotice(r.error)
      await reload()
      router.refresh()
    },
    [taskId, reload, router],
  )

  const notes = useMemo(() => (sync ? fieldSyncs(sync.fields) : {}), [sync])

  const view = useMemo<SendView | null>(() => {
    if (!data || !sync) return null
    const reachable = online && !learnedOffline && sync.reachable !== false
    // A field GameGrid cannot send yet (Issue Fields not switched on, no such milestone...) is told under the
    // field but not counted: the number on the button is what a Send will send.
    const sendable = (sync.pending as FieldKey[]).filter((k) => !sync.fields[k as HybridField]?.note)
    const common = { online: reachable, phase, pending: sendable, conflicts: sync.conflicts as FieldKey[], ...(error ? { error } : {}), ...(sentCount !== undefined ? { sentCount } : {}) }
    if (data.link) {
      const item = data.item
      if (!item || item.missing) return null
      const blocked = !sync.canSend.ok ? cannotWriteText(sync.canSend.why) : undefined
      return { tracker: sync.tracker?.repo ?? item.repo, linked: true, ...common, ...(blocked ? { blocked } : {}) }
    }
    if (!sync.create || !sync.canSend.ok || !repos.length) return null
    return { tracker: chosen, linked: false, ...common, conflicts: [] }
  }, [data, sync, repos.length, chosen, online, learnedOffline, phase, error, sentCount])

  const description = sync?.fields.description
  const bodyLocked = description && description.state === 'local-only' && description.note && (BODY_WHY as readonly string[]).includes(description.note) ? (description.note as (typeof BODY_WHY)[number]) : null

  const value: TaskSyncValue = {
    data,
    connections,
    sync,
    linked,
    notes,
    view,
    notice,
    repo: chosen,
    setRepo,
    repos,
    createPending,
    send,
    resolve,
    reload,
    bodyLocked,
    optionsOf: (field) => sync?.fields[field]?.options,
    waiting: phase === 'sending',
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/** The floating Send button, fed from the task's sync state. Put it last in the scrolling pane. */
export function SendDock() {
  const t = useTaskSync()
  const view = t.view
  if (!view) return null
  const pending = t.createPending
  const unlinkedExtra =
    !view.linked && t.repos.length > 1 ? (
      <NativeSelect size="xs" aria-label="Create the issue in" data-testid="send-repo" value={t.repo} disabled={t.waiting} onChange={(e) => t.setRepo(e.currentTarget.value)} data={t.repos} />
    ) : null
  if (!view.linked && pending && pending.repo === t.repo) {
    return (
      <div className="gg-send-dock" role="region" aria-label={`Send to ${view.tracker}`} data-testid="send-dock" data-state="pending-create">
        {pending.number !== undefined && pending.issueUrl ? <CreatedNotLinked number={pending.number} issueUrl={pending.issueUrl} waiting={t.waiting} onLink={() => void t.send(false)} /> : <MayExist issuesUrl={pending.issuesUrl} at={pending.at} waiting={t.waiting} onCreateAnyway={() => void t.send(true)} />}
      </div>
    )
  }
  return (
    <SendButton
      view={view}
      onSend={() => void t.send(false)}
      onReview={() => document.querySelector<HTMLElement>('.gg-fconflict')?.scrollIntoView({ block: 'center' })}
      extra={
        <>
          {unlinkedExtra}
          {t.notice ? (
            <Text size="xs" className="gg-send-notice" data-testid="send-notice">
              {t.notice}
            </Text>
          ) : null}
        </>
      }
    />
  )
}
