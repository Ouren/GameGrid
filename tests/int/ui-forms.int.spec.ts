import { describe, expect, it } from 'vitest'

import { customFieldsToSend } from '@/components/app/CustomFieldsForm'
import type { FieldDef } from '@/components/app/CustomFieldsForm'
import { explain } from '@/components/app/serverHelpers'
import { getSchema } from '@tiptap/core'

import { cleanNoteDoc, noteExtensions } from '@/components/app/noteEditor'
import { NoteBodyError, validateNoteBody } from '@/model/noteBody'

const defs: FieldDef[] = [
  { key: 'platform', label: 'Platform', type: 'select', options: ['pc', 'console'], required: true },
  { key: 'budget', label: 'Budget', type: 'number' },
  { key: 'ref', label: 'Reference', type: 'url' },
]

describe('custom fields on a form', () => {
  it('sends nothing at all when there are no definitions', () => {
    expect(customFieldsToSend([], { a: 1 }, { a: 2 })).toBeUndefined()
  })

  it('sends typed values, null for a cleared value, and skips untouched empty fields', () => {
    expect(customFieldsToSend(defs, { platform: 'pc', budget: 5 }, { platform: 'console' })).toEqual({ platform: 'console', budget: null })
    expect(customFieldsToSend(defs, {}, { platform: 'pc', ref: '' })).toEqual({ platform: 'pc' })
    expect(customFieldsToSend(defs, undefined, {})).toEqual({})
  })
})

describe('explaining a failed save', () => {
  it('maps custom field issues and Payload validation errors to field keys', () => {
    expect(explain({ issues: [{ path: 'platform', message: 'is required' }] }, 'x').fieldErrors).toEqual({ platform: 'is required' })
    const e = explain({ data: { errors: [{ path: 'customFields.ref', message: 'must be an http(s) URL' }, { path: 'title', message: 'Required' }] } }, 'x')
    expect(e.fieldErrors).toEqual({ ref: 'must be an http(s) URL', title: 'Required' })
    expect(e.error).toBe('Please fix the highlighted fields.')
  })

  it('shows a problem with no input to sit under as the main message', () => {
    const e = explain({ issues: [{ path: 'surprise, other', message: 'This field is not defined for this kind of item.' }] }, 'x')
    expect(e.error).toBe('This field is not defined for this kind of item.')
    expect(explain({ data: { errors: [{ path: 'customFields', message: 'must be an object' }] } }, 'x').error).toBe('must be an object')
  })

  it('falls back to the general sentence for anything else', () => {
    expect(explain(new Error('boom'), 'Could not save.')).toEqual({ error: 'Could not save.', fieldErrors: {} })
    expect(explain(null, 'Could not save.').error).toBe('Could not save.')
  })
})

describe('note bodies the editor produces', () => {
  const para = (text: string, marks?: object[]) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text, ...(marks ? { marks } : {}) }] }] })

  it('accepts what the editor can make', () => {
    expect(() => validateNoteBody(para('hello', [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://example.com', target: '_blank', rel: 'noopener noreferrer' } }]))).not.toThrow()
  })

  it('refuses script links, images and unknown marks', () => {
    expect(() => validateNoteBody(para('x', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]))).toThrow(NoteBodyError)
    expect(() => validateNoteBody({ type: 'doc', content: [{ type: 'image', attrs: { src: 'http://x/y.png' } }] })).toThrow(NoteBodyError)
    expect(() => validateNoteBody(para('x', [{ type: 'underline' }]))).toThrow(NoteBodyError)
  })
})

describe('a note made in the editor passes the server schema', () => {
  const schema = getSchema(noteExtensions('Write a note'))
  const link = (href: string) => schema.marks.link.create({ href })
  const doc = (...marks: ReturnType<typeof link>[]) => schema.node('doc', null, [schema.node('paragraph', null, [schema.text('docs link', marks)])]).toJSON() as Record<string, unknown>

  it("accepts the editor's raw link with title: null, and cleanNoteDoc still removes it", () => {
    const raw = doc(link('https://example.com/docs'))
    expect(JSON.stringify(raw)).toContain('"title":null')
    expect(() => validateNoteBody(raw)).not.toThrow()
    expect(() => validateNoteBody(cleanNoteDoc(raw))).not.toThrow()
    expect(JSON.stringify(cleanNoteDoc(raw))).not.toContain('title')
  })

  it('keeps links with other marks, mailto links, and does not change a document without links', () => {
    const bold = schema.marks.bold.create()
    expect(() => validateNoteBody(cleanNoteDoc(doc(bold, link('mailto:me@example.com'))))).not.toThrow()
    const plain = schema.node('doc', null, [schema.node('heading', { level: 2 }, [schema.text('Title')]), schema.node('bulletList', null, [schema.node('listItem', null, [schema.node('paragraph', null, [schema.text('one')])])])]).toJSON() as Record<string, unknown>
    expect(cleanNoteDoc(plain)).toEqual(plain)
    expect(() => validateNoteBody(plain)).not.toThrow()
  })

  it('still refuses an unsafe link', () => {
    expect(() => validateNoteBody(cleanNoteDoc(doc(link('javascript:alert(1)'))))).toThrow(NoteBodyError)
  })
})
