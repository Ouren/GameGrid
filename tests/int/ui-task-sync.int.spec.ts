// @vitest-environment node
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { FieldNote } from '@/components/tasks/sync/FieldNote'
import { SendButton } from '@/components/tasks/sync/SendButton'
import { sendButtonState } from '@/components/tasks/sync/syncView'
import type { SendView } from '@/components/tasks/sync/syncView'

const view = (over: Partial<SendView> = {}): SendView => ({ tracker: 'example-owner/example-repo', linked: true, online: true, phase: 'idle', pending: [], conflicts: [], ...over })
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

describe('what the floating Send button says', () => {
  it('is quiet and inactive when there is nothing to send', () => {
    const s = sendButtonState(view())
    expect(s).toMatchObject({ kind: 'idle', inactive: true, badge: null, summaryTitle: null })
    expect(s.text).toBe('● Up to date with example-owner/example-repo')
  })

  it('counts the changes ready and names the fields', () => {
    const s = sendButtonState(view({ pending: ['body', 'status', 'labels'] }))
    expect(s).toMatchObject({ kind: 'ready', inactive: false, text: 'Send to example-owner/example-repo', badge: '3 changes', summaryTitle: 'Ready to send: 3 changes', summary: 'Description, Status, Labels' })
    expect(sendButtonState(view({ pending: ['title'] })).badge).toBe('1 change')
  })

  it('offline keeps the changes until Send, and is inactive', () => {
    const s = sendButtonState(view({ online: false, pending: ['title', 'dueDate'] }))
    expect(s).toMatchObject({ kind: 'offline', inactive: true, text: 'Offline · 2 changes kept until you Send' })
    expect(s.announce).toContain('kept until you Send')
  })

  it('sending is busy and inactive, with the count', () => {
    expect(sendButtonState(view({ phase: 'sending', pending: ['title', 'body'] }))).toMatchObject({ kind: 'sending', inactive: true, text: 'Sending 2 changes…' })
  })

  it('a conflict holds back only its own field: the other changes can still be sent', () => {
    const s = sendButtonState(view({ pending: ['status', 'labels'], conflicts: ['title'] }))
    expect(s).toMatchObject({ kind: 'ready', inactive: false, badge: '2 changes', summaryTitle: '1 conflict held back: Title', summary: 'Sending now sends Status, Labels only.', summaryIsConflict: true })
    expect(s.announce).toContain('1 conflict held back')
  })

  it('only conflicts: nothing can be sent yet', () => {
    expect(sendButtonState(view({ conflicts: ['title', 'body'] }))).toMatchObject({ kind: 'ready', inactive: true, text: 'Resolve 2 conflicts first', summaryIsConflict: true })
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
})

describe('the button and the field notes as they are drawn', () => {
  it('the dock is a named region with a live announcement, and words carry every state', () => {
    const html = renderToStaticMarkup(React.createElement(SendButton, { view: view({ pending: ['body'], conflicts: ['title'] }), onSend: () => undefined, onReview: () => undefined }))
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
    expect(text(note({ state: 'changed', was: 'To do' }))).toBe('Changed here · was: To do, not sent yet Undo')
    expect(text(note({ state: 'local' }))).toBe('Stays in GameGrid.')
  })

  it('a conflict shows both values and the two ways out', () => {
    const html = renderToStaticMarkup(React.createElement(FieldNote, { field: 'title', label: 'Title', sync: { state: 'conflict', mine: 'Jump feels floaty on tall ledges', theirs: 'Jump feels too floaty' } }))
    expect(text(html)).toBe('Yours Jump feels floaty on tall ledges On GitHub Jump feels too floaty Keep mine Use GitHub’s')
  })
})
