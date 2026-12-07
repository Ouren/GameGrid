// @vitest-environment node
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { BODY_READ_ONLY, cannotWriteText } from '@/components/tasks/github/writeText'
import { FieldNote } from '@/components/tasks/sync/FieldNote'
import { SendButton } from '@/components/tasks/sync/SendButton'
import { fieldSyncs, heldText, liveNoticeText, unmatchedAssignees, unmatchedText, localNoteText, missingFieldKeys, missingFieldsText, sendButtonState, valueText } from '@/components/tasks/sync/syncView'
import type { FieldKey, SendView } from '@/components/tasks/sync/syncView'

const view = (over: Partial<SendView> = {}): SendView => ({ tracker: 'example-owner/example-repo', linked: true, online: true, phase: 'idle', pending: [], conflicts: [], ...over })
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

describe('what the floating Send button says', () => {
  it('is quiet and inactive when there is nothing to send', () => {
    const s = sendButtonState(view())
    expect(s).toMatchObject({ kind: 'idle', inactive: true, badge: null, summaryTitle: null })
    expect(s.text).toBe('● Up to date with example-owner/example-repo')
  })

  it('counts the changes ready and names the fields', () => {
    const s = sendButtonState(view({ pending: ['description', 'status', 'labels'] }))
    expect(s).toMatchObject({ kind: 'ready', inactive: false, text: 'Send to example-owner/example-repo', badge: '3 changes', summaryTitle: 'Ready to send: 3 changes', summary: 'Description, Status, Labels' })
    expect(sendButtonState(view({ pending: ['title'] })).badge).toBe('1 change')
  })

  it('offline keeps the changes until Send, and is inactive', () => {
    const s = sendButtonState(view({ online: false, pending: ['title', 'dueDate'] }))
    expect(s).toMatchObject({ kind: 'offline', inactive: true, text: 'Offline · 2 changes kept until you Send' })
    expect(s.announce).toContain('kept until you Send')
  })

  it('sending is busy and inactive, with the count', () => {
    expect(sendButtonState(view({ phase: 'sending', pending: ['title', 'description'] }))).toMatchObject({ kind: 'sending', inactive: true, text: 'Sending 2 changes…' })
  })

  it('a conflict holds back only its own field: the other changes can still be sent', () => {
    const s = sendButtonState(view({ pending: ['status', 'labels'], conflicts: ['title'] }))
    expect(s).toMatchObject({ kind: 'ready', inactive: false, badge: '2 changes', summaryTitle: '1 conflict held back: Title', summary: 'Sending now sends Status, Labels only.', summaryIsConflict: true })
    expect(s.announce).toContain('1 conflict held back')
  })

  it('only conflicts: nothing can be sent yet', () => {
    expect(sendButtonState(view({ conflicts: ['title', 'description'] }))).toMatchObject({ kind: 'conflict', text: 'Resolve 2 conflicts first', summaryIsConflict: true })
  })

  it('a failed send says why and keeps the changes, and can be tried again', () => {
    const s = sendButtonState(view({ phase: 'failed', pending: ['title'], error: 'GitHub did not answer.' }))
    expect(s).toMatchObject({ kind: 'failed', inactive: false, text: 'Could not send · 1 change kept. Try again', summaryTitle: 'GitHub did not answer.' })
  })

  it('a sent change is shown briefly with its count', () => {
    expect(sendButtonState(view({ phase: 'sent', sentCount: 3 })).text).toBe('✓ Sent 3 changes')
  })

  it('an unlinked task offers Create on GitHub, through the same confirmation; offline it waits', () => {
    expect(sendButtonState(view({ linked: false }))).toMatchObject({ kind: 'create', inactive: false, text: 'Create on GitHub…', badge: 'in example-owner/example-repo' })
    expect(sendButtonState(view({ linked: false, online: false }))).toMatchObject({ kind: 'offline', inactive: true })
  })

  it('activates Send for pending comments even when no task fields changed, and includes comment conflicts and holds', () => {
    const onlyComments = sendButtonState(view({ pending: [], pendingComments: 2 }))
    expect(onlyComments).toMatchObject({
      kind: 'ready',
      inactive: false,
      text: 'Send to example-owner/example-repo',
      badge: '2 changes',
      summaryTitle: 'Ready to send: 2 changes',
      summary: '2 comments',
    })

    const mixed = sendButtonState(view({ pending: ['title'], pendingComments: 1 }))
    expect(mixed).toMatchObject({
      kind: 'ready',
      badge: '2 changes',
      summary: 'Title, 1 comment',
    })

    const commentConflict = sendButtonState(view({ pending: [], commentConflicts: 1 }))
    expect(commentConflict).toMatchObject({
      kind: 'conflict',
      inactive: false,
      text: 'Resolve 1 conflict first',
      summaryTitle: '1 conflict held back: 1 comment',
      summaryIsConflict: true,
    })

    const heldCommentOnly = sendButtonState(view({ heldComments: 1 }))
    expect(heldCommentOnly).toMatchObject({
      kind: 'idle',
      inactive: true,
      text: 'Nothing to send · 1 change stays here',
      summaryTitle: 'Stays in GameGrid: 1 comment',
    })
  })
})

