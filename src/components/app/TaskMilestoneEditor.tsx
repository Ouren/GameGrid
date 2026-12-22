'use client'

import { Button, Group, NativeSelect, Text, TextInput } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { apiSend } from './taskApi'

export interface MilestoneRow {
  id: number
  title: string
  dueOn?: string | null
  state: string
  /** The tracker's milestones this one is linked to (server-written; read only here). */
  remote?: unknown
}

/** A milestone linked to one on the tracker: deleting it here leaves the tracker's. */
export const milestoneHasRemote = (row: Pick<MilestoneRow, 'remote'>): boolean => Array.isArray(row.remote) && row.remote.length > 0

/** Sends one change; true when it was saved. The caller shows the message and reloads. */
export type MilestoneSend = (url: string, method: 'POST' | 'PATCH' | 'DELETE', body: unknown, done: string) => Promise<boolean>

/** A row's own controls: save when changed, delete after a confirmation, the server's refusal underneath. */
export function RowActions({ name, dirty, onSave, onDelete, deleteNote }: { name: string; dirty: boolean; onSave: () => void; onDelete: () => void; deleteNote: React.ReactNode }) {
  const [confirming, setConfirming] = useState(false)
  return confirming ? (
    <Group gap="xs" role="group" aria-label={`Delete ${name}?`}>
      <Text size="sm" maw={520}>
        {deleteNote}
      </Text>
      <Button type="button" size="compact-md" color="red" data-testid="task-setting-delete-confirm" onClick={onDelete}>
        Delete
      </Button>
      <Button type="button" size="compact-md" variant="subtle" autoFocus onClick={() => setConfirming(false)}>
        Keep
      </Button>
    </Group>
  ) : (
    <Group gap="xs">
      <Button type="button" size="compact-md" variant="default" disabled={!dirty} aria-label={`Save ${name}`} title={dirty ? 'Save your changes to this row' : 'Nothing to save: this row has not been changed'} onClick={onSave}>
        Save
      </Button>
      <Button type="button" size="compact-md" variant="subtle" color="red" data-testid="task-setting-delete" aria-label={`Delete ${name}`} onClick={() => setConfirming(true)}>
        Delete
      </Button>
    </Group>
  )
}

/** What a delete removes. A linked milestone only loses GameGrid's copy: its page can remove it on the tracker too. */
function deleteNote(row: MilestoneRow, trackerName: string): React.ReactNode {
  if (!milestoneHasRemote(row)) return `Delete "${row.title}"? Its tasks stay, without a milestone.`
  return (
    <span data-testid="milestone-delete-linked-note">
      Delete &ldquo;{row.title}&rdquo; from GameGrid? Only GameGrid&rsquo;s copy and its link go; the milestone stays on {trackerName}. To remove it there too, use{' '}
      <Link prefetch={false} className="gg-link" href={`/milestones/${row.id}`}>
        its page
      </Link>
      . Its tasks stay, without a milestone.
    </span>
  )
}

export function MilestoneItem({ row, onSave, onDelete, trackerName = 'GitHub' }: { row: MilestoneRow; onSave: (patch: Partial<MilestoneRow>) => void; onDelete: () => void; trackerName?: string }) {
  const [title, setTitle] = useState(row.title)
  const [dueOn, setDueOn] = useState(row.dueOn ?? '')
  const [state, setState] = useState(row.state)
  const [seen, setSeen] = useState(row)
  const input = useRef<HTMLInputElement>(null)
  if (seen.title !== row.title || seen.dueOn !== row.dueOn || seen.state !== row.state) {
    setSeen(row)
    setTitle(row.title)
    setDueOn(row.dueOn ?? '')
    setState(row.state)
  }
  return (
    <li data-testid="milestone-setting-row" data-name={row.title} style={{ padding: '4px 0' }}>
      <Group gap="xs" align="flex-end">
        <TextInput ref={input} size="xs" label="Milestone title" maxLength={120} value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
        <TextInput size="xs" type="date" label="Due" value={dueOn} onChange={(e) => setDueOn(e.currentTarget.value)} />
        <NativeSelect size="xs" label="State" value={state} onChange={(e) => setState(e.currentTarget.value)} data={[{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }]} />
        <RowActions
          name={`milestone ${row.title}`}
          dirty={title.trim() !== row.title || dueOn !== (row.dueOn ?? '') || state !== row.state}
          onSave={() => {
            // Save turns itself off once saved: keep focus in the row.
            input.current?.focus()
            onSave({ title: title.trim(), dueOn: dueOn || null, state })
          }}
          onDelete={onDelete}
          deleteNote={deleteNote(row, trackerName)}
        />
      </Group>
    </li>
  )
}

/**
 * The project's milestones as editable rows, and the New milestone form. Shared by Settings, Tasks and the
 * Milestones page; the caller owns loading, the message line and what happens after a save.
 */
