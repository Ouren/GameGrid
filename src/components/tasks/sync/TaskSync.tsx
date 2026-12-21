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

import { getDesktopBridge } from '@/lib/desktopBridge'
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { apiSend } from '@/components/app/taskApi'
import { describeTracker } from '@/tasks/providers/tracker'
import type { HybridField, LocalOnlyMilestoneHint, SendAnswer, TaskSyncView } from '@/tasks/sync/screenTypes'

import { CreatedNotLinked, MayExist } from '../github/writeParts'
import { cannotWriteText, sendFailText } from '../github/writeText'
import type { TaskConnection, TaskGithubData } from '../github/githubTasksView'
import { commentSendSummaryText } from './commentSyncView'
import { localOnlyMilestoneText } from './milestoneWriteView'
import { SendButton } from './SendButton'
import { fieldSyncs, liveNoticeText, unmatchedAssignees } from './syncView'
import type { FieldKey, FieldSync, SendPhase, SendView } from './syncView'

/** How long a Send's notice stays up. */
export const NOTICE_MS = 20_000

type Held = Extract<SendAnswer, { kind: 'nothing' }>['held']

type CreatePending = NonNullable<NonNullable<TaskSyncView['create']>['pending']>

interface TaskSyncValue {
  taskId: number
  profiles: readonly { id: number; name: string }[]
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
  /** Takes the last Send's notice down: the person edited something, so it is about an older state. */
  clearNotice: () => void
  /** The names of ticked profiles that have no GitHub user yet: they stay in GameGrid. */
  unmatched: string[]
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
  /** Increments when a Send returns label-gone so repository label pickers reload immediately. */
  labelRefreshSeq?: number
  /** Local-only milestone blocking attachment on this linked task until explicitly sent first. */
  localOnlyMilestone: LocalOnlyMilestoneHint | null
  waiting: boolean
  /**
   * What has to finish before a Send goes: the page's own save of the fields just edited, so the Send
   * carries what is on the screen. The step returns false when it could not be done (a refused value),
   * which stops the Send. Returns the way to take the step back out.
   */
  registerBeforeSend: (step: () => Promise<boolean>) => () => void
}

const Ctx = createContext<TaskSyncValue | null>(null)

export function useTaskSync(): TaskSyncValue {
  const v = useContext(Ctx)
  if (!v) throw new Error('useTaskSync needs a TaskSyncProvider')
  return v
}

