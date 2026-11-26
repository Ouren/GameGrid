'use client'

import { Alert, Button, Checkbox, Group, NativeSelect, Stack, Text, TextInput, Title } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useState } from 'react'

import { CustomFieldsForm, customFieldsToSend } from './CustomFieldsForm'
import type { FieldDef } from './CustomFieldsForm'
import { searchFilesToAdd } from './assetActions'
import { Hint } from './PageHeader'
import { RichTextEditor, RichTextView } from './RichTextEditor'
import { apiSend } from './taskApi'
import type { Named, TaskDetailData, TaskFile, TaskOptions } from './taskDetailView'
import { statusChoices, type GithubLock } from '../tasks/github/githubTasksView'

import { Tip } from './Tip'
import { PRIORITY_LABEL, TASK_PRIORITIES, TASK_STATUSES, safeColor, statusWord } from './tasksView'

const TITLE_MAX = 256

/** "Edit on GitHub" for a field that comes from a linked issue: opens the issue in the system browser. */
function GithubEdit({ lock }: { lock: GithubLock }) {
  return lock.url.startsWith('https://') && !lock.missing ? (
    <a className="gg-link" href={lock.url} target="_blank" rel="noreferrer noopener" data-testid="task-edit-on-github">
      Edit on GitHub
    </a>
  ) : (
    <span data-testid="task-edit-on-github">Comes from GitHub ({lock.missing ? 'missing there now' : `${lock.repo}#${lock.number}`}).</span>
  )
}

interface Draft {
  title: string
  status: string
  priority: string
  dueDate: string
  projectId: number
  assignees: number[]
  labels: number[]
  milestoneId: number | null
  assetId: number | null
  versionId: number | null
  files: TaskFile[]
  cf: Record<string, unknown>
}

const draftOf = (t: TaskDetailData): Draft => ({
  title: t.title,
  status: t.status,
  priority: t.priority,
  dueDate: t.dueDate,
  projectId: t.projectId,
  assignees: t.assignees,
  labels: t.labels,
  milestoneId: t.milestoneId,
  assetId: t.assetId,
  versionId: t.versionId,
  files: t.files,
  cf: t.customFields,
})

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** The new server copy, except for the fields the user had changed from the old one. */
function rebase(was: Draft, mine: Draft, now: Draft): Draft {
  const out: Record<string, unknown> = { ...now }
  for (const k of Object.keys(now) as (keyof Draft)[]) if (!same(mine[k], was[k])) out[k] = mine[k]
  return out as unknown as Draft
}

/** Only what changed is sent, so a save never undoes an edit made elsewhere to another field. */
export function changesOf(before: TaskDetailData, d: Draft, defs: FieldDef[]): Record<string, unknown> {
  const was = draftOf(before)
  const out: Record<string, unknown> = {}
  if (d.title.trim() !== was.title) out.title = d.title.trim()
  if (d.status !== was.status) out.status = d.status
  if (d.priority !== was.priority) out.priority = d.priority
  if (d.dueDate !== was.dueDate) out.dueDate = d.dueDate || null
  if (!same(d.assignees, was.assignees)) out.assignees = d.assignees
  if (!same(d.labels, was.labels)) out.labels = d.labels
  if (d.milestoneId !== was.milestoneId) out.milestone = d.milestoneId
  if (d.assetId !== was.assetId) out.asset = d.assetId
  if (d.versionId !== was.versionId) out.version = d.versionId
  if (!same(d.files.map((f) => f.id), was.files.map((f) => f.id))) out.files = d.files.map((f) => f.id)
  if (!same(d.cf, was.cf)) out.customFields = customFieldsToSend(defs, before.customFields, d.cf)
  if (d.projectId !== was.projectId) {
    // Milestones and labels belong to a project: the old ones go in the same request.
    Object.assign(out, { project: d.projectId, milestone: null, labels: [] })
  }
  return out
}