describe('the button and the field notes as they are drawn', () => {
  it('the dock is a named region with a live announcement, and words carry every state', () => {
    const html = renderToStaticMarkup(React.createElement(SendButton, { view: view({ pending: ['description'], conflicts: ['title'] }), onSend: () => undefined, onReview: () => undefined }))
    expect(html).toContain('role="region"')
    expect(html).toContain('aria-label="Send to example-owner/example-repo"')
    expect(html).toContain('role="status"')
    expect(text(html)).toContain('1 conflict held back: Title')
    expect(text(html)).toContain('Review the conflict')
    expect(html).toContain('data-state="ready"')
  })

  it('an inactive button is marked aria-disabled, not removed, so it can still be read by keyboard', () => {
    const html = renderToStaticMarkup(React.createElement(SendButton, { view: view(), onSend: () => undefined }))
    expect(html).toContain('aria-disabled="true"')
    expect(html).not.toContain(' disabled=')
  })

  it('a field in sync has no note; a changed one says what it was; local data says so', () => {
    const note = (sync: Parameters<typeof FieldNote>[0]['sync']) => renderToStaticMarkup(React.createElement(FieldNote, { field: 'status', label: 'Status', sync, onUndo: () => undefined }))
    expect(note({ state: 'same' })).toBe('')
    expect(text(note({ state: 'changed', was: 'To do' }))).toBe('Changed here · was: To do, not sent yet. Undo')
    expect(text(note({ state: 'local' }))).toBe('Stays in GameGrid.')
  })

  it('a conflict shows both values and the two ways out', () => {
    const html = renderToStaticMarkup(React.createElement(FieldNote, { field: 'title', label: 'Title', sync: { state: 'conflict', mine: 'Jump feels floaty on tall ledges', theirs: 'Jump feels too floaty' } }))
    expect(text(html)).toBe('Yours Jump feels floaty on tall ledges On GitHub Jump feels too floaty Keep mine Use GitHub’s')
  })
})

