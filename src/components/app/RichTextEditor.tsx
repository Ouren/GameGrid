'use client'

import { Alert, Button, Group, TextInput } from '@mantine/core'
import { EditorContent, useEditor } from '@tiptap/react'
import React, { useState, useTransition } from 'react'

import { NoteBodyError, isSafeHref, validateNoteBody } from '@/model/noteBody'

import { cleanNoteDoc, noteExtensions } from './noteEditor'
import { Tip } from './Tip'

/** The formatted-text editor of notes and task descriptions. Its schema and its check are the server's. */
export function RichTextEditor({ initial, submitLabel, placeholder, onSubmit, onCancel, id, keepContent = false, allowEmpty = false, footerExtra }: { initial?: Record<string, unknown>; submitLabel: string; placeholder: string; onSubmit: (doc: Record<string, unknown>) => Promise<string | null>; onCancel?: () => void; id: string; /** Keep the text after saving (editing a stored document, not posting). */ keepContent?: boolean; allowEmpty?: boolean; /** Optional inline control beside the submit/cancel buttons (e.g. "Comment on <tracker>"). */ footerExtra?: React.ReactNode }) {
  const [error, setError] = useState<string | null>(null)
  const [linking, setLinking] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const editor = useEditor({
    extensions: noteExtensions(placeholder),
    content: initial,
    immediatelyRender: false,
    editorProps: { attributes: { 'data-testid': 'note-editor', role: 'textbox', 'aria-multiline': 'true', 'aria-label': placeholder, style: 'min-height: 72px; padding: 6px 8px; outline-offset: 2px' } },
  })
  if (!editor) return null

  const btn = (label: string, testid: string, active: boolean, run: () => void, tip: string) => (
    <Tip label={tip}>
      <Button type="button" size="compact-sm" variant={active ? 'filled' : 'default'} aria-pressed={active} aria-label={label} data-testid={testid} onClick={run}>
        {label}
      </Button>
    </Tip>
  )

  const applyLink = () => {
    const url = (linking ?? '').trim()
    if (!url) {
      editor.chain().focus().unsetLink().run()
      setLinking(null)
      return
    }
    if (!isSafeHref(url)) return setError('Links must start with http://, https:// or mailto:.')
    setError(null)
    editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
    setLinking(null)
  }

  const submit = () =>
    start(async () => {
      setError(null)
      if (editor.isEmpty && !allowEmpty) return setError('Write something first.')
      const doc = cleanNoteDoc(editor.getJSON() as Record<string, unknown>)
      try {
        validateNoteBody(doc)
      } catch (e) {
        return setError(e instanceof NoteBodyError ? e.message : 'This note cannot be saved.')
      }
      const err = await onSubmit(doc)
      if (err) setError(err)
      else if (!keepContent) editor.commands.clearContent()
    })

  return (
    <div data-testid={id}>
      <Group gap={4} mb={4} role="toolbar" aria-label="Formatting">
        {btn('Bold', 'note-bold', editor.isActive('bold'), () => editor.chain().focus().toggleBold().run(), 'Bold text (Ctrl or Cmd + B)')}
        {btn('Italic', 'note-italic', editor.isActive('italic'), () => editor.chain().focus().toggleItalic().run(), 'Italic text (Ctrl or Cmd + I)')}
        {btn('Strike', 'note-strike', editor.isActive('strike'), () => editor.chain().focus().toggleStrike().run(), 'Strikethrough')}
        {btn('Code', 'note-code', editor.isActive('code'), () => editor.chain().focus().toggleCode().run(), 'Code within a line')}
        {btn('Bullets', 'note-bullets', editor.isActive('bulletList'), () => editor.chain().focus().toggleBulletList().run(), 'Bulleted list')}
        {btn('Numbers', 'note-numbered', editor.isActive('orderedList'), () => editor.chain().focus().toggleOrderedList().run(), 'Numbered list')}
        {btn('Quote', 'note-quote', editor.isActive('blockquote'), () => editor.chain().focus().toggleBlockquote().run(), 'Quoted block')}
        {btn('Link', 'note-link', editor.isActive('link'), () => setLinking(editor.getAttributes('link').href ?? ''), 'Select some text, then give it a web or email link')}
      </Group>
      {linking !== null ? (
        <Group gap={4} mb={4} align="flex-end">
          <TextInput size="xs" label="Link address" description="http://, https:// or mailto:. Leave empty to remove the link." placeholder="https://" data-testid="note-link-url" value={linking} onChange={(e) => setLinking(e.currentTarget.value)} />
          <Button type="button" size="compact-sm" onClick={applyLink} data-testid="note-link-apply">
            Set link
          </Button>
          <Button type="button" size="compact-sm" variant="subtle" onClick={() => setLinking(null)}>
            Cancel
          </Button>
        </Group>
      ) : null}
      <div style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 4 }}>
        <EditorContent editor={editor} />
      </div>
      {error ? (
        <Alert color="red" role="alert" mt={4} data-testid="note-error">
          {error}
        </Alert>
      ) : null}
      <Group mt={4} gap="xs" wrap="wrap" align="center">
        <Button type="button" size="compact-md" loading={pending} onClick={submit} data-testid="note-submit">
          {submitLabel}
        </Button>
        {onCancel ? (
          <Button type="button" size="compact-md" variant="subtle" onClick={onCancel} data-testid="note-cancel">
            Cancel
          </Button>
        ) : null}
        {footerExtra}
      </Group>
    </div>
  )
}

/** A saved document, drawn by Tiptap itself from its JSON (never from HTML text). */
export function RichTextView({ doc, testId = 'note-body' }: { doc: Record<string, unknown>; testId?: string }) {
  const editor = useEditor({ extensions: noteExtensions(undefined, false), content: doc, editable: false, immediatelyRender: false, editorProps: { attributes: { 'data-testid': testId } } })
  return <EditorContent editor={editor} />
}