/** Optional variant for components like NoteThread that also mount outside TaskSyncProvider (assets, versions). */
export function useOptionalTaskSync(): TaskSyncValue | null {
  return useContext(Ctx)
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
const CUSTOM_FIELD_KEYS = new Set<FieldKey>(['priority', 'startDate', 'dueDate', 'effort', 'asset', 'version', 'artReview'])

const EMPTY_PROFILES: readonly { id: number; name: string }[] = []

export function TaskSyncProvider({
  taskId,
  projectId,
  profiles = EMPTY_PROFILES,
  knownNoteIds,
  children,
}: {
  taskId: number
  projectId: number
  profiles?: readonly { id: number; name: string }[]
  knownNoteIds?: readonly number[]
  children?: React.ReactNode
}) {
  const router = useRouter()
  const [data, setData] = useState<TaskGithubData | null | undefined>(undefined)
  const [connections, setConnections] = useState<TaskConnection[]>([])
  const [phase, setPhase] = useState<SendPhase>('idle')
  const [error, setError] = useState<string | undefined>(undefined)
  const [sentCount, setSentCount] = useState<number | undefined>(undefined)
  const [notice, setNotice] = useState<string | null>(null)
  // What the last Send held back or found in conflict is drawn from what is true now, not from that moment.
  const [stateNotice, setStateNotice] = useState<{ held: Held; conflict: boolean } | null>(null)
  const [sendMilestoneHint, setSendMilestoneHint] = useState<LocalOnlyMilestoneHint | null>(null)
  const clearNotice = useCallback(() => {
    setNotice((n) => (n === null ? n : null))
    setStateNotice((n) => (n === null ? n : null))
    setSendMilestoneHint((h) => (h === null ? h : null))
  }, [])
  // A notice about a Send is about that moment: it does not stay up for good beside what is true now.
  useEffect(() => {
    if (notice === null) return
    const t = setTimeout(() => setNotice(null), NOTICE_MS)
    return () => clearTimeout(t)
  }, [notice])
  const [online, setOnline] = useState(true)
  const [learnedOffline, setLearnedOffline] = useState(false)
  const [labelRefreshSeq, setLabelRefreshSeq] = useState(0)
  const [repo, setRepo] = useState('')
  const running = useRef(false)
  const beforeSend = useRef<(() => Promise<boolean>) | null>(null)
  const knownSet = useMemo(() => new Set(knownNoteIds ?? []), [knownNoteIds])
  const knownSetRef = useRef<Set<number>>(knownSet)
  const hasKnownNotesRef = useRef(knownNoteIds !== undefined)
  const lastCommentsSigRef = useRef<string | null>(null)
  const refreshedSigRef = useRef<string | null>(null)
  useEffect(() => {
    knownSetRef.current = knownSet
    hasKnownNotesRef.current = knownNoteIds !== undefined
  }, [knownSet, knownNoteIds])
  useEffect(() => {
    lastCommentsSigRef.current = null
    refreshedSigRef.current = null
  }, [taskId])
  const registerBeforeSend = useCallback((step: () => Promise<boolean>) => {
    beforeSend.current = step
    return () => {
      if (beforeSend.current === step) beforeSend.current = null
    }
  }, [])

  const reload = useCallback(async () => {
    const [d, c] = await Promise.all([getJson<TaskGithubData>(`/runtime/tasks/${taskId}/tracker`), getJson<{ connections: TaskConnection[] }>(`/runtime/task-connections?project=${projectId}`)])
    setData(d)
    setSendMilestoneHint(d?.sync?.localOnlyMilestone ?? null)
    setConnections((c?.connections ?? []).filter((x) => x.repos.length))
    const comments = d?.sync?.comments ?? []
    const sig = comments
      .map((item) => `${item.noteId}:${item.state}:${item.remoteUpdatedAt ?? ''}`)
      .sort()
      .join('|')
    const prevSig = lastCommentsSigRef.current
    lastCommentsSigRef.current = sig
    const hasNewServerNote =
      hasKnownNotesRef.current &&
      comments.some((item) => typeof item.noteId === 'number' && item.noteId > 0 && !knownSetRef.current.has(item.noteId))
    const commentSetChanged = prevSig !== null && prevSig !== sig
    if ((hasNewServerNote || commentSetChanged) && refreshedSigRef.current !== sig) {
      refreshedSigRef.current = sig
      router.refresh()
    }
  }, [taskId, projectId, router])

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
      // First of all, before anything is awaited: the click is what lets main ask for the confirmation, and the
      // save below can take a while. Main keeps the permit for a time; outside the desktop app there is no
      // bridge and nothing to ask.
      const armed = getDesktopBridge()?.armGithubSend?.()
      setPhase('sending')
      setError(undefined)
      setNotice(null)
      setStateNotice(null)
      const permit = armed ? await armed : null
      if (permit && !permit.ok) {
        running.current = false
        setPhase('idle')
        setNotice(sendFailText(permit.reason, permit.retryAt))
        return
      }
      // The fields just edited are saved on the task first, so the Send carries what the screen shows.
      if (beforeSend.current && !(await beforeSend.current())) {
        running.current = false
        setPhase('idle')
        setNotice('A field could not be saved, so nothing was sent. Fix it first.')
        return
      }
      // A Done task closes the issue as completed and a Cancelled one as not planned: the status says it.
      const body = linked ? {} : { repo: chosen, anyway }
      const serviceName = data?.sync?.tracker?.name ?? describeTracker(connections[0]?.provider ?? 'github').name
      const r = await apiSend<SendAnswer>(`/runtime/tasks/${taskId}/tracker/send`, 'POST', body, `GameGrid got no answer. Check the issue on ${serviceName} before sending again.`)
      running.current = false
      if (!r.ok) {
        setPhase('failed')
        setError(r.error)
      } else {
        const a = r.doc
        setSendMilestoneHint(a.localOnlyMilestone ?? null)
        const commentSentCount = (a.comments?.created ?? 0) + (a.comments?.updated ?? 0) + (a.comments?.deleted ?? 0)
        const msSummary = a.localOnlyMilestone ? localOnlyMilestoneText(a.localOnlyMilestone, serviceName) : null
        const commentSummary = [commentSendSummaryText(a.comments, serviceName), msSummary].filter(Boolean).join(' ') || null
        if (a.kind === 'sent') {
          setSentCount(a.sent.length + commentSentCount)
          setPhase('sent')
          if (a.held.length) setStateNotice({ held: a.held, conflict: false })
          if (commentSummary) setNotice(commentSummary)
          setTimeout(() => setPhase('idle'), SENT_SHOWN_MS)
        } else if (a.kind === 'nothing') {
          setPhase('idle')
          if (a.held.length) setStateNotice({ held: a.held, conflict: false })
          else setNotice(commentSummary ?? 'Nothing to send.')
        } else if (a.kind === 'conflict') {
          setPhase('idle')
          setStateNotice({ held: a.held, conflict: true })
          if (commentSummary) setNotice(commentSummary)
        } else if (a.kind === 'not-sent') {
          if (a.reason === 'offline') setLearnedOffline(true)
          if (a.reason === 'label-gone') {
            setLabelRefreshSeq((n) => n + 1)
            window.dispatchEvent(new CustomEvent('gg:tracker-labels-refresh', { detail: { taskId } }))
          }
          const why = sendFailText(a.reason, a.retryAt)
          if (a.reason === 'offline') {
            setPhase('idle')
            setNotice('Offline: nothing was sent. Your changes are kept, and GameGrid will ask to send them once you are online.')
          } else if (why === null) {
            setPhase('idle')
            if (commentSummary) setNotice(commentSummary)
          } else {
            setPhase('failed')
            setError(commentSummary ? `${why} ${commentSummary}` : why)
          }
        } else {
          setPhase('failed')
          const baseErr = `${serviceName} did not answer, so it is not known whether this went through. Check the issue on ${serviceName} before sending again.`
          setError(commentSummary ? `${baseErr} ${commentSummary}` : baseErr)
        }
      }
      await reload()
      router.refresh()
    },
    [linked, chosen, taskId, reload, router, data, connections],
  )

  const resolve = useCallback(
    async (field: HybridField, choice: 'mine' | 'theirs') => {
      const r = await apiSend(`/runtime/tasks/${taskId}/tracker/resolve`, 'POST', { field, choice }, 'Could not apply your choice.')
      if (!r.ok) setNotice(r.error)
      await reload()
      router.refresh()
    },
    [taskId, reload, router],
  )

  const notes = useMemo(() => {
    if (!sync) return {}
    const all = fieldSyncs(sync.fields)
    const caps = sync.tracker?.capabilities
    if (!caps) return all
    const filtered: Partial<Record<FieldKey, FieldSync>> = {}
    for (const [k, v] of Object.entries(all) as [FieldKey, FieldSync][]) {
      if (!caps.customFields && CUSTOM_FIELD_KEYS.has(k) && v.state === 'local') continue
      if (!caps.milestones && k === 'milestone' && v.state === 'local') continue
      filtered[k] = v
    }
    return filtered
  }, [sync])

  const view = useMemo<SendView | null>(() => {
    if (!data || !sync) return null
    // Offline as the computer says it is blocks the button; offline as a Send (or the last read) learned it
    // leaves it pressable, because only another Send can find out that the connection is back. A read that
    // reached GitHub clears what a Send had learned.
    const serverOffline = sync.reachable === false || (learnedOffline && sync.reachable !== true)
    // The number on the button is what a Send will send: a field GameGrid holds back (Issue Fields not
    // switched on, no such milestone, no option) is told under the field and not counted. The server says
    // which in `held` when it can; its notes cover the rest.
    const heldFields = new Set((sync as TaskSyncView & { held?: { field: HybridField }[] }).held?.map((h) => h.field) ?? [])
    const sendable = (sync.pending as FieldKey[]).filter((k) => !sync.fields[k as HybridField]?.note && !heldFields.has(k as HybridField))
    const heldHere = (sync.pending as FieldKey[]).filter((k) => !sendable.includes(k))
    const commentsCapable = Boolean(sync.tracker?.capabilities.comments)
    const pendingComments = commentsCapable ? (sync.pendingComments ?? 0) : 0
    const commentConflicts = commentsCapable ? (sync.comments?.filter((c) => c.state === 'conflict').length ?? 0) : 0
    const heldComments = commentsCapable ? (sync.heldComments ?? 0) : 0
    const common = { online: online && !serverOffline, retryable: online && serverOffline, phase, pending: sendable, ...(heldHere.length ? { held: heldHere } : {}), conflicts: sync.conflicts as FieldKey[], ...(error ? { error } : {}), ...(sentCount !== undefined ? { sentCount } : {}) }
    if (data.link) {
      const item = data.item
      if (!item || item.missing || sync.tracker?.unavailable) return null
      const blocked = !sync.canSend.ok ? cannotWriteText(sync.canSend.why) : undefined
      return {
        tracker: sync.tracker?.repo ?? item.repo,
        trackerKind: sync.tracker?.kind,
        trackerName: sync.tracker?.name,
        itemNoun: sync.tracker?.itemNoun,
        linked: true,
        ...common,
        ...(pendingComments ? { pendingComments } : {}),
        ...(commentConflicts ? { commentConflicts } : {}),
        ...(heldComments ? { heldComments } : {}),
        ...(blocked ? { blocked } : {}),
      }
    }
    if (!sync.create || !repos.length) return null
    // Not allowed to write (signed out, no grant): the button stays, blocked, with the reason and where to fix it.
    const blocked = !sync.canSend.ok ? cannotWriteText(sync.canSend.why) : undefined
    const conn = connections[0]
    const connKind = conn?.provider ?? 'github'
    const desc = describeTracker(connKind)
    return {
      tracker: chosen,
      trackerKind: connKind,
      trackerName: desc.name,
      itemNoun: desc.itemNoun,
      linked: false,
      ...common,
      conflicts: [],
      ...(blocked ? { blocked } : {}),
    }
  }, [data, sync, repos.length, chosen, online, learnedOffline, phase, error, sentCount, connections])

  const liveNotice = stateNotice && sync ? liveNoticeText(stateNotice, sync) : null
  const unmatched = unmatchedAssignees(sync?.fields)

  const description = sync?.fields.description
  const bodyLocked = description && description.state === 'local-only' && description.note && (BODY_WHY as readonly string[]).includes(description.note) ? (description.note as (typeof BODY_WHY)[number]) : null

  const value: TaskSyncValue = {
    taskId,
    profiles,
    data,
    connections,
    sync,
    linked,
    notes,
    view,
    notice: notice ?? liveNotice,
    clearNotice,
    unmatched,
    repo: chosen,
    setRepo,
    repos,
    createPending,
    send,
    resolve,
    reload,
    bodyLocked,
    optionsOf: (field) => sync?.fields[field]?.options,
    labelRefreshSeq,
    localOnlyMilestone: sync?.localOnlyMilestone ?? sendMilestoneHint,
    waiting: phase === 'sending',
    registerBeforeSend,
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/** The floating Send button, fed from the task's sync state. Put it last in the scrolling pane. */
export function SendDock() {
  const t = useTaskSync()
  const view = t.view
  useScrollClearOfDock(Boolean(view))
  if (!view) return null
  const pending = t.createPending
  const unlinkedExtra =
    !view.linked && t.repos.length > 1 ? (
      <NativeSelect size="xs" aria-label="Create the issue in" data-testid="send-repo" value={t.repo} disabled={t.waiting} onChange={(e) => t.setRepo(e.currentTarget.value)} data={t.repos} />
    ) : null
  // The server notes a create as unanswered from the moment it starts, so that a lost answer is never sent
  // again unseen. While this page's own create is still running it is not lost, only waiting for the
  // confirmation: say "Creating the issue…", not "may already exist".
  if (!view.linked && pending && pending.repo === t.repo && !t.waiting) {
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

/**
 * The floating stack (summary, notice, button) covers the bottom of the pane. A field that takes the focus, or is
 * scrolled to, must end up above it, not under it (WCAG 2.2, focus not obscured): the pane's scroll padding is the
 * stack's height, kept up to date as it grows and shrinks.
 */
function useScrollClearOfDock(on: boolean) {
  useEffect(() => {
    if (!on) return
    const dock = document.querySelector<HTMLElement>('.gg-send-dock')
    if (!dock) return
    let pane: HTMLElement | null = dock.parentElement
    while (pane && !/(auto|scroll)/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement
    if (!pane) return
    const el = pane
    const before = el.style.scrollPaddingBottom
    const apply = () => {
      el.style.scrollPaddingBottom = `${Math.ceil(dock.getBoundingClientRect().height) + 32}px`
    }
    apply()
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(apply)
    ro?.observe(dock)
    return () => {
      ro?.disconnect()
      el.style.scrollPaddingBottom = before
    }
  }, [on])
}
