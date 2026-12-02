'use client'

import { Avatar, Button, Group, Stack, Text } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useMemo, useState, useTransition } from 'react'

import { createNote, deleteNote, editNote } from './noteActions'
import { noteAge, wasEdited } from './noteTime'
import { Hint } from './PageHeader'
import { RichTextEditor, RichTextView } from './RichTextEditor'

export type NoteTargetType = 'assets' | 'versions' | 'tasks'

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

/** Threaded notes (comments) on an asset, a version or a task: write, reply, edit and delete your own. */
export function NoteThread({ targetType, targetId, notes, me, noun = 'note' }: { targetType: NoteTargetType; targetId: number; notes: NoteView[]; me: number | null; /** What the page calls them: tasks say comments, assets and versions say notes. */ noun?: 'note' | 'comment' }) {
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
      <li key={n.id} className="gg-note" style={{ marginLeft: Math.min(depth, 4) * 16 }} data-testid="note" data-id={n.id} data-deleted={n.deleted ? 'true' : 'false'} data-depth={depth}>
        <div className={`gg-note-card${mine && !n.deleted ? ' gg-note-mine' : ''}`}>
          <Group gap={8} wrap="nowrap" align="center" className="gg-note-head">
            <Avatar size={24} radius="xl" name={n.authorName} color="initials" aria-hidden="true" />
            <Text span fw={600} size="sm" data-testid="note-author">
              {n.authorName}
            </Text>
            <time dateTime={n.createdAt} data-testid="note-time" title={new Date(n.createdAt).toLocaleString()} className="gg-note-time">
              {noteAge(n.createdAt)}
            </time>
            {wasEdited(n.createdAt, n.updatedAt) && !n.deleted ? (
              <Text span size="xs" c="dimmed" title={`Edited ${new Date(n.updatedAt).toLocaleString()}`}>
                (edited)
              </Text>
            ) : null}
          </Group>
          {n.deleted ? (
            <Text size="sm" fs="italic" c="dimmed" data-testid="note-deleted">
              {noun} deleted
            </Text>
          ) : editing === n.id && n.body ? (
            <RichTextEditor
              id="note-edit-form"
              initial={n.body}
              submitLabel={`Save ${noun}`}
              placeholder={`Edit your ${noun}`}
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
            <RichTextView key={n.updatedAt} doc={n.body} />
          ) : null}
          {!n.deleted && editing !== n.id ? (
            <Group gap={4}>
              <Button size="compact-sm" variant="subtle" data-testid="note-reply" aria-label={`Reply to ${n.authorName}`} onClick={() => setReplying(replying === n.id ? null : n.id)}>
                Reply
              </Button>
              {mine ? (
                <>
                  <Button size="compact-sm" variant="subtle" data-testid="note-edit" aria-label={`Edit your ${noun}`} onClick={() => setEditing(n.id)}>
                    Edit
                  </Button>
                  {confirming === n.id ? (
                    <>
                      <Text span size="sm">
                        Delete this {noun}?
                      </Text>
                      <Button size="compact-sm" color="red" loading={pending} data-testid="note-delete-confirm" onClick={() => remove(n.id)}>
                        Yes, delete
                      </Button>
                      <Button size="compact-sm" variant="subtle" onClick={() => setConfirming(null)}>
                        Keep
                      </Button>
                      {kids.length > 0 ? <Hint>It has replies, so they stay and this {noun} shows as deleted.</Hint> : null}
                    </>
                  ) : (
                    <Button size="compact-sm" variant="subtle" color="red" data-testid="note-delete" aria-label={`Delete your ${noun}`} onClick={() => setConfirming(n.id)}>
                      Delete
                    </Button>
                  )}
                </>
              ) : null}
            </Group>
          ) : null}
          {replying === n.id ? <RichTextEditor id="note-reply-form" submitLabel="Post reply" placeholder="Write a reply" onCancel={() => setReplying(null)} onSubmit={(doc) => send(n.id, doc)} /> : null}
        </div>
        {kids.length > 0 ? <ul style={{ margin: 0, padding: 0 }}>{kids.map((k) => render(k, depth + 1))}</ul> : null}
      </li>
    )
  }

  const roots = children.get(null) ?? []
  return (
    <Stack gap="sm" data-testid="note-thread">
      {roots.length === 0 ? (
        <>
          <Text size="sm" data-testid="note-empty">
            No {noun}s yet.
          </Text>
          <Hint>Write the first one in the box below.</Hint>
        </>
      ) : (
        <ul aria-label={`${noun === 'comment' ? 'Comments' : 'Notes'} (${notes.filter((n) => !n.deleted).length})`} className="gg-notes">
          {roots.map((n) => render(n, 0))}
        </ul>
      )}
      {error ? (
        <Text size="sm" c="red" role="alert" data-testid="note-delete-error">
          {error}
        </Text>
      ) : null}
      <div className="gg-note-new">
        <RichTextEditor id="note-new" submitLabel={`Add ${noun}`} placeholder={`Write a ${noun}`} onSubmit={(doc) => send(null, doc)} />
      </div>
    </Stack>
  )
}
