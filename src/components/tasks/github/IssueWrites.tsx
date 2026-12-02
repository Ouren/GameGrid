'use client'

/**
 * Writing to GitHub from the task's GitHub section (design rev 7, §1–§3): one change per confirmation.
 * Each edit remembers the value it began from, so a change made on GitHub meanwhile comes back as a
 * conflict. Nothing is queued or resent: the person's value stays in the form until GitHub has it.
 */
import { Button, Group, NativeSelect, Stack, Text, TextInput, Title } from '@mantine/core'
import Link from 'next/link'
import React, { useEffect, useRef, useState } from 'react'

import { RichTextEditor } from '@/components/app/RichTextEditor'
import { apiSend } from '@/components/app/taskApi'
import type { AssignableAnswer, ConflictChoice, SaveAnswer, SideValue, SyncedField } from '@/tasks/sync/screenTypes'

import { ConflictPrompt, type Conflict } from './ConflictPrompt'
import type { CreateWrites, LinkedWrites, StateValue } from './githubTasksView'
import { PeoplePicker } from './PeoplePicker'
import { ConfirmButton, CreatedNotLinked, MayExist, SaveResult } from './writeParts'
import { BODY_READ_ONLY, cannotWriteText, WAITING_TEXT } from './writeText'

/** One edit as POST …/github/save takes it. */
export type FieldEdit =
  | { field: 'title'; value: string; began: string }
  | { field: 'body'; value: Record<string, unknown>; began: string }
  | { field: 'state'; value: 'open' | 'closed'; reason?: 'completed' | 'not_planned'; began: StateValue }
  | { field: 'labels' | 'assignees'; element: string; present: boolean; began: boolean }

