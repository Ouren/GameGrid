'use client'

import { Button, Checkbox, Group, NativeSelect, Stack, Text, TextInput, Title } from '@mantine/core'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { TaskGithubSettings } from '../tasks/github/TaskGithubSettings'

import { Hint } from './PageHeader'
import { apiSend } from './taskApi'
import { setReviewToTask } from './taskSettingsActions'
import { safeColor } from './tasksView'

export interface LabelRow {
  id: number
  name: string
  color: string
}
export interface MilestoneRow {
  id: number
  title: string
  dueOn?: string | null
  state: string
}

async function docs<T>(url: string): Promise<T[] | null> {
  try {
    const r = await fetch(url, { cache: 'no-store' })
    const body = (await r.json()) as { docs?: T[] }
    return r.ok && Array.isArray(body.docs) ? body.docs : null
  } catch {
    return null
  }
}

/** A row's own controls: save when changed, delete after a confirmation, the server's refusal underneath. */
function RowActions({ name, dirty, onSave, onDelete, deleteNote }: { name: string; dirty: boolean; onSave: () => void; onDelete: () => void; deleteNote: string }) {
  const [confirming, setConfirming] = useState(false)
  return confirming ? (
    <Group gap="xs" role="group" aria-label={`Delete ${name}?`}>
      <Text size="sm">{deleteNote}</Text>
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

function ColorInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return <TextInput type="color" size="xs" w={70} label={label} data-testid="label-color" value={safeColor(value) ?? '#868e96'} onChange={(e) => onChange(e.currentTarget.value)} />
}

function LabelItem({ row, onSave, onDelete }: { row: LabelRow; onSave: (patch: Partial<LabelRow>) => void; onDelete: () => void }) {
  const [name, setName] = useState(row.name)
  const [color, setColor] = useState(row.color)
  const [seen, setSeen] = useState(row)
  const input = useRef<HTMLInputElement>(null)
  if (seen.name !== row.name || seen.color !== row.color) {
    setSeen(row)
    setName(row.name)
    setColor(row.color)
  }
  return (
    <li data-testid="label-row" data-name={row.name} style={{ padding: '4px 0' }}>
      <Group gap="xs" align="flex-end">
        <TextInput ref={input} size="xs" label="Label name" maxLength={50} value={name} onChange={(e) => setName(e.currentTarget.value)} />
        <ColorInput label="Colour" value={color} onChange={setColor} />
        <RowActions name={`label ${row.name}`} dirty={name.trim() !== row.name || color !== row.color} onSave={() => {
          // Save turns itself off once saved: keep focus in the row.
          input.current?.focus()
          onSave({ name: name.trim(), color })
        }} onDelete={onDelete} deleteNote={`Delete "${row.name}"? It is removed from every task.`} />
      </Group>
    </li>
  )
}

function MilestoneItem({ row, onSave, onDelete }: { row: MilestoneRow; onSave: (patch: Partial<MilestoneRow>) => void; onDelete: () => void }) {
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
        <RowActions name={`milestone ${row.title}`} dirty={title.trim() !== row.title || dueOn !== (row.dueOn ?? '') || state !== row.state} onSave={() => {
          input.current?.focus()
          onSave({ title: title.trim(), dueOn: dueOn || null, state })
        }} onDelete={onDelete} deleteNote={`Delete "${row.title}"? Its tasks stay, without a milestone.`} />
      </Group>
    </li>
  )
}

