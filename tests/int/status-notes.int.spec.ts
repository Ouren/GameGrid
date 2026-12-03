/**
 * Two notes under Status on a task tied to GitHub: when GitHub's issue status isn't available (or GitHub didn't take
 * it), and, whatever state the status is in, that a label named blocked stays in GameGrid. Modules under test:
 * syncView.ts (fieldSyncs, localNoteText, heldText) and FieldNote.tsx (drawn to static markup).
 */
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { FieldNote } from '@/components/tasks/sync/FieldNote'
import { LABEL_STAYS_TEXT, fieldSyncs, heldText, localNoteText } from '@/components/tasks/sync/syncView'

const html = (sync: Parameters<typeof FieldNote>[0]['sync']) => renderToStaticMarkup(React.createElement(FieldNote, { field: 'status', label: 'Status', sync }))

describe('the Status notes', () => {
  it('says GitHub’s issue status is not available, and that open and closed still sync', () => {
    expect(localNoteText('Status', 'no-status')).toBe('Stays in GameGrid: GitHub’s issue status isn’t available here. Open and closed still sync.')
    expect(heldText([{ field: 'status', why: 'no-status' }])).toBe('Not sent: Status (GitHub’s issue status isn’t available here, or GitHub didn’t take it).')
  })

  it('carries "label stays" through every state of the status', () => {
    const base = { local: 'blocked', remote: 'blocked' }
    expect(fieldSyncs({ status: { ...base, state: 'same', labelStays: true } }).status).toEqual({ state: 'same', labelStays: true })
    expect(fieldSyncs({ status: { ...base, remote: 'todo', state: 'changed', labelStays: true } }).status).toMatchObject({ state: 'changed', labelStays: true })
    expect(fieldSyncs({ status: { ...base, state: 'local-only', note: 'no-status', labelStays: true } }).status).toMatchObject({ state: 'local', note: 'no-status', labelStays: true })
    expect(fieldSyncs({ status: { ...base, state: 'same' } }).status).toBeUndefined()
  })

  it('draws the label line under the status, with or without another note, and nothing when it does not apply', () => {
    expect(html({ state: 'same', labelStays: true })).toContain(LABEL_STAYS_TEXT)
    const both = html({ state: 'local', note: 'no-status', labelStays: true })
    expect(both).toContain('Open and closed still sync')
    expect(both).toContain(LABEL_STAYS_TEXT)
    expect(html({ state: 'same' })).toBe('')
    expect(html({ state: 'local', note: 'no-status' })).not.toContain('blocked')
    expect(LABEL_STAYS_TEXT).toContain('stays in GameGrid')
  })
})
