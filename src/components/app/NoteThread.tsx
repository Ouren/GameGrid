'use client'

import { Alert, Button, Group, Stack, Text, TextInput } from '@mantine/core'
import { EditorContent, useEditor } from '@tiptap/react'
import { useRouter } from 'next/navigation'
import React, { useMemo, useState, useTransition } from 'react'

import { NoteBodyError, isSafeHref, validateNoteBody } from '@/model/noteBody'

import { createNote, deleteNote, editNote } from './noteActions'
import { cleanNoteDoc, noteExtensions } from './noteEditor'

export interface NoteView {
  id: number
  parentId: number | null
  /** The ProseMirror JSON; null for a deleted note. */
  body: Record<string, unknown> | null
  deleted: boolean
  authorId: number | null
  authorName: string
  createdAt: string
  updatedAt: string
}

/** A saved note, drawn by Tiptap itself from its JSON (never from HTML text). */
function NoteBody({ doc }: { doc: Record<string, unknown> }) {
  const editor = useEditor({ extensions: noteExtensions(undefined, false), content: doc, editable: false, immediatelyRender: false, editorProps: { attributes: { 'data-testid': 'note-body' } } })
  return <EditorContent editor={editor} />
}

function Composer({ initial, submitLabel, placeholder, onSubmit, onCancel, id }: { initial?: Record<string, unknown>; submitLabel: string; placeholder: string; onSubmit: (doc: Record<string, unknown>) => Promise<string | null>; onCancel?: () => void; id: string }) {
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

  const btn = (label: string, testid: string, active: boolean, run: () => void) => (
    <Button type="button" size="compact-sm" variant={active ? 'filled' : 'default'} aria-pressed={active} aria-label={label} data-testid={testid} onClick={run}>
      {label}
    </Button>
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
      if (editor.isEmpty) return setError('Write something first.')
      const doc = cleanNoteDoc(editor.getJSON() as Record<string, unknown>)
      try {
        validateNoteBody(doc)
      } catch (e) {
        return setError(e instanceof NoteBodyError ? e.message : 'This note cannot be saved.')
      }
      const err = await onSubmit(doc)
      if (err) setError(err)
      else editor.commands.clearContent()
    })

  return (
    <div data-testid={id}>
      <Group gap={4} mb={4} role="toolbar" aria-label="Formatting">
        {btn('Bold', 'note-bold', editor.isActive('bold'), () => editor.chain().focus().toggleBold().run())}
        {btn('Italic', 'note-italic', editor.isActive('italic'), () => editor.chain().focus().toggleItalic().run())}
        {btn('Strike', 'note-strike', editor.isActive('strike'), () => editor.chain().focus().toggleStrike().run())}
        {btn('Code', 'note-code', editor.isActive('code'), () => editor.chain().focus().toggleCode().run())}
        {btn('Bullets', 'note-bullets', editor.isActive('bulletList'), () => editor.chain().focus().toggleBulletList().run())}
        {btn('Numbers', 'note-numbered', editor.isActive('orderedList'), () => editor.chain().focus().toggleOrderedList().run())}
        {btn('Quote', 'note-quote', editor.isActive('blockquote'), () => editor.chain().focus().toggleBlockquote().run())}
        {btn('Link', 'note-link', editor.isActive('link'), () => setLinking(editor.getAttributes('link').href ?? ''))}
      </Group>
      {linking !== null ? (
        <Group gap={4} mb={4} align="flex-end">
          <TextInput size="xs" label="Link address" placeholder="https://" data-testid="note-link-url" value={linking} onChange={(e) => setLinking(e.currentTarget.value)} />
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
      <Group mt={4} gap="xs">
        <Button type="button" size="compact-md" loading={pending} onClick={submit} data-testid="note-submit">
          {submitLabel}
        </Button>
        {onCancel ? (
          <Button type="button" size="compact-md" variant="subtle" onClick={onCancel} data-testid="note-cancel">
            Cancel
          </Button>
        ) : null}
      </Group>
    </div>
  )
}

/** Threaded notes on an asset or a version: write, reply, edit and delete your own. */
export function NoteThread({ targetType, targetId, notes, me }: { targetType: 'assets' | 'versions'; targetId: number; notes: NoteView[]; me: number | null }) {
  const router = useRouter()
  const [replying, setReplying] = useState<number | null>(null)
  const [editing, setEditing] = useState<number | null>(null)
  const [confirming, setConfirming] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()

  const children = useMemo(() => {
    const m = new Map<number | null, NoteView[]>()
    for (const n of notes) m.set(n.parentId, [...(m.get(n.parentId) ?? []), n])
    return m
  }, [notes])

  const send = async (parentId: number | null, doc: Record<string, unknown>) => {
    const r = await createNote({ targetType, targetId, parentId, body: doc })
    if (!r.ok) return r.error
    setReplying(null)
    router.refresh()
    return null
  }
  const remove = (id: number) =>
    start(async () => {
      const r = await deleteNote(id)
      setConfirming(null)
      if (r.ok) router.refresh()
      else setError(r.error)
    })

  const render = (n: NoteView, depth: number): React.ReactNode => {
    const mine = me !== null && n.authorId === me
    const kids = children.get(n.id) ?? []
    return (
      <li key={n.id} style={{ marginLeft: Math.min(depth, 4) * 20, listStyle: 'none', marginTop: 8 }} data-testid="note" data-id={n.id} data-deleted={n.deleted ? 'true' : 'false'} data-depth={depth}>
        <div style={{ borderLeft: '2px solid var(--mantine-color-default-border)', paddingLeft: 8 }}>
          <Group gap={6}>
            <Text span fw={600} size="sm" data-testid="note-author">
              {n.authorName}
            </Text>
            <time dateTime={n.createdAt} data-testid="note-time" style={{ fontSize: 12, opacity: 0.8 }}>
              {new Date(n.createdAt).toLocaleString()}
            </time>
            {n.updatedAt !== n.createdAt && !n.deleted ? (
              <Text span size="xs" c="dimmed">
                (edited)
              </Text>
            ) : null}
          </Group>
          {n.deleted ? (
            <Text size="sm" fs="italic" data-testid="note-deleted">
              note deleted
            </Text>
          ) : editing === n.id && n.body ? (
            <Composer
              id="note-edit-form"
              initial={n.body}
              submitLabel="Save note"
              placeholder="Edit your note"
              onCancel={() => setEditing(null)}
              onSubmit={async (doc) => {
                const r = await editNote(n.id, doc)
                if (!r.ok) return r.error
                setEditing(null)
                router.refresh()
                return null
              }}
            />
          ) : n.body ? (
            // Keyed by the edit time: a Tiptap editor keeps its first content, so an edited note remounts it.
            <NoteBody key={n.updatedAt} doc={n.body} />
          ) : null}
          {!n.deleted && editing !== n.id ? (
            <Group gap={4}>
              <Button size="compact-sm" variant="subtle" data-testid="note-reply" aria-label={`Reply to ${n.authorName}`} onClick={() => setReplying(replying === n.id ? null : n.id)}>
                Reply
              </Button>
              {mine ? (
                <>
                  <Button size="compact-sm" variant="subtle" data-testid="note-edit" aria-label="Edit your note" onClick={() => setEditing(n.id)}>
                    Edit
                  </Button>
                  {confirming === n.id ? (
                    <>
                      <Text span size="sm">
                        Delete this note?
                      </Text>
                      <Button size="compact-sm" color="red" loading={pending} data-testid="note-delete-confirm" onClick={() => remove(n.id)}>
                        Yes, delete
                      </Button>
                      <Button size="compact-sm" variant="subtle" onClick={() => setConfirming(null)}>
                        Keep
                      </Button>
                    </>
                  ) : (
                    <Button size="compact-sm" variant="subtle" color="red" data-testid="note-delete" aria-label="Delete your note" onClick={() => setConfirming(n.id)}>
                      Delete
                    </Button>
                  )}
                </>
              ) : null}
            </Group>
          ) : null}
          {replying === n.id ? <Composer id="note-reply-form" submitLabel="Post reply" placeholder="Write a reply" onCancel={() => setReplying(null)} onSubmit={(doc) => send(n.id, doc)} /> : null}
        </div>
        {kids.length > 0 ? <ul style={{ margin: 0, padding: 0 }}>{kids.map((k) => render(k, depth + 1))}</ul> : null}
      </li>
    )
  }

  const roots = children.get(null) ?? []
  return (
    <Stack gap="sm" data-testid="note-thread">
      {roots.length === 0 ? (
        <Text size="sm" data-testid="note-empty">
          No notes yet.
        </Text>
      ) : (
        <ul aria-label="Notes" style={{ margin: 0, padding: 0 }}>
          {roots.map((n) => render(n, 0))}
        </ul>
      )}
      {error ? (
        <Text size="sm" c="red" role="alert" data-testid="note-delete-error">
          {error}
        </Text>
      ) : null}
      <Composer id="note-new" submitLabel="Add note" placeholder="Write a note" onSubmit={(doc) => send(null, doc)} />
    </Stack>
  )
}