export function MilestoneEditorFields({
  projectId,
  milestones,
  send,
  onProblem,
  trackerName,
}: {
  projectId: number
  milestones: MilestoneRow[]
  send: MilestoneSend
  onProblem: (text: string) => void
  trackerName?: string
}) {
  const [draft, setDraft] = useState({ title: '', dueOn: '' })
  return (
    <>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {milestones.map((m) => (
          <MilestoneItem
            key={m.id}
            row={m}
            trackerName={trackerName}
            onSave={(p) => void send(`/api/milestones/${m.id}`, 'PATCH', p, 'Milestone saved.')}
            onDelete={() => void send(`/api/milestones/${m.id}`, 'DELETE', undefined, 'Milestone deleted.')}
          />
        ))}
      </ul>
      <form
        aria-label="New milestone"
        onSubmit={(e) => {
          e.preventDefault()
          if (!draft.title.trim()) return onProblem('Give the milestone a title.')
          void send('/api/milestones', 'POST', { project: projectId, title: draft.title.trim(), dueOn: draft.dueOn || null }, 'Milestone added.').then((ok) => ok && setDraft({ title: '', dueOn: '' }))
        }}
      >
        <Group gap="xs" align="flex-end">
          <TextInput size="xs" label="New milestone" data-testid="milestone-title" maxLength={120} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.currentTarget.value })} />
          <TextInput size="xs" type="date" label="New milestone due" data-testid="milestone-due" value={draft.dueOn} onChange={(e) => setDraft({ ...draft, dueOn: e.currentTarget.value })} />
          <Button type="submit" size="compact-md" data-testid="milestone-add">
            Add milestone
          </Button>
        </Group>
      </form>
    </>
  )
}

async function loadMilestoneRows(projectId: number): Promise<MilestoneRow[] | null> {
  try {
    const r = await fetch(`/api/milestones?where[project][equals]=${projectId}&limit=0&depth=0&sort=title`, { cache: 'no-store' })
    const body = (await r.json()) as { docs?: MilestoneRow[] }
    return r.ok && Array.isArray(body.docs) ? body.docs : null
  } catch {
    return null
  }
}

/**
 * The Milestones page's own editor: folded away behind "Manage milestones" (open from the start when there are
 * none yet). Create, rename, set dates and close here; a save refreshes the table above.
 */
export function TaskMilestoneEditor({ projectId, trackerName = 'GitHub', defaultOpen = false }: { projectId: number; trackerName?: string; defaultOpen?: boolean }) {
  const router = useRouter()
  const [open, setOpen] = useState(defaultOpen)
  const [rows, setRows] = useState<MilestoneRow[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const toggle = useRef<HTMLButtonElement>(null)

  const load = useCallback(async () => {
    const found = await loadMilestoneRows(projectId)
    setFailed(!found)
    if (found) setRows(found)
  }, [projectId])

  useEffect(() => {
    if (!open) return
    let stale = false
    void Promise.resolve().then(() => (stale ? undefined : load()))
    return () => {
      stale = true
    }
  }, [open, load])

  const send: MilestoneSend = async (url, method, body, done) => {
    const r = await apiSend(url, method, body, 'Could not save.')
    setMsg(r.ok ? { text: done, bad: false } : { text: r.error, bad: true })
    if (r.ok) {
      // The row that had focus may be gone.
      if (method === 'DELETE') toggle.current?.focus()
      await load()
      router.refresh()
    }
    return r.ok
  }

  return (
    <section aria-label="Manage milestones" data-testid="milestones-manage" style={{ marginBottom: 16 }}>
      <Button
        ref={toggle}
        type="button"
        size="compact-md"
        variant={open ? 'subtle' : 'default'}
        aria-expanded={open}
        aria-controls="gg-milestones-manage"
        data-testid="milestones-manage-toggle"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? 'Done managing' : 'Manage milestones'}
      </Button>
      {open ? (
        <div id="gg-milestones-manage" style={{ marginTop: 8 }}>
          <Text size="sm" role={msg?.bad ? 'alert' : 'status'} c={msg?.bad ? 'red' : undefined} data-testid="milestones-manage-message">
            {msg?.text ?? ''}
          </Text>
          {failed ? (
            <Group gap="xs">
              <Text size="sm" c="red" role="alert">
                Could not load the milestones.
              </Text>
              <Button size="compact-md" variant="default" onClick={() => void load()}>
                Try again
              </Button>
            </Group>
          ) : !rows ? (
            <Text size="sm">Loading&hellip;</Text>
          ) : (
            <MilestoneEditorFields projectId={projectId} milestones={rows} send={send} onProblem={(text) => setMsg({ text, bad: true })} trackerName={trackerName} />
          )}
        </div>
      ) : null}
    </section>
  )
}