describe('what the served sync view says about each field', () => {
  it('reads values in words: statuses, priorities, people with and without a GitHub match, labels, milestones, dates', () => {
    expect(valueText('status', 'in-progress')).toBe('In progress')
    expect(valueText('status', 'open')).toBe('Open')
    expect(valueText('status', 'cancelled')).toBe('Cancelled')
    expect(valueText('priority', 'urgent')).toBe('Urgent')
    expect(valueText('priority', 'Top')).toBe('Top')
    expect(valueText('assignees', [{ profile: 1, name: 'Ana', login: 'ana-gh' }, { profile: 2, name: 'Bo', login: null }])).toBe('Ana, Bo (no GitHub match)')
    expect(valueText('assignees', ['ana-gh'])).toBe('ana-gh')
    expect(valueText('labels', [{ id: 1, name: 'bug' }])).toBe('bug')
    expect(valueText('labels', [])).toBe('none')
    expect(valueText('milestone', { id: 3, title: 'Vertical slice' })).toBe('Vertical slice')
    expect(valueText('milestone', null)).toBe('none')
    expect(valueText('dueDate', '2026-12-04')).toBe('2026-12-04')
    expect(valueText('asset', { id: 4, name: 'hero-asset' })).toBe('hero-asset')
    expect(valueText('title', '')).toBe('(empty)')
  })

  it('says only what is not in step: changed shows what it was, a conflict both values, local-only the reason', () => {
    const s = fieldSyncs({
      title: { local: 'Mine', remote: 'Theirs', state: 'conflict' },
      status: { local: 'in-progress', remote: 'todo', state: 'changed' },
      description: { local: 'a', remote: 'a', state: 'same' },
      priority: { local: 'high', remote: null, state: 'local-only', note: 'no-field' },
    })
    expect(s.title).toEqual({ state: 'conflict', mine: 'Mine', theirs: 'Theirs' })
    expect(s.status).toEqual({ state: 'changed', was: 'To do' })
    expect(s.description).toBeUndefined()
    expect(s.priority).toEqual({ state: 'local', note: 'no-field' })
  })

  it('words the notes for what stays in GameGrid, and what a send held back', () => {
    expect(localNoteText('Version', undefined)).toBe('Stays in GameGrid.')
    expect(localNoteText('Priority', 'no-field')).toBe('Stays in GameGrid: GitHub has no “Priority” field yet.')
    expect(localNoteText('Priority', 'no-option')).toContain('has no option for this value')
    expect(localNoteText('Milestone', 'only-here')).toBe('Only in GameGrid: the repository has no such milestone.')
    expect(heldText([])).toBeNull()
    expect(heldText([{ field: 'milestone', why: 'only-here' }, { field: 'priority', why: 'no-field' }])).toBe('Not sent: Milestone (only in GameGrid: the repository has no such milestone); Priority (GitHub has no field of this name yet).')
  })

  it('a create names what it will send', () => {
    const s = sendButtonState(view({ linked: false, pending: ['title', 'description', 'labels'] }))
    expect(s).toMatchObject({ kind: 'create', badge: 'in example-owner/example-repo', summaryTitle: 'Create will send: 3 fields', summary: 'Title, Description, Labels' })
  })
})

describe('fields GameGrid cannot send yet', () => {
  it('a changed field with a held note keeps both: it is changed here, and says why it is not sent', () => {
    const s = fieldSyncs({ priority: { local: 'high', remote: null, state: 'changed', note: 'not-yet' } })
    expect(s.priority).toEqual({ state: 'changed', was: 'none', note: 'not-yet' })
    const html = renderToStaticMarkup(React.createElement(FieldNote, { field: 'priority', label: 'Priority', sync: s.priority, onUndo: () => undefined }))
    expect(text(html)).toContain('Changed here · was: none, not sent yet.')
    expect(text(html)).toContain('Not sent yet: GameGrid will send this once Issue Fields are switched on.')
  })
})