function Checks({ legend, items, chosen, onChange, testId, color, emptyHint, disabled }: { emptyHint?: React.ReactNode; legend: string; items: (Named & { color?: string })[]; chosen: number[]; onChange: (next: number[]) => void; testId: string; color?: boolean; disabled?: boolean }) {
  return (
    <fieldset data-testid={testId} disabled={disabled} style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 4, padding: '4px 8px', margin: 0 }}>
      <legend style={{ fontSize: 14, fontWeight: 500 }}>{legend}</legend>
      {items.length ? (
        <Group gap="sm" style={{ maxHeight: 140, overflowY: 'auto' }}>
          {items.map((i) => (
            <Checkbox
              key={i.id}
              label={
                <>
                  {color ? <span aria-hidden="true" style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, marginRight: 4, background: safeColor(i.color) ?? 'transparent', border: '1px solid var(--mantine-color-default-border)' }} /> : null}
                  {i.name}
                </>
              }
              checked={chosen.includes(i.id)}
              onChange={(e) => onChange(e.currentTarget.checked ? [...chosen, i.id] : chosen.filter((x) => x !== i.id))}
            />
          ))}
        </Group>
      ) : (
        <>
          <Text size="sm">None yet.</Text>
          {emptyHint ? <Hint>{emptyHint}</Hint> : null}
        </>
      )}
    </fieldset>
  )
}

const pick = (label: string, testId: string, value: number | null, items: Named[], onChange: (v: number | null) => void, error?: string) => (
  <NativeSelect label={label} data-testid={testId} error={error} value={value === null ? '' : String(value)} onChange={(e) => onChange(e.currentTarget.value ? Number(e.currentTarget.value) : null)} data={[{ value: '', label: '(none)' }, ...items.map((i) => ({ value: String(i.id), label: i.name }))]} />
)

function FilePicker({ files, onChange, error }: { files: TaskFile[]; onChange: (next: TaskFile[]) => void; error?: string }) {
  const [q, setQ] = useState('')
  const [found, setFound] = useState<TaskFile[] | null>(null)
  const search = async () => setFound((await searchFilesToAdd(q).catch(() => [])) as TaskFile[])
  return (
    <fieldset data-testid="task-files" style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 4, padding: '4px 8px', margin: 0 }}>
      <legend style={{ fontSize: 14, fontWeight: 500 }}>Linked files</legend>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {files.map((f) => (
          <li key={f.id} data-testid="task-file" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '2px 0' }}>
            {/* eslint-disable-next-line @next/next/no-img-element -- local thumbnail route */}
            <img src={`/files/${f.id}/thumbnail`} alt="" width={40} height={40} loading="lazy" style={{ objectFit: 'contain' }} onError={(e) => (e.currentTarget.style.visibility = 'hidden')} />
            <Link className="gg-link" href={`/files/${f.id}`} style={{ overflowWrap: 'anywhere' }}>
              {f.relPath}
            </Link>
            <Button type="button" size="compact-sm" variant="subtle" aria-label={`Unlink ${f.name}`} onClick={() => onChange(files.filter((x) => x.id !== f.id))}>
              Unlink
            </Button>
          </li>
        ))}
      </ul>
      <Hint>Files you link or unlink here are saved when you save the task.</Hint>
      <Group gap="xs" align="flex-end">
        <TextInput
          size="xs"
          label="Find a file by name"
          data-testid="task-file-search"
          value={q}
          onChange={(e) => setQ(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            void search()
          }}
        />
        <Button type="button" size="compact-md" variant="default" onClick={() => void search()}>
          Search
        </Button>
      </Group>
      {found ? (
        found.length ? (
          <ul aria-label="Files found" style={{ listStyle: 'none', margin: '4px 0 0', padding: 0 }}>
            {found
              .filter((f) => !files.some((x) => x.id === f.id))
              .map((f) => (
                <li key={f.id}>
                  <Button type="button" size="compact-sm" variant="subtle" data-testid="task-file-add" onClick={() => onChange([...files, f])}>
                    Link {f.relPath}
                  </Button>
                </li>
              ))}
          </ul>
        ) : (
          <Text size="sm" role="status">
            No files match.
          </Text>
        )
      ) : null}
      {error ? (
        <Text size="sm" c="red" role="alert">
          {error}
        </Text>
      ) : null}
    </fieldset>
  )
}