/** What a description edit began from: a hash of the text, as the server makes it. */
export async function textHash(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** The same edit, begun again from the GitHub value the person has just seen ("Send mine"). */
export async function rebased(edit: FieldEdit, seen: SideValue): Promise<FieldEdit | null> {
  if (edit.field === 'title') return seen.kind === 'text' ? { ...edit, began: seen.text } : null
  if (edit.field === 'body') return seen.kind === 'text' ? { ...edit, began: await textHash(seen.text) } : null
  if (edit.field === 'state') return seen.kind === 'state' ? { ...edit, began: { state: seen.state, stateReason: seen.stateReason } } : null
  return seen.kind === 'present' ? { ...edit, began: seen.present } : null
}

interface Shown {
  field: SyncedField
  element?: string
  /** The edit behind it, for "Send mine". */
  edit?: FieldEdit
  answer: SaveAnswer
  /** The answer to "Use GitHub's": nothing was sent. */
  tookGithub?: boolean
}

/** One write at a time: what is waiting, what the last one answered, and a refusal from our own server. */
function useWrite(taskId: number, onDone: (field: SyncedField | undefined, answer: SaveAnswer) => void) {
  const [waiting, setWaiting] = useState(false)
  const [shown, setShown] = useState<Shown | null>(null)
  const [error, setError] = useState<string | null>(null)
  const running = useRef(false)
  const post = async (path: 'save' | 'create' | 'use-github', body: unknown, about: Omit<Shown, 'answer'>) => {
    if (running.current) return
    running.current = true
    setWaiting(true)
    setError(null)
    const r = await apiSend<SaveAnswer>(`/runtime/tasks/${taskId}/github/${path}`, 'POST', body, 'GameGrid got no answer. Check the issue on GitHub before trying again.')
    running.current = false
    setWaiting(false)
    if (!r.ok) {
      setShown(null)
      setError(r.error)
      return onDone(undefined, { kind: 'not-sent', reason: 'cancelled' })
    }
    setShown({ ...about, answer: r.doc, tookGithub: path === 'use-github' })
    onDone(about.field, r.doc)
  }
  const save = (edit: FieldEdit) => post('save', edit, { field: edit.field, element: 'element' in edit ? edit.element : undefined, edit })
  return { waiting, shown, error, post, save, clear: () => setShown(null) }
}

/** The last answer, and our server's refusals. Takes the focus when the control that caused it has gone. */
function Outcome({ write, onSendMine }: { write: ReturnType<typeof useWrite>; onSendMine?: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const { shown, error } = write
  useEffect(() => {
    if ((shown || error) && shown?.answer.kind !== 'conflict' && (!document.activeElement || document.activeElement === document.body)) box.current?.focus()
  }, [shown, error])
  return (
    <div ref={box} tabIndex={-1}>
      <SaveResult savedText={shown?.tookGithub ? 'The task now has GitHub’s value. Yours is kept in the change log.' : undefined} answer={shown?.answer ?? null} field={shown?.field ?? 'title'} element={shown?.element} waiting={write.waiting} onSendMine={onSendMine} />
      <div role="alert">
        {error ? (
          <Text size="sm" c="red">
            {error}
          </Text>
        ) : null}
      </div>
    </div>
  )
}

const BUSY = 'Finish the other GitHub change first.'

/** The people GitHub lets be assigned, for one repo of a connection. */
function Assignees({ connection, repo, assigned, onEdit }: { connection: number; repo: string; assigned: string[]; onEdit: (key: string, edit: FieldEdit) => void }) {
  const [answer, setAnswer] = useState<AssignableAnswer | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [asked, setAsked] = useState(0)
  useEffect(() => {
    let live = true
    const url = `/runtime/task-connections/${connection}/assignable?repo=${encodeURIComponent(repo)}${asked ? '&refresh=1' : ''}`
    void fetch(url, { cache: 'no-store' })
      .then(async (r) => {
        const body = (await r.json().catch(() => null)) as (AssignableAnswer & { error?: unknown }) | null
        if (!live) return
        if (r.ok && body?.people) {
          setAnswer(body)
          setFailed(null)
        } else setFailed(typeof body?.error === 'string' ? body.error : 'GameGrid could not read who can be assigned.')
      })
      .catch(() => {
        if (live) setFailed('GameGrid could not read who can be assigned.')
      })
    return () => {
      live = false
    }
  }, [connection, repo, asked])
  /** The picker changes one person at a time: that one change is what gets confirmed. */
  const change = (next: string[]) => {
    const added = next.find((n) => !assigned.includes(n))
    const removed = assigned.find((a) => !next.includes(a))
    if (added) onEdit(`assignees:${added}`, { field: 'assignees', element: added, present: true, began: false })
    else if (removed) onEdit(`assignees:${removed}`, { field: 'assignees', element: removed, present: false, began: true })
  }
  return (
    <Stack gap={4} data-testid="tw-edit-assignees">
      <Text size="xs">Choosing or unassigning someone opens GameGrid’s confirmation window.</Text>
      <PeoplePicker assigned={assigned} answer={answer} failed={failed} onChange={change} onRefresh={() => setAsked((n) => n + 1)} time={(iso) => new Date(iso).toLocaleString()} settingsHref="/settings#h-tasks" />
    </Stack>
  )
}

/** Add one label, and remove those on the issue: each its own confirmed change. */
function SetEdit({ field, title, present, disabled, waitingFor, onEdit }: { field: 'labels'; title: string; present: string[]; disabled: boolean; waitingFor: string | null; onEdit: (key: string, edit: FieldEdit) => void }) {
  const [text, setText] = useState('')
  const [asked, setAsked] = useState<string | null>(null)
  const element = text.trim()
  const on = (name: string) => present.some((p) => p.toLowerCase() === name.toLowerCase())
  const has = on(element)
  const add = () => {
    setAsked(element)
    onEdit(`${field}:add`, { field, element, present: true, began: false })
  }
  // What was asked for is on the issue now: the box is ready for the next one.
  if (asked && on(asked)) {
    setAsked(null)
    setText('')
  }
  return (
    <Stack gap={4} role="group" aria-label={title} data-testid={`tw-edit-${field}`}>
      <Text size="sm" fw={500}>
        {title}
      </Text>
      {present.length ? (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {present.map((p) => (
            <li key={p}>
              <Group gap="xs" align="center">
                <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                  {p}
                </Text>
                <ConfirmButton
                  variant="default"
                  quiet
                  waiting={waitingFor === `${field}:${p}`}
                  why={disabled && waitingFor !== `${field}:${p}` ? BUSY : null}
                  label={`Remove “${p}”: continue to confirm…`}
                  onConfirm={() => onEdit(`${field}:${p}`, { field, element: p, present: false, began: true })}
                />
              </Group>
            </li>
          ))}
        </ul>
      ) : (
        <Text size="sm" c="dimmed">
          None on the issue.
        </Text>
      )}
      <Group gap="xs" align="flex-start">
        <TextInput
          size="xs"
          label="Add a label from the repository"
          value={text}
          maxLength={50}
          onChange={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            if (element && !has && !disabled) add()
          }}
        />
        {/* The button's reason sits under it, so the row is top-aligned; this space is the input's label height. */}
        <div style={{ paddingTop: 24 }}>
          <ConfirmButton variant="default" quiet={disabled} waiting={waitingFor === `${field}:add`} why={waitingFor === `${field}:add` ? null : disabled ? BUSY : !element ? 'Type a label first.' : has ? 'Already on the issue.' : null} label="Add label: continue to confirm…" onConfirm={add} />
        </div>
      </Group>
    </Stack>
  )
}

/** 'duplicate' is shown as it is on GitHub, but not offered: GitHub needs the original issue to close one so. */
const stateKey = (s: StateValue) => (s.state === 'open' ? 'open' : s.stateReason === 'not_planned' ? 'not_planned' : s.stateReason === 'duplicate' ? 'duplicate' : 'completed')

interface EditProps {
  taskId: number
  /** The link's connection and the issue's repo, for the people list. */
  connection: number
  repo: string
  writes: LinkedWrites
  /** The description as GameGrid's own document of GitHub's text. */
  body: Record<string, unknown> | null
  issueUrl: string | null
  /** Reads the issue's values again, after GitHub may have changed. */
  onChanged: () => void
}

/** "Edit the issue": title, open or closed, labels, assignees and the description. */
export function IssueEdit({ taskId, connection, repo, writes, body, issueUrl, onChanged }: EditProps) {
  /** A field being edited holds what was typed and what it began from; untouched, it follows GitHub. */
  const [title, setTitle] = useState<{ value: string; began: string } | null>(null)
  const [state, setState] = useState<{ value: string; began: StateValue } | null>(null)
  const [describing, setDescribing] = useState<{ began: string; doc: Record<string, unknown> | null } | null>(null)
  const [key, setKey] = useState<string | null>(null)
  const [choosing, setChoosing] = useState<ConflictChoice['choice'] | null>(null)
  const forget = (field: SyncedField) => {
    if (field === 'title') setTitle(null)
    if (field === 'state') setState(null)
    if (field === 'body') setDescribing(null)
  }
  const write = useWrite(taskId, (field, answer) => {
    setKey(null)
    setChoosing(null)
    if (answer.kind === 'saved' && field) forget(field)
    if (answer.kind === 'saved' || answer.kind === 'unknown') onChanged()
  })
  const shown = write.shown
  const conflict: Conflict | null = shown?.answer.kind === 'conflict' ? shown.answer : null
  const disabled = write.waiting || !!conflict

  const run = (id: string, edit: FieldEdit) => {
    if (disabled) return
    setKey(id)
    void write.save(edit)
  }
  const sendAgain = async (seen: SideValue) => {
    const edit = shown?.edit && (await rebased(shown.edit, seen))
    if (!edit) return setChoosing(null)
    void write.save(edit)
  }
  const choose = (choice: ConflictChoice) => {
    if (choice.choice === 'cancel') return write.clear()
    setChoosing(choice.choice)
    if (choice.choice === 'send-mine') return void sendAgain(choice.seenGithub)
    void write.post('use-github', { field: choice.field, element: choice.element, mine: conflict?.mine }, { field: choice.field, element: choice.element })
  }

  if (!writes.canWrite.ok)
    return (
      <Text size="sm" data-testid="tw-cannot-write">
        {cannotWriteText(writes.canWrite.why)}{' '}
        <Link className="gg-link" href="/settings#h-tasks">
          Settings, Tasks
        </Link>
      </Text>
    )

  const began = writes.began
  return (
    <Stack gap="sm" data-testid="tw-edit">
      <Title order={3} size="h4">
        Edit the issue
      </Title>
      <Text size="sm">Each change is saved to GitHub after you confirm it in GameGrid’s own window.</Text>

      <Group gap="xs" align="flex-end">
        <TextInput
          label="Issue title"
          style={{ flex: 1, minWidth: 220 }}
          maxLength={256}
          value={title?.value ?? began.title}
          onChange={(e) => setTitle({ value: e.currentTarget.value, began: title?.began ?? began.title })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault()
          }}
        />
        {title && title.value !== title.began ? <ConfirmButton quiet={key !== 'title' && disabled} waiting={key === 'title' && write.waiting} why={key !== 'title' && disabled ? BUSY : !title.value.trim() ? 'A title can’t be empty.' : null} onConfirm={() => run('title', { field: 'title', value: title.value, began: title.began })} /> : null}
      </Group>

      <Group gap="xs" align="flex-end">
        <NativeSelect
          label="Open or closed"
          value={state?.value ?? stateKey(began.state)}
          onChange={(e) => setState({ value: e.currentTarget.value, began: state?.began ?? began.state })}
          data={[
            { value: 'open', label: 'Open' },
            { value: 'completed', label: 'Closed as done' },
            { value: 'not_planned', label: 'Closed as won’t do' },
            ...(stateKey(began.state) === 'duplicate' ? [{ value: 'duplicate', label: 'Closed as a duplicate', disabled: true }] : []),
          ]}
        />
        {state && state.value !== stateKey(state.began) ? (
          <ConfirmButton
            waiting={key === 'state' && write.waiting}
            why={key !== 'state' && disabled ? BUSY : null}
            onConfirm={() => run('state', { field: 'state', value: state.value === 'open' ? 'open' : 'closed', reason: state.value === 'open' ? undefined : (state.value as 'completed' | 'not_planned'), began: state.began })}
          />
        ) : null}
      </Group>

      <SetEdit field="labels" title="Labels on the issue" present={began.labels} disabled={disabled} waitingFor={write.waiting ? key : null} onEdit={run} />
      <Assignees connection={connection} repo={repo} assigned={began.assignees} onEdit={run} />

      {!writes.bodyEditable.ok ? (
        <Text size="sm" data-testid="tw-body-read-only">
          {BODY_READ_ONLY[writes.bodyEditable.why]}{' '}
          {issueUrl?.startsWith('https://github.com/') ? (
            <a className="gg-link" href={issueUrl} target="_blank" rel="noreferrer noopener">
              Edit on GitHub
            </a>
          ) : null}
        </Text>
      ) : describing ? (
        <div role="group" aria-label="Issue description">
          <RichTextEditor
            id="tw-description"
            initial={describing.doc ?? undefined}
            placeholder="Describe the issue"
            submitLabel="Continue to confirm…"
            keepContent
            allowEmpty
            onSubmit={async (doc) => {
              if (disabled) return BUSY
              run('body', { field: 'body', value: doc, began: describing.began })
              return null
            }}
            onCancel={() => setDescribing(null)}
          />
        </div>
      ) : (
        <div>
          <Button type="button" size="compact-md" variant="default" onClick={() => setDescribing({ began: began.body, doc: body })}>
            Edit the issue description
          </Button>
        </div>
      )}

      {conflict ? <ConflictPrompt conflict={conflict} busy={choosing} onChoose={choose} /> : null}
      <div role="status">{write.waiting && !conflict ? <Text size="sm">{WAITING_TEXT}</Text> : null}</div>
      <Outcome
        write={write}
        onSendMine={
          shown?.answer.kind === 'unknown' && shown.answer.github && shown.edit
            ? () => {
                if (shown.answer.kind === 'unknown' && shown.answer.github) void sendAgain(shown.answer.github)
              }
            : undefined
        }
      />
    </Stack>
  )
}

