'use client'

import { Alert, Badge, Button, Group, NativeSelect, Stack, Text, TextInput } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useState, useTransition } from 'react'

import { CustomFieldsForm, customFieldsToSend } from './CustomFieldsForm'
import type { CustomValues, FieldDef } from './CustomFieldsForm'
import { Checks } from './Checks'
import { Hint } from './PageHeader'
import { apiSend } from './taskApi'
import { TASK_STATUS_LABEL } from './taskStatus'
import { STATUS_COLOR, STATUS_GLYPH } from './tasksView'
import { usePrefs } from '@/prefs/PrefsProvider'

import { Tip } from './Tip'


export interface TaskRow {
  id: number
  title: string
  /** The pre-T1 free-text owner: read-only. */
  owner: string
  status: string
  assetId: number | null
  versionId: number | null
  customFields: CustomValues
}
/** What a panel links new tasks to: its page's asset, version or file. */
export interface FixedLink {
  assetId?: number
  versionId?: number
  fileId?: number
}
export interface LinkOption {
  id: number
  label: string
}

interface Draft {
  title: string
  status: string
  assetId: string
  versionId: string
  cf: CustomValues
  /** Who a new task is assigned to (profile ids). */
  assignees: number[]
}

const toDraft = (t?: TaskRow, fixed?: { assetId?: number; versionId?: number }): Draft => ({
  title: t?.title ?? '',
  status: t?.status ?? 'todo',
  assetId: String(t?.assetId ?? fixed?.assetId ?? ''),
  versionId: String(t?.versionId ?? fixed?.versionId ?? ''),
  cf: t?.customFields ?? {},
  assignees: [],
})

