'use client'

import { Avatar, Button, Checkbox, Group, Stack, Text } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useMemo, useState } from 'react'

import {
  buildQuotedReplyDoc,
  commentAuthorLabel,
  commentBadgeOf,
  type CommentChipTone,
  type CommentSyncBadgeView,
} from '@/components/tasks/sync/commentSyncView'
import { useOptionalTaskSync } from '@/components/tasks/sync/TaskSync'
import { describeTracker } from '@/tasks/providers/tracker'
import type { CommentSyncState, TaskCommentSyncItem } from '@/tasks/sync/screenTypes'
import { formatTimecode, type NoteAnnotation } from '@/model/noteAnnotation'

import { ConfirmAction } from './ConfirmAction'
import { EmptyState } from './EmptyState'
import { createNote, deleteNote, editNote } from './noteActions'
import { noteAge, wasEdited } from './noteTime'
import { RichTextEditor, RichTextView } from './RichTextEditor'
import { apiSend } from './taskApi'

export type NoteTargetType = 'assets' | 'versions' | 'tasks'

export interface NoteView {
  id: number
  parentId: number | null
  /** The ProseMirror JSON; null for a deleted note. */
  body: Record<string, unknown> | null
  annotation?: NoteAnnotation | null
  deleted: boolean
  authorId: number | null
  authorName: string
  createdAt: string
  updatedAt: string
}

export interface NoteCommentSyncOverride {
  trackerName: string
  capabilities: { comments: boolean }
  items: TaskCommentSyncItem[]
  profiles?: readonly { id: number; name: string }[]
  onChanged?: () => Promise<void> | void
}

const CHIP_STYLES: Record<CommentChipTone, { borderColor: string; background: string; color: string }> = {
  ok: { borderColor: 'var(--mantine-color-default-border)', background: 'var(--gg-ok-bg)', color: 'var(--gg-ok)' },
  warn: { borderColor: 'var(--gg-warn-bd)', background: 'var(--gg-warn-bg)', color: 'var(--gg-warn)' },
  bad: { borderColor: 'var(--gg-bad-bd)', background: 'var(--gg-bad-bg)', color: 'var(--gg-bad)' },
  info: { borderColor: 'var(--mantine-color-default-border)', background: 'var(--gg-tint)', color: 'var(--mantine-color-text)' },
  muted: { borderColor: 'var(--mantine-color-default-border)', background: 'transparent', color: 'var(--mantine-color-dimmed)' },
}

function CommentSyncChip({ badge, state }: { badge: CommentSyncBadgeView; state: CommentSyncState }) {
  const st = CHIP_STYLES[badge.tone]
  return (
    <span
      data-testid="note-sync-badge"
      data-sync-state={state}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '0 6px',
        border: `1px solid ${st.borderColor}`,
        borderRadius: 999,
        fontSize: 11,
        fontWeight: 600,
        lineHeight: '16px',
        whiteSpace: 'nowrap',
        background: st.background,
        color: st.color,
      }}
    >
      <span aria-hidden="true">{badge.glyph}</span>
      <span>{badge.label}</span>
    </span>
  )
}

