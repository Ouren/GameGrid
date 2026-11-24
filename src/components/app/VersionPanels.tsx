'use client'

import { Alert, Button, Group, NativeSelect, Stack, Text, TextInput } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useState, useTransition } from 'react'

import { REVIEW_ORDER, REVIEW_UI } from './ReviewBadge'
import type { ReviewStatusUi } from './ReviewBadge'
import { changeReview, markPublished } from './reviewActions'
import type { ActionResult } from './reviewActions'

const say = (r: ActionResult, ok: string, same: string) => (r.ok ? (r.changed ? ok : same) : r.error)

/** Set the review status of a version, with an optional note. The history list is rendered by the page. */
export function ReviewPanel({ versionId, status }: { versionId: number; status: string }) {
  const router = useRouter()
  const [choice, setChoice] = useState<ReviewStatusUi>((status in REVIEW_UI ? status : 'pending') as ReviewStatusUi)
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [pending, start] = useTransition()

  const submit = () =>
    start(async () => {
      const r = await changeReview(versionId, choice, note)
      setMsg({ text: say(r, 'Review saved.', 'Nothing changed.'), bad: !r.ok })
      if (r.ok) {
        setNote('')
        router.refresh()
      }
    })

  return (
    <form
      aria-label="Set review status"
      data-testid="review-panel"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <Stack gap="xs" maw={560}>
        <Group gap="xs" role="group" aria-label="Review status" data-testid="review-select">
          {REVIEW_ORDER.map((s) => (
            <Button key={s} type="button" size="compact-md" variant={choice === s ? 'filled' : 'default'} color={REVIEW_UI[s].color} aria-pressed={choice === s} data-testid={`review-set-${s}`} onClick={() => setChoice(s)}>
              <span aria-hidden="true">{REVIEW_UI[s].glyph}</span>&nbsp;{REVIEW_UI[s].label}
            </Button>
          ))}
        </Group>
        <TextInput label="Note (optional)" data-testid="review-note" value={note} maxLength={4000} onChange={(e) => setNote(e.currentTarget.value)} />
        <Group>
          <Button type="submit" loading={pending} data-testid="review-submit">
            Save review
          </Button>
        </Group>
        {msg ? (
          <Alert color={msg.bad ? 'red' : 'green'} role={msg.bad ? 'alert' : 'status'} data-testid="review-message">
            {msg.text}
          </Alert>
        ) : null}
      </Stack>
    </form>
  )
}

/** Mark one file of a version as published, with a note. The history list is rendered by the page. */
export function PublishPanel({ versionId, files }: { versionId: number; files: { id: number; name: string }[] }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [fileId, setFileId] = useState<number | null>(files[0]?.id ?? null)
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [pending, start] = useTransition()

  if (files.length === 0) return <Text size="sm">This version has no files to publish.</Text>

  const confirm = () =>
    start(async () => {
      const r = await markPublished(versionId, fileId ?? files[0].id, note)
      setMsg({ text: say(r, 'Published.', 'Nothing changed.'), bad: !r.ok })
      if (r.ok) {
        setNote('')
        setOpen(false)
        router.refresh()
      }
    })

  return (
    <Stack gap="xs" maw={560} data-testid="publish-panel">
      <Group>
        <Button variant="default" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid="publish-open">
          Mark as published
        </Button>
      </Group>
      {open ? (
        <form
          aria-label="Mark as published"
          onSubmit={(e) => {
            e.preventDefault()
            confirm()
          }}
        >
          <Stack gap="xs">
            {files.length > 1 ? (
              <NativeSelect label="File" data-testid="publish-file" value={String(fileId ?? files[0].id)} onChange={(e) => setFileId(Number(e.currentTarget.value))} data={files.map((f) => ({ value: String(f.id), label: f.name }))} />
            ) : (
              <Text size="sm" data-testid="publish-file">
                {files[0].name}
              </Text>
            )}
            <TextInput label="Note (optional)" data-testid="publish-note" value={note} maxLength={4000} onChange={(e) => setNote(e.currentTarget.value)} />
            <Group>
              <Button type="submit" loading={pending} data-testid="publish-confirm">
                Publish
              </Button>
              <Button type="button" variant="subtle" onClick={() => setOpen(false)}>
                Cancel
              </Button>
            </Group>
          </Stack>
        </form>
      ) : null}
      {msg ? (
        <Alert color={msg.bad ? 'red' : 'green'} role={msg.bad ? 'alert' : 'status'} data-testid="publish-message">
          {msg.text}
        </Alert>
      ) : null}
    </Stack>
  )
}