function TaskForm({ projectId, task, assets, versions, profiles, defs, fixed, onDone, onCancel }: { profiles?: LinkOption[]; projectId: number; task?: TaskRow; assets: LinkOption[]; versions: LinkOption[]; defs: FieldDef[]; fixed?: FixedLink; onDone: () => void; onCancel?: () => void }) {
  const [d, setD] = useState<Draft>(() => toDraft(task, task ? undefined : fixed))
  /** The task as it was when this form opened: an edit sends only what differs from it. */
  const [opened] = useState(d)
  const [error, setError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [pending, start] = useTransition()
  const editing = Boolean(task)
  const { prefs, set } = usePrefs()
  // A new task on /tasks keeps its extra fields folded away until asked for; the choice is kept per profile.
  const foldable = !editing && !fixed
  const moreOpen = !foldable || prefs.taskForm.moreOpen || Object.keys(fieldErrors).some((k) => k !== 'title')

  const submit = () =>
    start(async () => {
      setError(null)
      setFieldErrors({})
      const customFields = customFieldsToSend(defs, task?.customFields, d.cf)
      const input = {
        title: d.title.trim(),
        status: d.status,
        asset: d.assetId ? Number(d.assetId) : null,
        version: d.versionId ? Number(d.versionId) : null,
        ...(!task && d.assignees.length ? { assignees: d.assignees } : {}),
        ...(customFields ? { customFields } : {}),
      }
      // So that saving a typo never puts back a status that was changed in the meantime.
      const changed = {
        ...(d.title !== opened.title ? { title: input.title } : {}),
        ...(d.status !== opened.status ? { status: input.status } : {}),
        ...(d.assetId !== opened.assetId ? { asset: input.asset } : {}),
        ...(d.versionId !== opened.versionId ? { version: input.version } : {}),
        ...(customFields && JSON.stringify(d.cf) !== JSON.stringify(opened.cf) ? { customFields } : {}),
      }
      if (task && !Object.keys(changed).length) return onDone()
      const r = task
        ? await apiSend(`/api/tasks/${task.id}`, 'PATCH', changed, 'Could not save the task.')
        : await apiSend('/api/tasks', 'POST', { ...input, project: projectId, ...(fixed?.fileId ? { files: [fixed.fileId] } : {}) }, 'Could not create the task.')
      if (r.ok) {
        // The next new task starts empty, except for who it is for: that usually stays the same.
        if (!task) setD({ ...toDraft(undefined, fixed), assignees: d.assignees })
        onDone()
      } else {
        setError(r.error)
        setFieldErrors(Object.fromEntries(Object.entries(r.fieldErrors).map(([k, v]) => [k.replace(/^customFields./, ''), v])))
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
          <TextInput label="Title" data-testid="task-title" value={d.title} maxLength={256} error={fieldErrors.title} onChange={(e) => setD({ ...d, title: e.currentTarget.value })} />
          <NativeSelect label="Status" data-testid="task-status" value={d.status} onChange={(e) => setD({ ...d, status: e.currentTarget.value })} data={Object.entries(TASK_STATUS_LABEL).map(([value, label]) => ({ value, label }))} />
        </Group>
        {moreOpen && !fixed ? (
          <Group align="flex-end" gap="xs">
            <NativeSelect label="Asset" data-testid="task-asset" value={d.assetId} onChange={(e) => setD({ ...d, assetId: e.currentTarget.value })} data={[{ value: '', label: '(none)' }, ...assets.map((a) => ({ value: String(a.id), label: a.label }))]} />
            <NativeSelect label="Version" data-testid="task-version" value={d.versionId} onChange={(e) => setD({ ...d, versionId: e.currentTarget.value })} data={[{ value: '', label: '(none)' }, ...versions.map((v) => ({ value: String(v.id), label: v.label }))]} />
          </Group>
        ) : null}
        {profiles && !editing ? <Checks legend="Assignees" testId="task-assignees" items={profiles.map((p) => ({ id: p.id, name: p.label }))} chosen={d.assignees} onChange={(assignees) => setD({ ...d, assignees })} /> : null}
        {moreOpen ? <CustomFieldsForm defs={defs} values={d.cf} onChange={(cf) => setD({ ...d, cf })} errors={fieldErrors} idPrefix="task-cf" /> : null}
        {foldable ? (
          <Button type="button" variant="subtle" size="compact-sm" style={{ alignSelf: 'flex-start' }} aria-expanded={moreOpen} data-testid="task-more" onClick={() => set('taskForm', { moreOpen: !moreOpen })}>
            {moreOpen ? 'Fewer fields' : 'More fields'}
            {moreOpen ? '' : ' (asset, version, custom fields)'}
          </Button>
        ) : null}
        {error ? (
          <Alert color="red" role="alert" data-testid="task-error">
            {error}
          </Alert>
        ) : null}
        <Group>
          <Tip label="Type a title first" disabled={Boolean(d.title.trim())}>
            <span>
              <Button type="submit" loading={pending} disabled={!d.title.trim()} data-testid={editing ? 'task-save' : 'task-create'}>
                {editing ? 'Save task' : 'Add task'}
              </Button>
            </span>
          </Tip>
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

/** /tasks: the full form for a new task, behind a button. The list is told to read itself again. */
export function NewTask({ projectId, assets, versions, profiles, defs }: { projectId: number; assets: LinkOption[]; versions: LinkOption[]; profiles?: LinkOption[]; defs: FieldDef[] }) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <Button aria-expanded={open} data-testid="task-new" onClick={() => setOpen((o) => !o)} mb="xs">
        New task
      </Button>
      {open ? <TaskForm projectId={projectId} assets={assets} versions={versions} profiles={profiles} defs={defs} onDone={() => window.dispatchEvent(new Event('gg:tasks-changed'))} /> : null}
    </div>
  )
}

/**
 * Tasks: create, edit and delete. Used on the /tasks page (every task, link chosen in the form) and as a
 * panel on asset and version pages (`fixed` links new tasks to that page's asset or version).
 */
export function TaskList({ projectId, tasks, assets, versions, defs, fixed }: { projectId: number; tasks: TaskRow[]; assets: LinkOption[]; versions: LinkOption[]; defs: FieldDef[]; fixed?: FixedLink }) {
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
      const r = await apiSend(`/api/tasks/${id}`, 'DELETE', undefined, 'Could not delete the task.')
      if (r.ok) {
        setConfirming(null)
        refresh()
      } else setError(r.error)
    })

  return (
    <Stack gap="sm" data-testid="task-list">
      <TaskForm projectId={projectId} assets={assets} versions={versions} defs={defs} fixed={fixed} onDone={refresh} />
      {error ? (
        <Text size="sm" c="red" role="alert" data-testid="task-delete-error">
          {error}
        </Text>
      ) : null}
      {tasks.length === 0 ? (
        <>
          <Text size="sm" data-testid="task-empty">
            No tasks yet.
          </Text>
          <Hint>{fixed ? 'Type a title above to add one. It is linked to this page automatically.' : 'Type a title above to add one.'}</Hint>
        </>
      ) : (
        <ul aria-label="Tasks" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {tasks.map((t) => (
            <li key={t.id} data-testid="task-row" data-id={t.id} data-status={t.status} style={{ padding: '6px 0', borderBottom: '1px solid var(--mantine-color-default-border)' }}>
              {editing === t.id ? (
                <TaskForm projectId={projectId} task={t} assets={assets} versions={versions} defs={defs} fixed={fixed} onDone={() => { setEditing(null); refresh() }} onCancel={() => setEditing(null)} />
              ) : (
                <Group gap="xs">
                  <Badge variant="light" color={STATUS_COLOR[t.status]} data-testid="task-status-badge" data-status={t.status} aria-label={`Status: ${TASK_STATUS_LABEL[t.status] ?? t.status}`}>
                    <span aria-hidden="true">{STATUS_GLYPH[t.status]}</span> {TASK_STATUS_LABEL[t.status] ?? t.status}
                  </Badge>
                  <Link className="gg-link" href={`/tasks/${t.id}`} data-testid="task-row-title" style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                    {t.title}
                  </Link>
                  {t.owner ? (
                    <Text span size="sm" c="dimmed" data-testid="task-row-owner">
                      Owner (text): {t.owner}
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
                        Delete this task and its comments?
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