describe('one line for the fields GitHub has no field for', () => {
  const ORDER: FieldKey[] = ['priority', 'startDate', 'dueDate', 'effort', 'asset']

  it('collects only the fields with no GitHub field, in the card’s order', () => {
    const notes = fieldSyncs({
      asset: { local: null, remote: null, state: 'local-only', note: 'no-field' },
      priority: { local: 'high', remote: null, state: 'local-only', note: 'no-field' },
      effort: { local: 'M', remote: null, state: 'local-only', note: 'no-option' },
      dueDate: { local: '2026-12-04', remote: null, state: 'changed', note: 'not-yet' },
    })
    expect(missingFieldKeys(notes, ORDER)).toEqual(['priority', 'asset'])
  })

  it('says it once, naming every field', () => {
    expect(missingFieldsText([])).toBeNull()
    expect(missingFieldsText(['priority'])).toBe('GitHub has no Priority field yet, so it stays in GameGrid.')
    expect(missingFieldsText(['priority', 'startDate', 'dueDate', 'effort', 'asset'])).toBe('GitHub has no Priority, Start date, Due date, Effort or Asset fields yet, so they stay in GameGrid.')
  })

  it('fields GameGrid could not read are told once too, and never as fields GitHub lacks', () => {
    const notes = fieldSyncs({ priority: { local: 'high', remote: null, state: 'local-only', note: 'fields-not-read' } })
    expect(missingFieldKeys(notes, ORDER)).toEqual(['priority'])
    expect(missingFieldsText(['priority'], true)).toBe('GameGrid couldn’t read your GitHub fields, so Priority stays in GameGrid. See Settings > Connections > GitHub.')
    expect(missingFieldsText(['priority', 'dueDate', 'effort'], true)).toBe('GameGrid couldn’t read your GitHub fields, so Priority, Due date and Effort stay in GameGrid. See Settings > Connections > GitHub.')
    expect(localNoteText('Priority', 'fields-not-read')).not.toContain('GitHub has no')
    expect(heldText([{ field: 'priority', why: 'fields-not-read' }])).toBe('Not sent: Priority (GameGrid could not read your GitHub fields).')
  })

  it('a field of a type GameGrid cannot use keeps its own line, naming both types', () => {
    const notes = fieldSyncs({ status: { local: 'blocked', remote: null, state: 'local-only', note: 'wrong-type', fieldType: { name: 'Stage', is: 'multi_select', needs: 'single_select' } } })
    expect(missingFieldKeys(notes, ORDER)).toEqual([])
    const html = renderToStaticMarkup(React.createElement(FieldNote, { field: 'status', label: 'Status', sync: notes.status }))
    expect(text(html)).toBe('Stays in GameGrid: GitHub’s Stage field is a multi-select; GameGrid needs a single select.')
  })

  it('a field with something different to say keeps its own note', () => {
    const notes = fieldSyncs({ effort: { local: 'M', remote: null, state: 'local-only', note: 'no-option' } })
    expect(missingFieldKeys(notes, ORDER)).toEqual([])
    const html = renderToStaticMarkup(React.createElement(FieldNote, { field: 'effort', label: 'Effort', sync: notes.effort }))
    expect(text(html)).toBe('Stays in GameGrid: GitHub’s “Effort” field has no option for this value.')
  })
})

describe('what is true now outranks the last failure, and an offline answer can be tried again', () => {
  it('a failed send does not hide that the computer is offline, that nothing can be sent, or that nothing is left', () => {
    expect(sendButtonState(view({ phase: 'failed', pending: ['title'], online: false }))).toMatchObject({ kind: 'offline', inactive: true })
    expect(sendButtonState(view({ phase: 'failed', pending: ['title'], blocked: 'GitHub writes are stopped.' }))).toMatchObject({ kind: 'blocked', inactive: true })
    expect(sendButtonState(view({ phase: 'failed', error: 'x' }))).toMatchObject({ kind: 'idle', inactive: true })
    expect(sendButtonState(view({ phase: 'failed', pending: ['title'], error: 'x' }))).toMatchObject({ kind: 'failed', inactive: false })
  })

  it('offline as the computer says it blocks the button; offline as a Send learned it can be pressed again', () => {
    expect(sendButtonState(view({ online: false, pending: ['title'] }))).toMatchObject({ kind: 'offline', inactive: true, text: 'Offline · 1 change kept until you Send' })
    const learned = sendButtonState(view({ online: false, retryable: true, pending: ['title'] }))
    expect(learned).toMatchObject({ kind: 'offline', inactive: false })
    expect(learned.text).toBe('Offline · 1 change kept until you Send. Try again')
    expect(sendButtonState(view({ linked: false, online: false, retryable: true }))).toMatchObject({ kind: 'offline', inactive: false })
  })

  it('a task that could not be created says so in its own words', () => {
    expect(sendButtonState(view({ linked: false, phase: 'failed', error: 'x' }))).toMatchObject({ kind: 'failed', text: 'Could not create the issue. Try again' })
  })
})