/** Settings > Tasks: the review-to-task default, and the project's labels and milestones. */
export function TaskSettings({ projectId, projectName }: { projectId: number; projectName: string }) {
  const [data, setData] = useState<{ labels: LabelRow[]; milestones: MilestoneRow[]; reviewToTask: boolean } | null>(null)
  const [failed, setFailed] = useState(false)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [label, setLabel] = useState({ name: '', color: '#4c6ef5' })
  const [milestone, setMilestone] = useState({ title: '', dueOn: '' })
  const heading = useRef<HTMLHeadingElement>(null)

  const load = useCallback(async () => {
    const q = `where[project][equals]=${projectId}&limit=0&depth=0`
    const [labels, milestones, project] = await Promise.all([
      docs<LabelRow>(`/api/task-labels?${q}&sort=name`),
      docs<MilestoneRow>(`/api/milestones?${q}&sort=title`),
      fetch(`/api/projects/${projectId}?depth=0`, { cache: 'no-store' })
        .then(async (r) => (r.ok ? ((await r.json()) as { settings?: { tasks?: { reviewToTask?: unknown } } }) : null))
        .catch(() => null),
    ])
    if (!labels || !milestones || !project) return setFailed(true)
    setFailed(false)
    setData({ labels, milestones, reviewToTask: project.settings?.tasks?.reviewToTask !== false })
  }, [projectId])

  useEffect(() => {
    let stale = false
    void Promise.resolve().then(() => (stale ? undefined : load()))
    return () => {
      stale = true
    }
  }, [load])

  const send = async (url: string, method: 'POST' | 'PATCH' | 'DELETE', body: unknown, done: string) => {
    const r = await apiSend(url, method, body, 'Could not save.')
    setMsg(r.ok ? { text: done, bad: false } : { text: r.error, bad: true })
    if (r.ok) {
      // The row that had focus may be gone.
      if (method === 'DELETE') heading.current?.focus()
      await load()
    }
    return r.ok
  }

  const toggle = async (on: boolean) => {
    setData((d) => (d ? { ...d, reviewToTask: on } : d))
    const r = await setReviewToTask(projectId, on)
    setMsg(r.ok ? { text: 'Setting saved.', bad: false } : { text: r.error ?? 'Could not save the setting.', bad: true })
    if (!r.ok) setData((d) => (d ? { ...d, reviewToTask: !on } : d))
  }

  return (
    <section aria-labelledby="h-tasks" data-testid="settings-tasks">
      <Title order={2} size="h3" id="h-tasks" mb="xs" ref={heading} tabIndex={-1}>
        Tasks
      </Title>
      <Text size="sm" mb="xs">
        For the project &ldquo;{projectName}&rdquo;.
      </Text>
      <Text size="sm" role={msg?.bad ? 'alert' : 'status'} c={msg?.bad ? 'red' : undefined} data-testid="task-settings-message">
        {msg?.text ?? ''}
      </Text>
      {failed ? (
        <Group gap="xs">
          <Text size="sm" c="red" role="alert">
            Could not load the task settings.
          </Text>
          <Button size="compact-md" variant="default" onClick={() => void load()}>
            Try again
          </Button>
        </Group>
      ) : !data ? (
        <Text size="sm">Loading&hellip;</Text>
      ) : (
        <Stack gap="md" align="flex-start">
          <Checkbox label='Tick "Create a task for these changes" by default when a version needs changes' data-testid="setting-review-to-task" checked={data.reviewToTask} onChange={(e) => void toggle(e.currentTarget.checked)} />

          <div>
            <Title order={3} size="h4">
              Labels
            </Title>
            {data.labels.length ? null : <Hint>No labels yet. Add one below to put it on this project&rsquo;s tasks.</Hint>}
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {data.labels.map((l) => (
                <LabelItem key={l.id} row={l} onSave={(p) => void send(`/api/task-labels/${l.id}`, 'PATCH', p, 'Label saved.')} onDelete={() => void send(`/api/task-labels/${l.id}`, 'DELETE', undefined, 'Label deleted.')} />
              ))}
            </ul>
            <form
              aria-label="New label"
              onSubmit={(e) => {
                e.preventDefault()
                if (!label.name.trim()) return setMsg({ text: 'Give the label a name.', bad: true })
                void send('/api/task-labels', 'POST', { project: projectId, name: label.name.trim(), color: label.color }, 'Label added.').then((ok) => ok && setLabel({ ...label, name: '' }))
              }}
            >
              <Group gap="xs" align="flex-end">
                <TextInput size="xs" label="New label" data-testid="label-name" maxLength={50} value={label.name} onChange={(e) => setLabel({ ...label, name: e.currentTarget.value })} />
                <ColorInput label="New label colour" value={label.color} onChange={(color) => setLabel({ ...label, color })} />
                <Button type="submit" size="compact-md" data-testid="label-add">
                  Add label
                </Button>
              </Group>
            </form>
          </div>

          <div>
            <Title order={3} size="h4">
              Milestones
            </Title>
            {data.milestones.length ? null : <Hint>None yet. A milestone groups tasks, with an optional due date. Add one below.</Hint>}
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {data.milestones.map((m) => (
                <MilestoneItem key={m.id} row={m} onSave={(p) => void send(`/api/milestones/${m.id}`, 'PATCH', p, 'Milestone saved.')} onDelete={() => void send(`/api/milestones/${m.id}`, 'DELETE', undefined, 'Milestone deleted.')} />
              ))}
            </ul>
            <form
              aria-label="New milestone"
              onSubmit={(e) => {
                e.preventDefault()
                if (!milestone.title.trim()) return setMsg({ text: 'Give the milestone a title.', bad: true })
                void send('/api/milestones', 'POST', { project: projectId, title: milestone.title.trim(), dueOn: milestone.dueOn || null }, 'Milestone added.').then((ok) => ok && setMilestone({ title: '', dueOn: '' }))
              }}
            >
              <Group gap="xs" align="flex-end">
                <TextInput size="xs" label="New milestone" data-testid="milestone-title" maxLength={120} value={milestone.title} onChange={(e) => setMilestone({ ...milestone, title: e.currentTarget.value })} />
                <TextInput size="xs" type="date" label="New milestone due" data-testid="milestone-due" value={milestone.dueOn} onChange={(e) => setMilestone({ ...milestone, dueOn: e.currentTarget.value })} />
                <Button type="submit" size="compact-md" data-testid="milestone-add">
                  Add milestone
                </Button>
              </Group>
            </form>
          </div>
          <TaskGithubSettings projectId={projectId} projectName={projectName} />
        </Stack>
      )}
    </section>
  )
}