/** Creating the task's issue, in one of the connection's repositories. */
export function IssueCreate({ taskId, writes, onChanged }: { taskId: number; writes: CreateWrites; onChanged: () => void }) {
  const [repo, setRepo] = useState(writes.createPending?.repo ?? writes.repos[0] ?? '')
  const write = useWrite(taskId, (_edit, answer) => {
    // A refusal of our own server may follow a create that went through: the marker is read again too.
    if (answer.kind !== 'conflict') onChanged()
  })
  if (!writes.canWrite.ok || !writes.repos.length) return null
  const pending = writes.createPending?.repo === repo ? writes.createPending : null
  const create = (anyway: boolean) => void write.post('create', { repo, anyway }, { field: 'title' })
  return (
    <Stack gap="xs" data-testid="tw-create">
      <Title order={3} size="h4">
        Create an issue from this task
      </Title>
      <Text size="sm">The task’s title, description and matched assignees are sent. You see them in full in GameGrid’s confirmation window first.</Text>
      {writes.repos.length > 1 ? <NativeSelect size="xs" label="Repository" value={repo} disabled={write.waiting} onChange={(e) => setRepo(e.currentTarget.value)} data={writes.repos} /> : <Text size="sm">Repository: {repo}</Text>}
      {pending?.number !== undefined && pending.issueUrl ? (
        <CreatedNotLinked number={pending.number} issueUrl={pending.issueUrl} waiting={write.waiting} onLink={() => create(false)} />
      ) : pending ? (
        <MayExist issuesUrl={pending.issuesUrl} at={pending.at} waiting={write.waiting} onCreateAnyway={() => create(true)} />
      ) : (
        <ConfirmButton waiting={write.waiting} onConfirm={() => create(false)} />
      )}
      {/* A pending create is already said above. */}
      {pending && write.shown?.answer.kind === 'unknown' ? null : <Outcome write={write} />}
    </Stack>
  )
}
