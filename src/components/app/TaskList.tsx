'use client'

import { Alert, Badge, Button, Group, NativeSelect, Stack, Text, TextInput } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useState, useTransition } from 'react'

import { CustomFieldsForm, customFieldsToSend } from './CustomFieldsForm'
import type { CustomValues, FieldDef } from './CustomFieldsForm'
import { createTask, deleteTask, updateTask } from './entityActions'
import { TASK_STATUS_LABEL } from './taskStatus'

const STATUS_GLYPH: Record<string, string> = { todo: '○', 'in-progress': '◑', blocked: '■', done: '✓' }
const STATUS_COLOR: Record<string, string> = { todo: 'gray', 'in-progress': 'blue', blocked: 'red', done: 'green' }

export interface TaskRow {
  id: number
  title: string
  owner: string
  status: string
  assetId: number | null
  versionId: number | null
  customFields: CustomValues
}
export interface LinkOption {
  id: number
  label: string
}

interface Draft {
  title: string
  owner: string
  status: string
  assetId: string
  versionId: string
  cf: CustomValues
}

const toDraft = (t?: TaskRow, fixed?: { assetId?: number; versionId?: number }): Draft => ({
  title: t?.title ?? '',
  owner: t?.owner ?? '',
  status: t?.status ?? 'todo',
  assetId: String(t?.assetId ?? fixed?.assetId ?? ''),
  versionId: String(t?.versionId ?? fixed?.versionId ?? ''),
  cf: t?.customFields ?? {},
})