describe('Create on a task that cannot be written to now (signed out, no grant)', () => {
  it('stays on screen, blocked, with the reason and where to fix it', () => {
    const blocked = cannotWriteText('signed-out')
    const s = sendButtonState(view({ linked: false, pending: ['title'], blocked }))
    expect(s).toMatchObject({ kind: 'blocked', inactive: true, text: 'Can’t create now · this task is kept' })
    expect(s.summaryTitle).toContain('signed out of GitHub')
    expect(s.summaryTitle).toContain('Settings, Connections, GitHub')
    expect(cannotWriteText('no-grant')).toContain('Allow it under Settings, Connections, GitHub')
    expect(cannotWriteText('grant-unknown')).toContain('couldn’t check')
  })
})

describe('the notice of the last Send follows what is true now', () => {
  const last = { held: [{ field: 'title' as const, why: 'conflict' as never }, { field: 'description' as const, why: 'cut' as const }], conflict: true }
  it('drops a field that was settled and the conflict line, and is gone when none is left', () => {
    const before = liveNoticeText(last, { pending: ['description'], conflicts: ['title'], held: [{ field: 'description' }] })
    expect(before).toContain('GitHub changed some of these fields too')
    expect(before).toContain('Description')
    const after = liveNoticeText(last, { pending: ['description'], conflicts: [], held: [{ field: 'description' }] })
    expect(after).not.toContain('GitHub changed')
    expect(after).not.toContain('Title')
    expect(after).toContain('Description')
    expect(liveNoticeText(last, { pending: [], conflicts: [], held: [] })).toBeNull()
  })
})

describe('what the button says when the only changes are held in GameGrid', () => {
  it('says nothing is sent and what stays, quietly; "Up to date" only when nothing differs', () => {
    const s = sendButtonState(view({ held: ['description'] }))
    expect(s).toMatchObject({ kind: 'idle', inactive: true, text: 'Nothing to send · 1 change stays here', summaryTitle: 'Stays in GameGrid: Description' })
    expect(sendButtonState(view({ held: ['description', 'effort'] })).text).toBe('Nothing to send · 2 changes stay here')
    expect(sendButtonState(view()).text).toContain('Up to date')
  })
})

describe('a ticked profile with no GitHub user', () => {
  const fields = { assignees: { local: [{ profile: 1, name: 'Ouren', login: null }, { profile: 2, name: 'Sam', login: 'sam' }] } }
  it('is named, whatever the state of the field', () => {
    expect(unmatchedAssignees(fields)).toEqual(['Ouren'])
    expect(unmatchedAssignees(undefined)).toEqual([])
    expect(unmatchedAssignees({ assignees: { local: 'x' } })).toEqual([])
    expect(unmatchedText(['Ouren'])).toBe('Ouren isn’t matched to a GitHub user, so this stays in GameGrid.')
    expect(unmatchedText(['Ouren', 'Sam'])).toBe('Ouren and Sam aren’t matched to GitHub users, so they stay in GameGrid.')
    expect(unmatchedText([])).toBeNull()
  })
})

describe('cut hold copy distinguishes descriptions from custom text fields', () => {
  it('explains length/incomplete read for description and 256/line-break/hidden-character limits for custom fields', () => {
    expect(localNoteText('Description', 'cut')).toBe('Not sent: this description is too long or was not read in full — edit it on GitHub.')
    expect(localNoteText('Effort', 'cut')).toBe('Not sent: this value is over 256 characters, has line breaks, or has hidden characters.')
    expect(localNoteText('Version', 'cut')).toBe('Not sent: this value is over 256 characters, has line breaks, or has hidden characters.')

    expect(heldText([{ field: 'description', why: 'cut' }, { field: 'effort', why: 'cut' }])).toBe(
      'Not sent: Description (too long or not read in full: edit it on GitHub); Effort (over 256 characters, has line breaks, or has hidden characters).',
    )
    expect(BODY_READ_ONLY.cut).toBe('This description is too long or wasn’t read in full. Edit it on GitHub.')
  })
})
