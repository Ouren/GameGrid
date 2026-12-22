'use client'

import { Alert, Button, Checkbox, Group, NativeSelect, Stack, Text, TextInput } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useRef, useState, useTransition } from 'react'

import { REVIEW_ORDER, REVIEW_UI } from './ReviewBadge'
import type { ReviewStatusUi } from './ReviewBadge'
import { changeReview, markPublished } from './reviewActions'
import type { ActionResult } from './reviewActions'
import { markTasksDone } from './taskApi'

const say = (r: ActionResult, ok: string, same: string) => (r.ok ? (r.changed ? ok : same) : r.error)

/** Set the review status of a version, with an optional note. The history list is rendered by the page. */
export function ReviewPanel({ versionId, status, createTaskDefault = true, onGithub = false }: { versionId: number; status: string; /** The project's "create a task for requested changes" setting. */ createTaskDefault?: boolean; /** The project is connected to GitHub: the new task offers Create on GitHub. */ onGithub?: boolean }) {
  const router = useRouter()
  const asChoice = (s: string) => (s in REVIEW_UI ? s : 'pending') as ReviewStatusUi
  const [choice, setChoice] = useState<ReviewStatusUi>(asChoice(status))
  // The review can change outside this panel (the linked tasks' "Approve this version?"): follow it, so the
  // next Save doesn't put back the old choice. Adjusted during render, keeping this panel's own messages.
  const [seenStatus, setSeenStatus] = useState(status)
  if (status !== seenStatus) {
    setSeenStatus(status)
    setChoice(asChoice(status))
  }
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [pending, start] = useTransition()
  // Ticked only on the change into "needs changes": a follow-up note must not make a second task by default.
  const tickedByDefault = createTaskDefault && status !== 'needs-changes'
  const [ticked, setTicked] = useState<boolean | null>(null)
  const makeTask = ticked ?? tickedByDefault
  const [made, setMade] = useState<number | null>(null)
  const [openTasks, setOpenTasks] = useState<number[]>([])
  const [closing, setClosing] = useState(false)
  const save = useRef<HTMLButtonElement>(null)

  const closeTasks = async () => {
    if (closing) return
    setClosing(true)
    // The prompt is about to go: put focus somewhere that stays.
    save.current?.focus()
    const left = await markTasksDone(openTasks)
    setClosing(false)
    setOpenTasks(left)
    const done = openTasks.length - left.length
    setMsg(left.length ? { text: `Marked ${done} done; ${left.length} could not be changed.`, bad: true } : { text: `Marked ${done} task${done === 1 ? '' : 's'} done.`, bad: false })
    router.refresh()
  }

  const submit = () =>
    start(async () => {
      const r = await changeReview(versionId, choice, note, choice === 'needs-changes' && makeTask)
      setMsg({ text: say(r, 'Review saved.', 'Nothing changed.'), bad: !r.ok })
      if (r.ok) {
        setNote('')
        setTicked(null)
        setMade(r.taskId ?? null)
        setOpenTasks(r.openLinkedTasks ?? [])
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
        <TextInput label="Note (optional)" description="Pick a status, then press Save review. The note is kept in the review history." data-testid="review-note" value={note} maxLength={4000} onChange={(e) => setNote(e.currentTarget.value)} />
        {choice === 'needs-changes' ? <Checkbox label="Create a task for these changes" description="The task is linked to this version and uses your note as its description." data-testid="review-create-task" checked={makeTask} onChange={(e) => setTicked(e.currentTarget.checked)} /> : null}
        <Group>
          <Button ref={save} type="submit" loading={pending} data-testid="review-submit">
            Save review
          </Button>
        </Group>
        {msg ? (
          <Alert color={msg.bad ? 'red' : 'green'} role={msg.bad ? 'alert' : 'status'} data-testid="review-message">
            {msg.text}
            {made !== null && !msg.bad ? (
              <>
                {' '}
                <Link prefetch={false} className="gg-link" href={`/tasks/${made}`} data-testid="review-task-link">
                  Open the new task
                </Link>
                {onGithub ? (
                  <>
                    {' '}
                    {/* Nothing is created here: the task's own Create on GitHub shows what goes, and asks to confirm. */}
                    <Link prefetch={false} className="gg-link" href={`/tasks/${made}`} aria-label="Create on GitHub: open the new task to create its issue" data-testid="review-task-create">
                      Create on GitHub…
                    </Link>
                  </>
                ) : null}
              </>
            ) : null}
          </Alert>
        ) : null}
        {/* Always there, so the question is announced when it appears. */}
        <Text size="sm" role="status" style={{ position: 'absolute', left: -9999 }}>
          {openTasks.length ? `Mark ${openTasks.length} linked task${openTasks.length === 1 ? '' : 's'} done?` : ''}
        </Text>
        {openTasks.length ? (
          <Group gap="xs" role="group" aria-label="Linked tasks" data-testid="review-done-prompt">
            <Text size="sm" fw={600}>
              Mark {openTasks.length} linked task{openTasks.length === 1 ? '' : 's'} done?
            </Text>
            <Button type="button" size="compact-md" loading={closing} data-testid="review-done-yes" onClick={() => void closeTasks()}>
              Mark done
            </Button>
            <Button type="button" size="compact-md" variant="subtle" data-testid="review-done-no" onClick={() => {
              save.current?.focus()
              setOpenTasks([])
            }}>
              Not now
            </Button>
          </Group>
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

  if (files.length === 0)
    return (
      <>
        <Text size="sm">This version has no files to publish.</Text>
        <Text size="sm" c="dimmed">
          Only files in this version that are on disk can be published.
        </Text>
      </>
    )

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