function TaskForm({ task, assets, versions, defs, fixed, onDone, onCancel }: { task?: TaskRow; assets: LinkOption[]; versions: LinkOption[]; defs: FieldDef[]; fixed?: { assetId?: number; versionId?: number }; onDone: () => void; onCancel?: () => void }) {
  const [d, setD] = useState<Draft>(() => toDraft(task, fixed))
  const [error, setError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [pending, start] = useTransition()
  const editing = Boolean(task)

  const submit = () =>
    start(async () => {
      setError(null)
      setFieldErrors({})
      const input = {
        title: d.title,
        owner: d.owner,
        status: d.status,
        assetId: d.assetId ? Number(d.assetId) : null,
        versionId: d.versionId ? Number(d.versionId) : null,
        customFields: customFieldsToSend(defs, task?.customFields, d.cf),
      }
      const r = task ? await updateTask(task.id, input) : await createTask(input)
      if (r.ok) {
        if (!task) setD(toDraft(undefined, fixed))
        onDone()
      } else {
        setError(r.error)
        setFieldErrors(r.fieldErrors)
      }
    })

  return (
    <form
      aria-label={editing ? 'Edit task' : 'New task'}
      data-testid={editing ? 'task-edit-form' : 'task-form'}
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <Stack gap="xs" maw={640}>
        <Group align="flex-end" gap="xs">
          <TextInput label="Title" data-testid="task-title" value={d.title} maxLength={200} error={fieldErrors.title} onChange={(e) => setD({ ...d, title: e.currentTarget.value })} />
          <TextInput label="Owner" data-testid="task-owner" value={d.owner} maxLength={100} onChange={(e) => setD({ ...d, owner: e.currentTarget.value })} />
          <NativeSelect label="Status" data-testid="task-status" value={d.status} onChange={(e) => setD({ ...d, status: e.currentTarget.value })} data={Object.entries(TASK_STATUS_LABEL).map(([value, label]) => ({ value, label }))} />
        </Group>
        {fixed ? null : (
          <Group align="flex-end" gap="xs">
            <NativeSelect label="Asset" data-testid="task-asset" value={d.assetId} onChange={(e) => setD({ ...d, assetId: e.currentTarget.value })} data={[{ value: '', label: '(none)' }, ...assets.map((a) => ({ value: String(a.id), label: a.label }))]} />
            <NativeSelect label="Version" data-testid="task-version" value={d.versionId} onChange={(e) => setD({ ...d, versionId: e.currentTarget.value })} data={[{ value: '', label: '(none)' }, ...versions.map((v) => ({ value: String(v.id), label: v.label }))]} />
          </Group>
        )}
        <CustomFieldsForm defs={defs} values={d.cf} onChange={(cf) => setD({ ...d, cf })} errors={fieldErrors} idPrefix="task-cf" />
        {error ? (
          <Alert color="red" role="alert" data-testid="task-error">
            {error}
          </Alert>
        ) : null}
        <Group>
          <Button type="submit" loading={pending} disabled={!d.title.trim()} data-testid={editing ? 'task-save' : 'task-create'}>
            {editing ? 'Save task' : 'Add task'}
          </Button>
          {onCancel ? (
            <Button type="button" variant="subtle" onClick={onCancel} data-testid="task-cancel">
              Cancel
            </Button>
          ) : null}
        </Group>
      </Stack>
    </form>
  )
}

/**
 * Tasks: create, edit and delete. Used on the /tasks page (every task, link chosen in the form) and as a
 * panel on asset and version pages (`fixed` links new tasks to that page's asset or version).
 */
export function TaskList({ tasks, assets, versions, defs, fixed }: { tasks: TaskRow[]; assets: LinkOption[]; versions: LinkOption[]; defs: FieldDef[]; fixed?: { assetId?: number; versionId?: number } }) {
  const router = useRouter()
  const [editing, setEditing] = useState<number | null>(null)
  const [confirming, setConfirming] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const assetName = new Map(assets.map((a) => [a.id, a.label]))
  const versionName = new Map(versions.map((v) => [v.id, v.label]))
  const refresh = () => router.refresh()

  const remove = (id: number) =>
    start(async () => {
      const r = await deleteTask(id)
      if (r.ok) {
        setConfirming(null)
        refresh()
      } else setError(r.error ?? 'Could not delete the task.')
    })

  return (
    <Stack gap="sm" data-testid="task-list">
      <TaskForm assets={assets} versions={versions} defs={defs} fixed={fixed} onDone={refresh} />
      {error ? (
        <Text size="sm" c="red" role="alert" data-testid="task-delete-error">
          {error}
        </Text>
      ) : null}
      {tasks.length === 0 ? (
        <Text size="sm" data-testid="task-empty">
          No tasks yet.
        </Text>
      ) : (
        <ul aria-label="Tasks" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {tasks.map((t) => (
            <li key={t.id} data-testid="task-row" data-id={t.id} data-status={t.status} style={{ padding: '6px 0', borderBottom: '1px solid var(--mantine-color-default-border)' }}>
              {editing === t.id ? (
                <TaskForm task={t} assets={assets} versions={versions} defs={defs} fixed={fixed} onDone={() => { setEditing(null); refresh() }} onCancel={() => setEditing(null)} />
              ) : (
                <Group gap="xs">
                  <Badge variant="light" color={STATUS_COLOR[t.status]} data-testid="task-status-badge" data-status={t.status} aria-label={`Status: ${TASK_STATUS_LABEL[t.status] ?? t.status}`}>
                    <span aria-hidden="true">{STATUS_GLYPH[t.status]}</span> {TASK_STATUS_LABEL[t.status] ?? t.status}
                  </Badge>
                  <Text span fw={600} data-testid="task-row-title">
                    {t.title}
                  </Text>
                  {t.owner ? (
                    <Text span size="sm" c="dimmed" data-testid="task-row-owner">
                      {t.owner}
                    </Text>
                  ) : null}
                  {t.assetId && assetName.get(t.assetId) ? (
                    <Link className="gg-link" href={`/assets/${t.assetId}`} data-testid="task-link">
                      Asset: {assetName.get(t.assetId)}
                    </Link>
                  ) : null}
                  {t.versionId && versionName.get(t.versionId) ? (
                    <Link className="gg-link" href={`/versions/${t.versionId}`} data-testid="task-link">
                      Version: {versionName.get(t.versionId)}
                    </Link>
                  ) : null}
                  <Button size="compact-sm" variant="default" data-testid="task-edit" aria-label={`Edit task ${t.title}`} onClick={() => setEditing(t.id)}>
                    Edit
                  </Button>
                  {confirming === t.id ? (
                    <>
                      <Text span size="sm">
                        Delete this task?
                      </Text>
                      <Button size="compact-sm" color="red" loading={pending} data-testid="task-delete-confirm" onClick={() => remove(t.id)}>
                        Yes, delete
                      </Button>
                      <Button size="compact-sm" variant="subtle" onClick={() => setConfirming(null)}>
                        Keep
                      </Button>
                    </>
                  ) : (
                    <Button size="compact-sm" variant="subtle" color="red" data-testid="task-delete" aria-label={`Delete task ${t.title}`} onClick={() => setConfirming(t.id)}>
                      Delete
                    </Button>
                  )}
                </Group>
              )}
            </li>
          ))}
        </ul>
      )}
    </Stack>
  )
}
