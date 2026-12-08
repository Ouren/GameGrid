'use client'

import { Button, Checkbox, Group, Stack, Text, TextInput, Title } from '@mantine/core'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { EmptyState } from './EmptyState'
import { apiSend } from './taskApi'
import { MilestoneEditorFields, RowActions, type MilestoneRow } from './TaskMilestoneEditor'
import { setReviewToTask } from './taskSettingsActions'
import { safeColor } from './tasksView'

export interface LabelRow {
  id: number
  name: string
  color: string
}
export type { MilestoneRow }

async function docs<T>(url: string): Promise<T[] | null> {
  try {
    const r = await fetch(url, { cache: 'no-store' })
    const body = (await r.json()) as { docs?: T[] }
    return r.ok && Array.isArray(body.docs) ? body.docs : null
  } catch {
    return null
  }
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

/** Settings > Tasks: the review-to-task default, and the project's labels and milestones. */
export function TaskSettings({ projectId, projectName }: { projectId: number; projectName: string }) {
  const [data, setData] = useState<{ labels: LabelRow[]; milestones: MilestoneRow[]; reviewToTask: boolean } | null>(null)
  const [failed, setFailed] = useState(false)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [label, setLabel] = useState({ name: '', color: '#4c6ef5' })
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
            {data.labels.length ? null : (
              <EmptyState icon="naming" compact testId="task-labels-empty">
                No labels yet.
              </EmptyState>
            )}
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
            {data.milestones.length ? null : (
              <EmptyState icon="milestone" compact testId="task-milestones-empty">
                No milestones yet.
              </EmptyState>
            )}
            <MilestoneEditorFields projectId={projectId} milestones={data.milestones} send={send} onProblem={(text) => setMsg({ text, bad: true })} />
          </div>
        </Stack>
      )}
    </section>
  )
}
