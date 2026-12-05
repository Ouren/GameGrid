// @vitest-environment jsdom
/**
 * UI and view tests for GitHub 1.2 two-way task comments and read-only issue history:
 *  - capability gating (`capabilities.comments`) and tracker-neutral labels
 *  - per-comment opt-in, badge states, held reasons, and orphaned queued deletes
 *  - read-only remote comments and matched vs unmatched author labels
 *  - delete confirmation (`local-only` vs `also-remote`), conflict, and unsure-create resolution
 *  - mention-safe reply quoting (`@mention` -> inline code mark, valid NoteDoc)
 *  - read-only tracker issue history in TaskChangeLog with deduplication of GameGrid-sent events
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { NoteThread, type NoteCommentSyncOverride, type NoteView } from '@/components/app/NoteThread'
import type { ChangeEntry, TaskOptions } from '@/components/app/taskDetailView'
import {
  buildQuotedReplyDoc,
  commentAuthorLabel,
  commentBadgeOf,
  commentSendSummaryText,
  dedupeTrackerHistory,
  escapeQuotedMentions,
  historyEventText,
} from '@/components/tasks/sync/commentSyncView'
import { TaskChangeLog } from '@/components/tasks/sync/TaskChangeLog'
import { validateNoteBody } from '@/model/noteBody'
import { docToMarkdown } from '@/tasks/markdownOut'
import type { TaskCommentSyncItem, TaskHistoryEvent } from '@/tasks/sync/screenTypes'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => undefined }),
}))

// Light mock for RichTextEditor / RichTextView so jsdom tests run fast without ProseMirror layout timers.
vi.mock('@/components/app/RichTextEditor', () => ({
  RichTextEditor: ({
    id,
    submitLabel,
    footerExtra,
    initial,
  }: {
    id: string
    submitLabel: string
    footerExtra?: React.ReactNode
    initial?: Record<string, unknown>
  }) =>
    React.createElement(
      'div',
      { 'data-testid': id, 'data-initial': initial ? JSON.stringify(initial) : '' },
      React.createElement('button', { type: 'button', 'data-testid': 'note-submit' }, submitLabel),
      footerExtra ?? null,
    ),
  RichTextView: ({ doc, testId = 'note-body' }: { doc: Record<string, unknown>; testId?: string }) => {
    const firstText =
      ((doc?.content as { content?: { text?: string }[] }[] | undefined)?.[0]?.content?.[0]?.text) ?? ''
    return React.createElement('div', { 'data-testid': testId }, firstText)
  },
}))

const calls: { url: string; method: string; body: unknown }[] = []
let route: (url: string, init?: RequestInit) => Response

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((media: string) => ({
    matches: false,
    media,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    })
    return route(String(url), init)
  }) as typeof fetch
})

let root: Root
let box: HTMLDivElement

beforeEach(() => {
  calls.length = 0
  route = () => json({ ok: true })
  box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})

afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
})

const wait = (ms = 10) => act(async () => new Promise<void>((r) => setTimeout(r, ms)))
const mount = async (node: React.ReactElement) => {
  await act(async () => root.render(React.createElement(MantineProvider, null, node)))
  await wait()
}
const one = (tid: string): HTMLElement => {
  const el = document.querySelector<HTMLElement>(`[data-testid="${tid}"]`)
  if (!el) throw new Error(`missing [data-testid="${tid}"]`)
  return el
}
const all = (tid: string): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${tid}"]`))
const click = async (el: HTMLElement) => {
  await act(async () => {
    el.click()
  })
  await wait()
}

const makeNote = (id: number, text: string, extra: Partial<NoteView> = {}): NoteView => ({
  id,
  parentId: null,
  body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
  deleted: false,
  authorId: 7,
  authorName: 'Ada',
  createdAt: '2026-12-05T10:00:00.000Z',
  updatedAt: '2026-12-05T10:00:00.000Z',
  ...extra,
})

const makeItem = (over: Partial<TaskCommentSyncItem> = {}): TaskCommentSyncItem => ({
  noteId: 1,
  remoteId: null,
  state: 'local',
  optIn: false,
  remoteAuthor: null,
  matchedProfileId: 7,
  remoteCreatedAt: null,
  remoteUpdatedAt: null,
  readOnly: false,
  ...over,
})

describe('commentSyncView pure helpers', () => {
  it('formats badges, held reasons, author labels, and Send summaries tracker-neutrally', () => {
    expect(commentBadgeOf(makeItem({ state: 'local' }), 'GitHub')).toBeNull()
    expect(commentBadgeOf(makeItem({ state: 'unsent-create', optIn: true }), 'GitHub')?.label).toBe(
      'Unsent · goes with next Send',
    )
    expect(commentBadgeOf(makeItem({ state: 'in-step', remoteId: '501' }), 'Forgejo')?.label).toBe(
      'Synced with Forgejo',
    )
    expect(commentBadgeOf(makeItem({ state: 'held', heldWhy: 'too-long' }), 'GitHub')?.detail).toContain(
      '65,536-character',
    )
    expect(commentBadgeOf(makeItem({ state: 'held', heldWhy: 'over-send-cap' }), 'GitHub')?.detail).toContain(
      '10 comment changes',
    )
    expect(commentBadgeOf(makeItem({ state: 'gone-on-remote', remoteId: '501' }), 'GitHub')?.label).toBe(
      'Deleted on GitHub',
    )

    // Author label: matched vs unmatched remote author vs local note
    expect(
      commentAuthorLabel(
        { authorId: 7, authorName: 'Ada' },
        makeItem({ remoteId: '501', remoteAuthor: 'ada-gh', matchedProfileId: 7 }),
        [{ id: 7, name: 'Ada' }],
      ),
    ).toBe('Ada (@ada-gh)')
    expect(
      commentAuthorLabel(
        { authorId: null, authorName: 'Unknown' },
        makeItem({ remoteId: '502', remoteAuthor: 'reviewer-bot', matchedProfileId: null }),
        [{ id: 7, name: 'Ada' }],
      ),
    ).toBe('@reviewer-bot')

    // Send summary
    const summary = commentSendSummaryText(
      { created: 1, updated: 2, deleted: 1, conflicts: 1, unsure: 0, held: 1 },
      'GitHub',
    )
    expect(summary).toContain('Comments on GitHub: 1 posted, 2 edited, 1 deleted.')
    expect(summary).toContain('1 comment conflict needs your choice.')
    expect(summary).toContain('1 comment stayed in GameGrid.')
  })

  it('escapes @mentions when quoting so quoted replies pass validation without pinging users', () => {
    expect(escapeQuotedMentions('Check with @ada-dev and @studio/rigging (email a@b.co stays)')).toBe(
      'Check with `@ada-dev` and `@studio/rigging` (email a@b.co stays)',
    )
    const doc = buildQuotedReplyDoc('Please check with @ada-dev before merging.')
    const validated = validateNoteBody(doc)
    const md = docToMarkdown(validated)
    expect(md).toContain('> Please check with `@ada-dev` before merging.')
    expect(md).not.toMatch(/(^|\s)@ada-dev/)
  })

  it('deduplicates tracker history events that GameGrid itself sent while keeping remote ones newest-first', () => {
    const history: TaskHistoryEvent[] = [
      { id: '10', event: 'labeled', actor: 'ada-gh', at: '2026-12-05T10:00:05.000Z', detail: 'bug' },
      { id: '11', event: 'renamed', actor: 'external-pm', at: '2026-12-05T10:10:00.000Z', detail: 'Old -> New' },
      { id: '12', event: 'closed', actor: 'external-pm', at: '2026-12-05T10:12:00.000Z', detail: 'not_planned' },
    ]
    const localLog: ChangeEntry[] = [
      {
        id: 1,
        at: '2026-12-05T10:00:02.000Z',
        who: 'Ada',
        field: 'remote:labels:bug',
        from: { present: false },
        to: { present: true },
        source: 'sent',
      },
    ]
    const out = dedupeTrackerHistory(history, localLog)
    expect(out.map((e) => e.id)).toEqual(['12', '11'])
    expect(historyEventText(out[0]!)).toBe('Closed as not planned')
    expect(historyEventText(out[1]!)).toBe('Renamed (Old -> New)')
  })
})

describe('NoteThread comment sync UI', () => {
  it('hides all comment sync controls when tracker capabilities.comments is false', async () => {
    const sync: NoteCommentSyncOverride = {
      trackerName: 'CustomTracker',
      capabilities: { comments: false },
      items: [makeItem({ noteId: 1, state: 'in-step', remoteId: '99' })],
    }
    await mount(
      React.createElement(NoteThread, {
        targetType: 'tasks',
        targetId: 42,
        notes: [makeNote(1, 'Studio internal note')],
        me: 7,
        noun: 'comment',
        commentSync: sync,
      }),
    )
    expect(all('note-comment-opt-in')).toHaveLength(0)
    expect(all('note-new-opt-in')).toHaveLength(0)
    expect(all('note-sync-badge')).toHaveLength(0)
  })

  it('opts in a local note, shows orphan queued deletes, and enforces read-only on others’ comments', async () => {
    const sync: NoteCommentSyncOverride = {
      trackerName: 'GitHub',
      capabilities: { comments: true },
      profiles: [{ id: 7, name: 'Ada' }],
      items: [
        makeItem({ noteId: 1, state: 'local', optIn: false }),
        makeItem({
          noteId: 2,
          remoteId: '502',
          state: 'read-only',
          optIn: true,
          remoteAuthor: 'teammate',
          matchedProfileId: null,
          readOnly: true,
          heldWhy: 'other-author',
        }),
        makeItem({
          noteId: null,
          remoteId: '503',
          state: 'unsent-delete',
          optIn: true,
          readOnly: true,
          deleteOnRemote: true,
        }),
      ],
    }

    await mount(
      React.createElement(NoteThread, {
        targetType: 'tasks',
        targetId: 42,
        notes: [
          makeNote(1, 'Local studio note'),
          makeNote(2, 'Please ping @lead on this', { authorId: null, authorName: 'Unknown' }),
        ],
        me: 7,
        noun: 'comment',
        commentSync: sync,
      }),
    )

    // New comment box offers opt-in checkbox
    expect(one('note-new-opt-in')).toBeDefined()

    // First note is local: clicking "Comment on GitHub" posts to opt-in route
    const optInInput = one('note-comment-opt-in') as HTMLInputElement
    await click(optInInput)
    expect(calls.at(-1)).toEqual({
      url: '/runtime/tasks/42/tracker/comments/opt-in',
      method: 'POST',
      body: { noteId: 1, optIn: true },
    })

    // Second note is from @teammate and read-only: author is @teammate, no Edit/Delete on it, Quote escapes @lead
    const noteEls = all('note')
    expect(noteEls[1]!.querySelector('[data-testid="note-author"]')?.textContent).toBe('@teammate')
    expect(noteEls[1]!.querySelector('[data-testid="note-edit"]')).toBeNull()
    expect(noteEls[1]!.querySelector('[data-testid="note-delete"]')).toBeNull()

    await click(noteEls[1]!.querySelector<HTMLElement>('[data-testid="note-quote-reply"]')!)
    const replyInitial = one('note-reply-form').getAttribute('data-initial') ?? ''
    expect(replyInitial).toContain('"@lead"')
    expect(replyInitial).toContain('"code"')

    // Orphaned queued delete is surfaced
    expect(one('note-queued-delete').textContent).toContain('Delete queued for GitHub on next Send')
  })

  it('asks Delete here only vs Delete here and on <tracker> at next Send for synced comments', async () => {
    const sync: NoteCommentSyncOverride = {
      trackerName: 'GitHub',
      capabilities: { comments: true },
      items: [makeItem({ noteId: 1, remoteId: '501', state: 'in-step', optIn: true, remoteAuthor: 'ada-gh' })],
    }
    await mount(
      React.createElement(NoteThread, {
        targetType: 'tasks',
        targetId: 42,
        notes: [makeNote(1, 'Synced note')],
        me: 7,
        noun: 'comment',
        commentSync: sync,
      }),
    )

    await click(one('note-delete'))
    expect(one('note-delete-local').textContent).toBe('Delete here only')
    expect(one('note-delete-both').textContent).toBe('Delete here and on GitHub at next Send')

    await click(one('note-delete-both'))
    expect(calls.at(-1)).toEqual({
      url: '/runtime/tasks/42/tracker/comments/delete',
      method: 'POST',
      body: { noteId: 1, choice: 'also-remote' },
    })
  })

  it('renders plain-text conflict comparison and unsure-create recovery buttons', async () => {
    const sync: NoteCommentSyncOverride = {
      trackerName: 'GitHub',
      capabilities: { comments: true },
      items: [
        makeItem({
          noteId: 1,
          remoteId: '501',
          state: 'conflict',
          optIn: true,
          remoteBodyText: '<img src=x onerror=alert(1)> Remote edit',
        }),
        makeItem({
          noteId: 2,
          remoteId: null,
          state: 'unsure-create',
          optIn: true,
          unsureCreate: true,
        }),
      ],
    }

    await mount(
      React.createElement(NoteThread, {
        targetType: 'tasks',
        targetId: 42,
        notes: [makeNote(1, 'My local edit'), makeNote(2, 'Uncertain comment')],
        me: 7,
        noun: 'comment',
        commentSync: sync,
      }),
    )

    // Untrusted remote text is rendered strictly as literal text (never an <img> element)
    expect(one('note-conflict-remote').querySelector('img')).toBeNull()
    expect(one('note-conflict-remote').textContent).toBe('<img src=x onerror=alert(1)> Remote edit')

    await click(one('note-conflict-theirs'))
    expect(calls.at(-1)).toEqual({
      url: '/runtime/tasks/42/tracker/comments/resolve',
      method: 'POST',
      body: { noteId: 1, choice: 'theirs' },
    })

    await click(one('note-unsure-retry'))
    expect(calls.at(-1)).toEqual({
      url: '/runtime/tasks/42/tracker/comments/resolve',
      method: 'POST',
      body: { noteId: 2, choice: 'retry' },
    })
  })
})

describe('TaskChangeLog tracker issue history', () => {
  const emptyOptions: TaskOptions = {
    profiles: [],
    labels: [],
    milestones: [],
    assets: [],
    versions: [],
    projects: [],
  }

  it('renders read-only tracker history separately from local rows and deduplicates GameGrid-sent events', async () => {
    const localLog: ChangeEntry[] = [
      {
        id: 1,
        at: '2026-12-05T10:00:00.000Z',
        who: 'Ada',
        field: 'remote:title',
        from: { text: 'Old' },
        to: { text: 'New' },
        source: 'sent',
      },
    ]
    const events: TaskHistoryEvent[] = [
      { id: 'e1', event: 'renamed', actor: 'ada-gh', at: '2026-12-05T10:00:04.000Z', detail: 'Old -> New' },
      { id: 'e2', event: 'labeled', actor: 'lead-gh', at: '2026-12-05T10:05:00.000Z', detail: 'art' },
    ]

    await mount(
      React.createElement(TaskChangeLog, {
        log: localLog,
        logTotal: 1,
        options: emptyOptions,
        historyOverride: { trackerKind: 'github', trackerName: 'GitHub', events },
      }),
    )

    expect(all('task-log-row')).toHaveLength(1)
    const historyRows = all('task-tracker-history-row')
    // Duplicate 'renamed' sent by GameGrid was filtered out; only external 'labeled' remains
    expect(historyRows).toHaveLength(1)
    expect(historyRows[0]!.textContent).toContain('Added label “art”')
    expect(historyRows[0]!.textContent).toContain('@lead-gh')
    expect(one('task-history-from-github').textContent).toContain('from GitHub')
  })
})