/** Threaded notes (comments) on an asset, a version or a task: write, reply, edit and delete your own. */
export function NoteThread({
  targetType,
  targetId,
  notes,
  me,
  noun = 'note',
  commentSync,
  onSelectAnnotation,
  activeAnnotationNoteId,
  pendingAnnotation,
  onClearPendingAnnotation,
  composerRef,
}: {
  targetType: NoteTargetType
  targetId: number
  notes: NoteView[]
  me: number | null
  /** What the page calls them: tasks say comments, assets and versions say notes. */
  noun?: 'note' | 'comment'
  /** Optional explicit tracker comment sync state (used in isolated tests; TaskPage uses TaskSyncProvider). */
  commentSync?: NoteCommentSyncOverride
  onSelectAnnotation?: (annotation: NoteAnnotation, noteId: number) => void
  activeAnnotationNoteId?: number | null
  pendingAnnotation?: NoteAnnotation | null
  onClearPendingAnnotation?: () => void
  composerRef?: React.RefObject<HTMLDivElement | null>
}) {
  const router = useRouter()
  const taskSync = useOptionalTaskSync()
  const [replying, setReplying] = useState<number | null>(null)
  const [replyInitial, setReplyInitial] = useState<{ key: number; doc?: Record<string, unknown> }>({ key: 0 })
  const [editing, setEditing] = useState<number | null>(null)
  const [confirming, setConfirming] = useState<number | null>(null)
  const [newOptIn, setNewOptIn] = useState(false)
  const [replyOptIn, setReplyOptIn] = useState(false)
  const [busyNote, setBusyNote] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  const activeTracker = commentSync
    ? { name: commentSync.trackerName, capabilities: commentSync.capabilities, unavailable: false }
    : taskSync?.linked
      ? (taskSync.sync?.tracker ?? null)
      : null
  const commentsEnabled = Boolean(
    targetType === 'tasks' && activeTracker && activeTracker.capabilities.comments && !activeTracker.unavailable,
  )
  const trackerName =
    activeTracker?.name ??
    (activeTracker && 'kind' in activeTracker ? describeTracker(activeTracker.kind).name : 'GitHub')
  const profiles = commentSync?.profiles ?? taskSync?.profiles ?? []

  const commentItems = useMemo(
    () => (commentsEnabled ? (commentSync?.items ?? taskSync?.sync?.comments ?? []) : []),
    [commentsEnabled, commentSync?.items, taskSync?.sync?.comments],
  )
  const itemByNoteId = useMemo(() => {
    const m = new Map<number, TaskCommentSyncItem>()
    for (const item of commentItems) {
      if (item.noteId !== null) m.set(item.noteId, item)
    }
    return m
  }, [commentItems])
  const orphanDeletes = useMemo(
    () => commentItems.filter((c) => c.noteId === null && (c.state === 'unsent-delete' || c.deleteOnRemote)),
    [commentItems],
  )

  const children = useMemo(() => {
    const m = new Map<number | null, NoteView[]>()
    for (const n of notes) m.set(n.parentId, [...(m.get(n.parentId) ?? []), n])
    return m
  }, [notes])

  const refreshAll = async () => {
    if (commentSync?.onChanged) await commentSync.onChanged()
    if (taskSync) await taskSync.reload()
    router.refresh()
  }

  const send = async (parentId: number | null, doc: Record<string, unknown>, optIn = false) => {
    const r = await createNote({
      targetType,
      targetId,
      parentId,
      body: doc,
      ...(parentId === null && pendingAnnotation ? { annotation: pendingAnnotation } : {}),
    })
    if (!r.ok) return r.error
    if (parentId === null && pendingAnnotation) onClearPendingAnnotation?.()
    if (commentsEnabled && optIn) {
      const opt = await apiSend(
        `/runtime/tasks/${targetId}/tracker/comments/opt-in`,
        'POST',
        { noteId: r.id, optIn: true },
        `Saved the ${noun} locally, but could not mark it for ${trackerName}.`,
      )
      if (!opt.ok) setError(opt.error)
    }
    if (parentId === null) setNewOptIn(false)
    else setReplyOptIn(false)
    setReplying(null)
    setReplyInitial((prev) => ({ key: prev.key + 1 }))
    await refreshAll()
    return null
  }

  const remove = async (id: number): Promise<boolean> => {
    setError(null)
    const r = await deleteNote(id)
    setConfirming(null)
    if (r.ok) {
      await refreshAll()
      return true
    }
    setError(r.error)
    return false
  }

  const toggleOptIn = async (noteId: number, optIn: boolean) => {
    setError(null)
    setBusyNote(noteId)
    const r = await apiSend(
      `/runtime/tasks/${targetId}/tracker/comments/opt-in`,
      'POST',
      { noteId, optIn },
      `Could not update ${trackerName} sync for this ${noun}.`,
    )
    setBusyNote(null)
    if (!r.ok) {
      setError(r.error)
      return
    }
    await refreshAll()
  }

  const removeLinked = async (noteId: number, choice: 'local-only' | 'also-remote') => {
    setError(null)
    setBusyNote(noteId)
    const r = await apiSend(
      `/runtime/tasks/${targetId}/tracker/comments/delete`,
      'POST',
      { noteId, choice },
      `Could not delete this ${noun}.`,
    )
    setBusyNote(null)
    setConfirming(null)
    if (!r.ok) {
      setError(r.error)
      return
    }
    await refreshAll()
  }

  const resolveComment = async (noteId: number, choice: 'mine' | 'theirs' | 'retry' | 'already-sent') => {
    setError(null)
    setBusyNote(noteId)
    const r = await apiSend(
      `/runtime/tasks/${targetId}/tracker/comments/resolve`,
      'POST',
      { noteId, choice },
      'Could not apply your choice.',
    )
    setBusyNote(null)
    if (!r.ok) {
      setError(r.error)
      return
    }
    await refreshAll()
  }

  const openPlainReply = (noteId: number) => {
    if (replying === noteId && !replyInitial.doc) {
      setReplying(null)
      return
    }
    setReplyInitial((prev) => ({ key: prev.key + 1, doc: undefined }))
    setReplying(noteId)
  }

  const openQuoteReply = (n: NoteView, item?: TaskCommentSyncItem) => {
    const quoted = buildQuotedReplyDoc(item?.remoteBodyText ?? n.body)
    setReplyInitial((prev) => ({ key: prev.key + 1, doc: quoted }))
    setReplying(n.id)
  }

  const render = (n: NoteView, depth: number): React.ReactNode => {
    const mine = me !== null && n.authorId === me
    const kids = children.get(n.id) ?? []
    const item = commentsEnabled ? itemByNoteId.get(n.id) : undefined
    const authorLabel = commentsEnabled ? commentAuthorLabel(n, item, profiles) : n.authorName
    const isReadOnly = Boolean(commentsEnabled && item?.readOnly)
    const canEdit = mine && !isReadOnly && item?.state !== 'unsent-delete'
    const canDelete =
      !isReadOnly &&
      item?.state !== 'unsent-delete' &&
      (mine || (commentsEnabled && item?.state === 'gone-on-remote'))
    const showOptInCheckbox = Boolean(
      commentsEnabled && !n.deleted && !item?.remoteId && item?.state !== 'unsure-create',
    )
    const rawBadge = item ? commentBadgeOf(item, trackerName) : null
    const badge = n.deleted && item?.state === 'in-step' && !item.deleteOnRemote ? null : rawBadge
    const isConflict = item?.state === 'conflict'

    return (
      <li
        key={n.id}
        className="gg-note"
        style={{ marginLeft: Math.min(depth, 4) * 16 }}
        data-testid="note"
        data-id={n.id}
        data-deleted={n.deleted ? 'true' : 'false'}
        data-depth={depth}
      >
        <div
          className={`gg-note-card${mine && !n.deleted ? ' gg-note-mine' : ''}${isConflict ? ' gg-fconflict' : ''}`}
          data-comment-conflict={isConflict ? 'true' : undefined}
        >
          <Group gap={8} wrap="wrap" align="center" className="gg-note-head">
            <Avatar size={24} radius="xl" name={authorLabel.replace(/^@/, '')} color="initials" aria-hidden="true" />
            <Text span fw={600} size="sm" data-testid="note-author">
              {authorLabel}
            </Text>
            <time dateTime={n.createdAt} data-testid="note-time" title={new Date(n.createdAt).toLocaleString()} className="gg-note-time">
              {noteAge(n.createdAt)}
            </time>
            {wasEdited(n.createdAt, n.updatedAt) && !n.deleted ? (
              <Text span size="xs" c="dimmed" title={`Edited ${new Date(n.updatedAt).toLocaleString()}`}>
                (edited)
              </Text>
            ) : null}
            {badge && item ? <CommentSyncChip badge={badge} state={item.state} /> : null}
          </Group>

          {badge?.detail ? (
            <Text
              size="xs"
              mb={4}
              style={{
                color:
                  badge.tone === 'warn'
                    ? 'var(--gg-warn)'
                    : badge.tone === 'bad'
                      ? 'var(--gg-bad)'
                      : 'var(--mantine-color-dimmed)',
              }}
              data-testid="note-sync-detail"
            >
              {badge.detail}
            </Text>
          ) : null}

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
                await refreshAll()
                return null
              }}
            />
          ) : n.body ? (
            // Keyed by the edit time: a Tiptap editor keeps its first content, so an edited note remounts it.
            <RichTextView key={n.updatedAt} doc={n.body} />
          ) : null}

          {!n.deleted && n.annotation && (n.annotation.camera3d || n.annotation.timeS !== undefined || n.annotation.frame !== undefined || (n.annotation.strokes?.length ?? 0) > 0) ? (
            <Group gap={6} mt={4} wrap="wrap">
              <Button
                type="button"
                size="compact-xs"
                variant={activeAnnotationNoteId === n.id ? 'filled' : 'light'}
                data-testid="note-annotation-pill"
                onClick={() => onSelectAnnotation?.(n.annotation!, n.id)}
              >
                {[
                  n.annotation.timeS !== undefined ? `@ ${formatTimecode(n.annotation.timeS, n.annotation.frame)}` : n.annotation.frame !== undefined ? `f${n.annotation.frame}` : null,
                  n.annotation.camera3d ? '3D pose' : null,
                  n.annotation.strokes?.length ? `${n.annotation.strokes.length} mark${n.annotation.strokes.length === 1 ? '' : 's'}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Button>
            </Group>
          ) : null}

          {commentsEnabled && isConflict && item ? (
            <Stack
              gap={6}
              mt={6}
              p={8}
              role="group"
              aria-label={`Comment conflict with ${trackerName}`}
              data-testid="note-conflict-box"
              style={{
                border: '1px solid var(--gg-bad-bd)',
                background: 'var(--gg-bad-bg)',
                borderRadius: 6,
              }}
            >
              <Text size="xs" fw={600}>
                On {trackerName}:
              </Text>
              <Text
                size="xs"
                data-testid="note-conflict-remote"
                style={{
                  whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere',
                  padding: '6px 8px',
                  borderRadius: 4,
                  background: 'var(--mantine-color-body)',
                  border: '1px solid var(--mantine-color-default-border)',
                }}
              >
                {item.remoteBodyText || '(empty)'}
              </Text>
              <Group gap="xs">
                <Button
                  type="button"
                  size="compact-sm"
                  variant="default"
                  loading={busyNote === n.id}
                  data-testid="note-conflict-mine"
                  onClick={() => void resolveComment(n.id, 'mine')}
                >
                  Keep mine
                </Button>
                <Button
                  type="button"
                  size="compact-sm"
                  variant="default"
                  loading={busyNote === n.id}
                  data-testid="note-conflict-theirs"
                  onClick={() => void resolveComment(n.id, 'theirs')}
                >
                  Take {trackerName}’s
                </Button>
              </Group>
            </Stack>
          ) : null}

          {commentsEnabled && item?.state === 'unsure-create' ? (
            <Stack
              gap={6}
              mt={6}
              p={8}
              role="group"
              aria-label={`Uncertain comment send to ${trackerName}`}
              data-testid="note-unsure-box"
              style={{
                border: '1px solid var(--gg-warn-bd)',
                background: 'var(--gg-warn-bg)',
                borderRadius: 6,
              }}
            >
              <Text size="xs">
                {trackerName} did not answer when sending this {noun}, so GameGrid will not send it twice automatically.
              </Text>
              <Group gap="xs">
                <Button
                  type="button"
                  size="compact-sm"
                  variant="default"
                  loading={busyNote === n.id}
                  data-testid="note-unsure-retry"
                  onClick={() => void resolveComment(n.id, 'retry')}
                >
                  Try again
                </Button>
                <Button
                  type="button"
                  size="compact-sm"
                  variant="default"
                  loading={busyNote === n.id}
                  data-testid="note-unsure-sent"
                  onClick={() => void resolveComment(n.id, 'already-sent')}
                >
                  Already on {trackerName}
                </Button>
              </Group>
            </Stack>
          ) : null}

          {!n.deleted && editing !== n.id ? (
            <Group gap={6} mt={4} wrap="wrap" align="center">
              {showOptInCheckbox ? (
                <Checkbox
                  size="xs"
                  label={`Comment on ${trackerName}`}
                  checked={Boolean(item?.optIn)}
                  disabled={busyNote === n.id}
                  data-testid="note-comment-opt-in"
                  onChange={(e) => void toggleOptIn(n.id, e.currentTarget.checked)}
                />
              ) : null}
              <Button
                type="button"
                size="compact-sm"
                variant="subtle"
                data-testid="note-reply"
                aria-label={`Reply to ${authorLabel}`}
                onClick={() => openPlainReply(n.id)}
              >
                Reply
              </Button>
              {n.body || item?.remoteBodyText ? (
                <Button
                  type="button"
                  size="compact-sm"
                  variant="subtle"
                  data-testid="note-quote-reply"
                  aria-label={`Quote ${authorLabel}`}
                  onClick={() => openQuoteReply(n, item)}
                >
                  Quote
                </Button>
              ) : null}
              {canEdit ? (
                <Button
                  type="button"
                  size="compact-sm"
                  variant="subtle"
                  data-testid="note-edit"
                  aria-label={`Edit your ${noun}`}
                  onClick={() => setEditing(n.id)}
                >
                  Edit
                </Button>
              ) : null}
              {canDelete ? (
                commentsEnabled && item?.remoteId && !item.goneOnRemote ? (
                  confirming === n.id ? (
                    <Group
                      gap={6}
                      wrap="wrap"
                      align="center"
                      role="group"
                      aria-label={`Delete ${noun}`}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape' && busyNote !== n.id) {
                          e.preventDefault()
                          setConfirming(null)
                        }
                      }}
                    >
                      <Text span size="sm">
                        Delete this {noun}?
                      </Text>
                      <Button
                        type="button"
                        size="compact-sm"
                        variant="default"
                        loading={busyNote === n.id}
                        data-testid="note-delete-local"
                        onClick={() => void removeLinked(n.id, 'local-only')}
                      >
                        Delete here only
                      </Button>
                      <Button
                        type="button"
                        size="compact-sm"
                        color="red"
                        loading={busyNote === n.id}
                        data-testid="note-delete-both"
                        onClick={() => void removeLinked(n.id, 'also-remote')}
                      >
                        Delete here and on {trackerName} at next Send
                      </Button>
                      <Button
                        type="button"
                        size="compact-sm"
                        variant="subtle"
                        disabled={busyNote === n.id}
                        data-testid="note-delete-keep"
                        onClick={() => setConfirming(null)}
                      >
                        Keep
                      </Button>
                      {kids.length > 0 ? (
                        <Text span size="xs" c="dimmed">
                          Replies stay; this {noun} shows as deleted.
                        </Text>
                      ) : null}
                    </Group>
                  ) : (
                    <Button
                      type="button"
                      size="compact-sm"
                      variant="subtle"
                      color="red"
                      data-testid="note-delete"
                      aria-label={`Delete ${mine ? `your ${noun}` : `deleted ${trackerName} ${noun}`}`}
                      onClick={() => setConfirming(n.id)}
                    >
                      Delete
                    </Button>
                  )
                ) : (
                  <ConfirmAction
                    label="Delete"
                    ariaLabel={`Delete ${mine ? `your ${noun}` : `deleted ${trackerName} ${noun}`}`}
                    prompt={`Delete this ${noun}?`}
                    confirmLabel="Yes, delete"
                    cancelLabel="Keep"
                    size="compact-sm"
                    loading={busyNote === n.id}
                    groupLabel={`Delete ${noun}`}
                    triggerTestId="note-delete"
                    confirmTestId="note-delete-confirm"
                    cancelTestId="note-delete-keep"
                    extra={
                      kids.length > 0 ? (
                        <Text span size="xs" c="dimmed">
                          Replies stay; this {noun} shows as deleted.
                        </Text>
                      ) : null
                    }
                    onConfirm={() =>
                      commentsEnabled && item && item.state !== 'local'
                        ? removeLinked(n.id, 'local-only')
                        : remove(n.id)
                    }
                  />
                )
              ) : null}
            </Group>
          ) : null}

          {replying === n.id ? (
            <div style={{ marginTop: 6 }}>
              <RichTextEditor
                key={`reply-${n.id}-${replyInitial.key}`}
                id="note-reply-form"
                initial={replyInitial.doc}
                submitLabel="Post reply"
                placeholder="Write a reply"
                onCancel={() => setReplying(null)}
                onSubmit={(doc) => send(n.id, doc, replyOptIn)}
                footerExtra={
                  commentsEnabled ? (
                    <Checkbox
                      size="xs"
                      label={`Comment on ${trackerName}`}
                      checked={replyOptIn}
                      data-testid="note-reply-opt-in"
                      onChange={(e) => setReplyOptIn(e.currentTarget.checked)}
                    />
                  ) : null
                }
              />
            </div>
          ) : null}
        </div>
        {kids.length > 0 ? <ul style={{ margin: 0, padding: 0 }}>{kids.map((k) => render(k, depth + 1))}</ul> : null}
      </li>
    )
  }

  const roots = children.get(null) ?? []
  return (
    <Stack gap="sm" data-testid="note-thread">
      {roots.length === 0 ? (
        <EmptyState icon="tasks" compact testId="note-empty">
          No {noun}s yet.
        </EmptyState>
      ) : (
        <ul aria-label={`${noun === 'comment' ? 'Comments' : 'Notes'} (${notes.filter((n) => !n.deleted).length})`} className="gg-notes">
          {roots.map((n) => render(n, 0))}
        </ul>
      )}
      {orphanDeletes.map((d, idx) => {
        const b = commentBadgeOf(d, trackerName)
        return b ? (
          <Group key={`orphan-${d.remoteId ?? idx}`} gap={6} wrap="wrap" align="center" data-testid="note-queued-delete">
            <CommentSyncChip badge={b} state={d.state} />
            {b.detail ? (
              <Text span size="xs" style={{ color: 'var(--gg-warn)' }}>
                {b.detail}
              </Text>
            ) : null}
          </Group>
        ) : null
      })}
      {error ? (
        <Text size="sm" style={{ color: 'var(--gg-bad)' }} role="alert" data-testid="note-delete-error">
          {error}
        </Text>
      ) : null}
      <div className="gg-note-new" ref={composerRef}>
        {pendingAnnotation ? (
          <Group gap="xs" mb={6} wrap="wrap" data-testid="note-pending-annotation">
            <Text size="xs" c="dimmed">
              Attached:{' '}
              {[
                pendingAnnotation.timeS !== undefined
                  ? `@ ${formatTimecode(pendingAnnotation.timeS, pendingAnnotation.frame)}`
                  : pendingAnnotation.frame !== undefined
                    ? `f${pendingAnnotation.frame}`
                    : null,
                pendingAnnotation.camera3d ? '3D camera pose' : null,
                pendingAnnotation.strokes?.length
                  ? `${pendingAnnotation.strokes.length} draw mark${pendingAnnotation.strokes.length === 1 ? '' : 's'}`
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
            {onClearPendingAnnotation ? (
              <Button type="button" size="compact-xs" variant="subtle" onClick={onClearPendingAnnotation}>
                Clear pin
              </Button>
            ) : null}
          </Group>
        ) : null}
        <RichTextEditor
          id="note-new"
          submitLabel={`Add ${noun}`}
          placeholder={`Write a ${noun}`}
          onSubmit={(doc) => send(null, doc, newOptIn)}
          footerExtra={
            commentsEnabled ? (
              <Checkbox
                size="xs"
                label={`Comment on ${trackerName}`}
                checked={newOptIn}
                data-testid="note-new-opt-in"
                onChange={(e) => setNewOptIn(e.currentTarget.checked)}
              />
            ) : null
          }
        />
      </div>
    </Stack>
  )
}