/** Everything about one task, edited in place; the description is saved on its own. */
export function TaskDetail({ task, options, defs, lock }: { task: TaskDetailData; options: TaskOptions; defs: FieldDef[]; /** Set when the task is linked to a GitHub issue (T2): those fields come from GitHub. */ lock?: GithubLock | null }) {
  const status = statusChoices(TASK_STATUSES, task.status, lock)
  const onGithub = lock ? (
    <GithubEdit lock={lock} />
  ) : null
  const router = useRouter()
  const [d, setD] = useState<Draft>(() => draftOf(task))
  const [base, setBase] = useState(task)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [editingText, setEditingText] = useState(false)
  // A newer copy from the server (after a save, or a change elsewhere) fills the fields the user has
  // not touched; what they are still editing stays.
  if (base.updatedAt !== task.updatedAt) {
    setBase(task)
    setD(rebase(draftOf(base), d, draftOf(task)))
  }
  const changes = changesOf(task, d, defs)
  const dirty = Object.keys(changes).length > 0
  const moved = d.projectId !== task.projectId
  const set = (patch: Partial<Draft>) => {
    setD((x) => ({ ...x, ...patch }))
    setMsg(null)
  }

  const save = async () => {
    if (busy || !dirty) return
    if (!d.title.trim()) return setErrors({ title: 'Give the task a title.' })
    setBusy(true)
    setErrors({})
    const r = await apiSend(`/api/tasks/${task.id}`, 'PATCH', changes, 'Could not save the task.')
    setBusy(false)
    if (!r.ok) {
      setErrors(Object.fromEntries(Object.entries(r.fieldErrors).map(([k, v]) => [k.replace(/^customFields\./, ''), v])))
      return setMsg({ text: r.error, bad: true })
    }
    setMsg({ text: 'Task saved.', bad: false })
    router.refresh()
  }

  const saveText = async (doc: Record<string, unknown>) => {
    const r = await apiSend(`/api/tasks/${task.id}`, 'PATCH', { description: doc }, 'Could not save the description.')
    if (!r.ok) return r.error
    setEditingText(false)
    router.refresh()
    return null
  }

  const remove = async () => {
    setBusy(true)
    const r = await apiSend(`/api/tasks/${task.id}`, 'DELETE', undefined, 'Could not delete the task.')
    setBusy(false)
    if (!r.ok) return setMsg({ text: r.error, bad: true })
    router.push('/tasks')
    router.refresh()
  }

  return (
    <Stack gap="lg">
      <form
        aria-label="Task fields"
        data-testid="task-detail-form"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <Stack gap="xs" maw={720}>
          <TextInput label="Title" data-testid="task-title" required maxLength={TITLE_MAX} value={d.title} error={errors.title} readOnly={Boolean(lock)} variant={lock ? 'filled' : undefined} description={lock ? onGithub : undefined} onChange={(e) => set({ title: e.currentTarget.value })} />
          <Group align="flex-end" gap="xs">
            <NativeSelect label="Status" data-testid="task-status" value={d.status} disabled={status.locked} description={status.note ?? undefined} onChange={(e) => set({ status: e.currentTarget.value })} data={status.choices.map((s) => ({ value: s, label: statusWord(s) }))} />
            <NativeSelect label="Priority" data-testid="task-priority" value={d.priority} onChange={(e) => set({ priority: e.currentTarget.value })} data={TASK_PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p]! }))} />
            {/* The value stays the YYYY-MM-DD text: it is never turned into a time, so it cannot shift a day. */}
            <TextInput label="Due date" type="date" data-testid="task-due" value={d.dueDate} error={errors.dueDate} onChange={(e) => set({ dueDate: e.currentTarget.value })} />
            {pick('Milestone', 'task-milestone', moved ? null : d.milestoneId, moved ? [] : options.milestones, (v) => set({ milestoneId: v }), errors.milestone)}
          </Group>
          <Group align="flex-end" gap="xs">
            {pick('Asset', 'task-asset', d.assetId, options.assets, (v) => set({ assetId: v }), errors.asset)}
            {pick('Version', 'task-version', d.versionId, options.versions, (v) => set({ versionId: v }), errors.version)}
            <NativeSelect label="Project" data-testid="task-project" value={String(d.projectId)} error={errors.project} onChange={(e) => set({ projectId: Number(e.currentTarget.value) })} data={options.projects.map((p) => ({ value: String(p.id), label: p.name }))} />
          </Group>
          {moved ? (
            <Alert color="orange" role="status" data-testid="task-move-warning">
              Milestones and labels belong to a project. Saving moves the task and clears both; you can choose new ones afterwards.
            </Alert>
          ) : null}
          <Group gap="sm">
            {task.assetId ? (
              <Link className="gg-link" href={`/assets/${task.assetId}`} data-testid="task-link">
                Open the asset
              </Link>
            ) : null}
            {task.versionId ? (
              <Link className="gg-link" href={`/versions/${task.versionId}`} data-testid="task-link">
                Open the version
              </Link>
            ) : null}
          </Group>
          <Checks legend="Assignees" testId="task-assignees" items={options.profiles} chosen={d.assignees} disabled={Boolean(lock)} onChange={(assignees) => set({ assignees })} />
          {lock ? <Hint>Assignees come from the issue’s assignees matched to profiles in Settings, Tasks. {onGithub}</Hint> : null}
          {errors.assignees ? (
            <Text size="sm" c="red" role="alert">
              {errors.assignees}
            </Text>
          ) : null}
          {moved ? null : <Checks legend="Labels" testId="task-labels" items={options.labels} chosen={d.labels} onChange={(labels) => set({ labels })} color emptyHint={<>Add labels for this project in <Link className="gg-link" href="/settings#h-tasks">Settings, Tasks</Link>.</>} />}
          {task.owner ? (
            <Text size="sm" data-testid="task-owner-text" title="An older free-text owner field. It is read-only.">
              Owner (text): {task.owner}
            </Text>
          ) : null}
          <FilePicker files={d.files} onChange={(files) => set({ files })} error={errors.files} />
          <CustomFieldsForm defs={defs} values={d.cf} onChange={(cf) => set({ cf })} errors={errors} idPrefix="task-cf" />
          {msg ? (
            <Alert color={msg.bad ? 'red' : 'green'} role={msg.bad ? 'alert' : 'status'} data-testid={msg.bad ? 'task-error' : 'task-saved'}>
              {msg.text}
            </Alert>
          ) : null}
          <Group>
            <Tip label="Nothing to save: no fields have changed" disabled={dirty}>
              <span>
                <Button type="submit" loading={busy} disabled={!dirty} data-testid="task-save">
                  Save task
                </Button>
              </span>
            </Tip>
            {confirming ? (
              <Group gap="xs" role="group" aria-label="Delete this task?">
                <Text size="sm">Delete this task and its comments?</Text>
                <Button type="button" size="compact-md" color="red" loading={busy} data-testid="task-delete-confirm" onClick={() => void remove()}>
                  Yes, delete
                </Button>
                <Button type="button" size="compact-md" variant="subtle" autoFocus onClick={() => setConfirming(false)}>
                  Keep
                </Button>
              </Group>
            ) : (
              <Button type="button" variant="subtle" color="red" data-testid="task-delete" onClick={() => setConfirming(true)}>
                Delete task
              </Button>
            )}
          </Group>
        </Stack>
      </form>

      <section aria-labelledby="td-h">
        <Title order={2} size="h3" id="td-h" mb="xs">
          Description
        </Title>
        {editingText ? <Hint>The description is saved with its own button, separately from the task fields above.</Hint> : null}
        {editingText ? (
          <RichTextEditor id="task-description-form" initial={task.description ?? undefined} placeholder="Describe the task" submitLabel="Save description" keepContent allowEmpty onSubmit={saveText} onCancel={() => setEditingText(false)} />
        ) : (
          <Stack gap="xs" align="flex-start">
            {task.description ? <RichTextView key={task.updatedAt} doc={task.description} testId="task-description" /> : <Text size="sm">No description.</Text>}
            {lock ? (
              <Text size="sm">The description comes from GitHub. {onGithub}</Text>
            ) : (
              <Button size="compact-md" variant="default" data-testid="task-description-edit" onClick={() => setEditingText(true)}>
                Edit description
              </Button>
            )}
          </Stack>
        )}
      </section>
    </Stack>
  )
}
