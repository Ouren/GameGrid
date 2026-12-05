'use client'

import { Alert, Button, Group, NativeSelect, Stack, Text, TextInput, Title } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useEffect, useRef, useState } from 'react'

import { CustomFieldsForm, customFieldsToSend } from './CustomFieldsForm'
import type { FieldDef } from './CustomFieldsForm'
import { searchFilesToAdd } from './assetActions'
import { NewTaskLabel } from './NewTaskLabel'
import { Checks } from './Checks'
import { Hint } from './PageHeader'
import { RichTextEditor, RichTextView } from './RichTextEditor'
import { apiSend } from './taskApi'
import type { Named, TaskDetailData, TaskFile, TaskOptions } from './taskDetailView'
import { BODY_READ_ONLY } from '../tasks/github/writeText'
import { FieldNote } from '../tasks/sync/FieldNote'
import { useTaskSync } from '../tasks/sync/TaskSync'
import { FIELD_LABEL, missingFieldKeys, missingFieldsText, unmatchedText } from '../tasks/sync/syncView'
import { RepoLabelPicker } from '../tasks/tracker/RepoLabelPicker'
import type { FieldKey } from '../tasks/sync/syncView'
import { ONE_WAY_FIELDS, type HybridField } from '@/tasks/sync/screenTypes'

/** The fields that never leave GameGrid have no field of the tracker to choose a side of. */
const isSynced = (key: FieldKey): key is HybridField => key !== 'project' && key !== 'files'

/** The Properties card's fields that live in a custom field of the tracker, in the order the card shows them. */
const MISSING_ORDER: FieldKey[] = ['priority', 'startDate', 'dueDate', 'effort', 'asset', 'version', 'artReview']

import { PRIORITY_LABEL, TASK_PRIORITIES, TASK_STATUSES, statusWord } from './tasksView'

const TITLE_MAX = 256

interface Draft {
  title: string
  status: string
  priority: string
  dueDate: string
  startDate: string
  effort: string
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
  startDate: t.startDate,
  effort: t.effort,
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

/**
 * Only what changed is sent, so a save never undoes an edit made elsewhere to another field. `was` is what
 * the task held when the draft was last in step with it: the server's copy, or what was just saved.
 */
export function changesOf(before: TaskDetailData, d: Draft, defs: FieldDef[], was: Draft = draftOf(before)): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (d.title.trim() !== was.title) out.title = d.title.trim()
  if (d.status !== was.status) out.status = d.status
  if (d.priority !== was.priority) out.priority = d.priority
  if (d.dueDate !== was.dueDate) out.dueDate = d.dueDate || null
  if (d.startDate !== was.startDate) out.startDate = d.startDate || null
  if (d.effort.trim() !== was.effort) out.effort = d.effort.trim() || null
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

const pick = (label: string, testId: string, value: number | null, items: Named[], onChange: (v: number | null) => void, error?: string) => (
  <NativeSelect label={label} data-testid={testId} error={error} value={value === null ? '' : String(value)} onChange={(e) => onChange(e.currentTarget.value ? Number(e.currentTarget.value) : null)} data={[{ value: '', label: '(none)' }, ...items.map((i) => ({ value: String(i.id), label: i.name }))]} />
)

export function FilePicker({ files, onChange, error }: { files: TaskFile[]; onChange: (next: TaskFile[]) => void; error?: string }) {
  const [q, setQ] = useState('')
  const [found, setFound] = useState<TaskFile[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [searchError, setSearchError] = useState(false)
  const search = async () => {
    setLoading(true)
    setSearchError(false)
    try {
      const res = await searchFilesToAdd(q)
      setFound(res as TaskFile[])
    } catch {
      setFound(null)
      setSearchError(true)
    } finally {
      setLoading(false)
    }
  }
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
      <Hint>Linked files name files on this computer, so they stay in GameGrid.</Hint>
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
        <Button type="button" size="compact-md" variant="default" data-testid="task-file-search-submit" onClick={() => void search()}>
          Search
        </Button>
      </Group>
      {loading ? (
        <Text size="sm" c="dimmed" role="status" data-testid="file-picker-loading">
          Searching files…
        </Text>
      ) : searchError ? (
        <Group gap="xs" role="alert" data-testid="file-picker-error">
          <Text size="sm" c="red">
            Search failed.
          </Text>
          <Button type="button" size="compact-sm" variant="default" data-testid="file-picker-retry" onClick={() => void search()}>
            Try again
          </Button>
        </Group>
      ) : found ? (
        found.length ? (
          <ul aria-label="Files found" style={{ listStyle: 'none', margin: '4px 0 0', padding: 0 }}>
            {found.map((f) => {
              const linked = files.some((x) => x.id === f.id)
              return (
                <li key={f.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {linked ? (
                    <Text size="sm" c="dimmed" data-testid="file-picker-already">
                      {f.relPath} — Already linked
                    </Text>
                  ) : (
                    <Button type="button" size="compact-sm" variant="subtle" data-testid="task-file-add" onClick={() => onChange([...files, f])}>
                      Link {f.relPath}
                    </Button>
                  )}
                </li>
              )
            })}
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

/**
 * Everything about one task, one set of fields. Every edit is saved on this computer a moment after it is
 * made, online or offline; what the tracker holds is told under each field, and only the floating Send
 * button sends anything. The description is saved with its own button.
 */
export function TaskDetail({ task, options, defs }: { task: TaskDetailData; options: TaskOptions; defs: FieldDef[] }) {
  const sync = useTaskSync()
  const router = useRouter()
  const [d, setD] = useState<Draft>(() => draftOf(task))
  const [base, setBase] = useState(task)
  // What the task holds as far as this page knows: the server's copy, and after a save the draft that was just
  // saved. The `task` prop only catches up when the page has been read again, and a draft measured against it
  // looks unsaved until then, which saved the same change again and again on a slow page.
  const [saved, setSaved] = useState<Draft>(() => draftOf(task))
  // Labels made on this page, shown at once; the served list catches up after the next refresh.
  const [madeLabels, setMadeLabels] = useState<TaskOptions['labels']>([])
  const allLabels = [...options.labels, ...madeLabels.filter((m) => !options.labels.some((o) => o.id === m.id))].sort((a, b) => a.name.localeCompare(b.name))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [editingText, setEditingText] = useState(false)
  // A newer copy from the server (after a save, or a change elsewhere) fills the fields the user has
  // not touched; what they are still editing stays.
  if (base.updatedAt !== task.updatedAt) {
    setBase(task)
    setSaved(draftOf(task))
    setD(rebase(draftOf(base), d, draftOf(task)))
  }
  const changes = changesOf(task, d, defs, saved)
  const dirty = Object.keys(changes).length > 0
  const moved = d.projectId !== task.projectId
  const set = (patch: Partial<Draft>) => {
    setD((x) => ({ ...x, ...patch }))
    setMsg(null)
    sync.clearNotice()
  }
  /** Ticks a label on the draft as it is now: a tick or untick made while a label was being added is kept. */
  const tickLabel = (id: number) => {
    setD((x) => (x.labels.includes(id) ? x : { ...x, labels: [...x.labels, id] }))
    setMsg(null)
    sync.clearNotice()
  }
  const failedFor = useRef('')

  /** Saves what changed. true: nothing is waiting any more (saved, or nothing to save); false: refused or in flight. */
  const run = async (): Promise<boolean> => {
    if (busy) return false
    if (!dirty) return true
    if (!d.title.trim()) {
      failedFor.current = JSON.stringify(d)
      setErrors({ title: 'Give the task a title.' })
      return false
    }
    const sent = d
    setBusy(true)
    setErrors({})
    const r = await apiSend(`/api/tasks/${task.id}`, 'PATCH', changes, 'Could not save the task.')
    setBusy(false)
    if (!r.ok) {
      failedFor.current = JSON.stringify(d)
      setErrors(Object.fromEntries(Object.entries(r.fieldErrors).map(([k, v]) => [k.replace(/^customFields\./, ''), v])))
      setMsg({ text: r.error, bad: true })
      return false
    }
    // What was sent is saved: from here on only a further edit is a change, however long the page takes to
    // be read again.
    setSaved({ ...sent, title: sent.title.trim(), effort: sent.effort.trim() })
    setMsg({ text: 'Saved on this computer.', bad: false })
    void sync.reload()
    router.refresh()
    return true
  }
  // The save that is running, so a Send can wait for it.
  const inflight = useRef<Promise<boolean> | null>(null)
  const save = () => {
    const p = run()
    inflight.current = p
    void p.finally(() => {
      if (inflight.current === p) inflight.current = null
    })
    return p
  }
  // The latest save and whether anything waits to be saved, for the timer below and for Send: they must not
  // run a stale copy of the draft.
  const latestSave = useRef(save)
  const latestDirty = useRef(dirty)
  useEffect(() => {
    latestSave.current = save
    latestDirty.current = dirty
  })
  // Send first saves what was just typed, so it carries what the screen shows (the timer below would only
  // have saved it a moment later). A refused value stops the Send.
  const { registerBeforeSend } = sync
  useEffect(
    () =>
      registerBeforeSend(async () => {
        for (let round = 0; round < 3; round++) {
          // Nothing running and nothing to save: no waiting at all, so a Send follows the click at once (the
          // confirmation needs the person's click to be recent).
          if (!inflight.current && !latestDirty.current) return true
          if (inflight.current) await inflight.current
          // Let the screen catch up with the save that just finished.
          await new Promise((r) => setTimeout(r, 50))
          if (!latestDirty.current) return true
          if (!(await latestSave.current())) return !latestDirty.current
          await new Promise((r) => setTimeout(r, 50))
        }
        return !latestDirty.current
      }),
    [registerBeforeSend],
  )
  // Saved a moment after the last edit; a change the server refused is not tried again until it changes.
  useEffect(() => {
    if (!dirty || busy || failedFor.current === JSON.stringify(d)) return
    const t = setTimeout(() => void latestSave.current(), 800)
    return () => clearTimeout(t)
  }, [d, dirty, busy])

  const saveText = async (doc: Record<string, unknown>) => {
    const r = await apiSend(`/api/tasks/${task.id}`, 'PATCH', { description: doc }, 'Could not save the description.')
    if (!r.ok) return r.error
    setEditingText(false)
    void sync.reload()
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

  // How a field stands against the tracker: tinted when changed here, with its note under it.
  const tint = (key: FieldKey) => (sync.notes[key]?.state === 'changed' ? 'gg-field-changed' : undefined)
  // GitHub having no field of that name is the same for several fields: it is said once, under the Properties
  // card, and a field keeps its own line only when it has something different to say.
  const missing = missingFieldKeys(sync.notes, MISSING_ORDER)
  const trackerName = sync.sync?.tracker?.name ?? 'GitHub'
  const note = (key: FieldKey) => {
    if (missing.includes(key)) return null
    const h = isSynced(key) ? key : null
    return (
      <FieldNote
        field={key}
        label={FIELD_LABEL[key]}
        sync={sync.notes[key]}
        trackerName={trackerName}
        localOnlyMilestone={key === 'milestone' ? sync.localOnlyMilestone : undefined}
        onMilestoneSent={
          key === 'milestone'
            ? async () => {
                await sync.reload()
                router.refresh()
              }
            : undefined
        }
        onUndo={h && !ONE_WAY_FIELDS.has(h) ? () => void sync.resolve(h, 'theirs') : undefined}
        onKeepMine={h ? () => void sync.resolve(h, 'mine') : undefined}
        onUseTheirs={h ? () => void sync.resolve(h, 'theirs') : undefined}
      />
    )
  }
  const stays = (key: FieldKey) => (sync.sync ? <FieldNote field={key} label={FIELD_LABEL[key]} sync={{ state: 'local' }} /> : null)
  // Art Review is the version's review, sent with this task; GitHub's value never changes it, but is shown when it differs.
  const review = sync.sync?.fields.artReview
  const reviewHere = typeof review?.local === 'string' ? review.local : null
  const reviewThere = review && review.state === 'same' && typeof review.remote === 'string' && review.remote.toLowerCase() !== (reviewHere ?? '').toLowerCase() ? review.remote : null
  const bodyLocked = sync.bodyLocked
  const issueUrl = sync.data?.item?.url
  const effortOptions = sync.optionsOf('effort')
  const unmatchedLine = unmatchedText(sync.unmatched)

  return (
    <div className="gg-taskpage" role="group" aria-label="Task fields" data-testid="task-detail-form">
      <Stack gap="md" className="gg-task-main">
        <div className={`gg-card ${tint('title') ?? ''}`}>
          <TextInput label="Title" data-testid="task-title" required maxLength={TITLE_MAX} value={d.title} error={errors.title} onChange={(e) => set({ title: e.currentTarget.value })} />
          {note('title')}
        </div>

        <section aria-labelledby="td-h" className={`gg-card ${tint('description') ?? ''}`}>
          <Title order={2} size="h3" id="td-h" mb="xs">
            Description
          </Title>
          {editingText ? <Hint>The description is saved with its own button, separately from the task fields.</Hint> : null}
          {editingText ? (
            <RichTextEditor id="task-description-form" initial={task.description ?? undefined} placeholder="Describe the task" submitLabel="Save description" keepContent allowEmpty onSubmit={saveText} onCancel={() => setEditingText(false)} />
          ) : (
            <Stack gap="xs" align="flex-start">
              {task.description ? <RichTextView key={task.updatedAt} doc={task.description} testId="task-description" /> : <Text size="sm">No description.</Text>}
              {bodyLocked ? (
                <Text size="sm" data-testid="task-edit-on-github">
                  {BODY_READ_ONLY[bodyLocked]}{' '}
                  {issueUrl && issueUrl.startsWith('https://') ? (
                    <a className="gg-link" href={issueUrl} target="_blank" rel="noreferrer noopener">
                      Edit on GitHub
                    </a>
                  ) : null}
                </Text>
              ) : (
                <Button size="compact-md" variant="default" data-testid="task-description-edit" onClick={() => setEditingText(true)}>
                  Edit description
                </Button>
              )}
            </Stack>
          )}
          {note('description')}
        </section>

        <div className="gg-card">
          <FilePicker files={d.files} onChange={(files) => set({ files })} error={errors.files} />
          {stays('files')}
        </div>
        {defs.length ? (
          <div className="gg-card">
            <CustomFieldsForm defs={defs} values={d.cf} onChange={(cf) => set({ cf })} errors={errors} idPrefix="task-cf" />
          </div>
        ) : null}

        <Group gap="sm" align="center">
          <div role={msg?.bad ? 'alert' : 'status'} data-testid={msg ? (msg.bad ? 'task-error' : 'task-saved') : undefined}>
            {msg ? (
              <Text size="sm" c={msg.bad ? 'red' : 'dimmed'}>
                {msg.text}
              </Text>
            ) : null}
          </div>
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

      <aside className="gg-task-props gg-card" aria-label="Properties">
        <Stack gap="sm">
          <div className={tint('status')}>
            <NativeSelect label="Status" data-testid="task-status" value={d.status} onChange={(e) => set({ status: e.currentTarget.value })} data={TASK_STATUSES.map((s) => ({ value: s, label: statusWord(s) }))} />
            {sync.sync ? (
              <Text size="xs" c="dimmed" mt={4} data-testid="task-status-hint">
                Done closes the issue as completed and Cancelled closes it as not planned. Backlog, To do, In progress, In review and Blocked keep it open. Blocked shows on GitHub as In progress with a “blocked” label.
              </Text>
            ) : null}
            {note('status')}
          </div>
          <div className={tint('assignees')}>
            <Checks legend="Assignees" testId="task-assignees" items={options.profiles} chosen={d.assignees} onChange={(assignees) => set({ assignees })} />
            {errors.assignees ? (
              <Text size="sm" c="red" role="alert">
                {errors.assignees}
              </Text>
            ) : null}
            {note('assignees')}
            {unmatchedLine ? (
              <p className="gg-fnote" data-testid="note-assignees-unmatched">
                {unmatchedLine} Match them in <Link className="gg-link" href="/settings#h-gh">GitHub users and profiles</Link>.
              </p>
            ) : null}
          </div>
          {moved ? null : (
            <div className={tint('labels')}>
              <Checks
                legend="Labels"
                testId="task-labels"
                items={allLabels}
                chosen={d.labels}
                onChange={(labels) => set({ labels })}
                color
                emptyHint="Add the first one below."
                footer={
                  <>
                    <NewTaskLabel projectId={d.projectId} labels={allLabels} chosen={d.labels} sendable={sync.view !== null} onTick={tickLabel} onMade={(l) => (setMadeLabels((m) => [...m, l]), tickLabel(l.id))} />
                    <RepoLabelPicker
                      projectId={d.projectId}
                      taskId={task.id}
                      repo={sync.sync?.tracker?.repo ?? (sync.repo || undefined)}
                      refreshSeq={sync.labelRefreshSeq ?? 0}
                      labels={allLabels}
                      chosen={d.labels}
                      onToggle={(id, checked) => set({ labels: checked ? (d.labels.includes(id) ? d.labels : [...d.labels, id]) : d.labels.filter((x) => x !== id) })}
                      onMade={(l) => (setMadeLabels((m) => [...m, l]), tickLabel(l.id))}
                    />
                    <Hint>
                      Rename, recolour or delete labels in <Link className="gg-link" href="/settings#h-tasks">Settings, Tasks</Link>.
                    </Hint>
                  </>
                }
              />
              {note('labels')}
            </div>
          )}
          <div className={tint('milestone')}>
            {pick('Milestone', 'task-milestone', moved ? null : d.milestoneId, moved ? [] : options.milestones, (v) => set({ milestoneId: v }), errors.milestone)}
            {note('milestone')}
          </div>
          <div className={tint('priority')}>
            <NativeSelect label="Priority" data-testid="task-priority" value={d.priority} onChange={(e) => set({ priority: e.currentTarget.value })} data={TASK_PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p]! }))} />
            {note('priority')}
          </div>
          {/* Dates stay the YYYY-MM-DD text: never turned into a time, so they cannot shift a day. */}
          <div className={tint('startDate')}>
            <TextInput label="Start date" type="date" data-testid="task-start" value={d.startDate} error={errors.startDate} onChange={(e) => set({ startDate: e.currentTarget.value })} />
            {note('startDate')}
          </div>
          <div className={tint('dueDate')}>
            <TextInput label="Due date" type="date" data-testid="task-due" value={d.dueDate} error={errors.dueDate} onChange={(e) => set({ dueDate: e.currentTarget.value })} />
            {note('dueDate')}
          </div>
          <div className={tint('effort')}>
            {effortOptions?.length ? (
              <NativeSelect label="Effort" data-testid="task-effort" value={d.effort} error={errors.effort} onChange={(e) => set({ effort: e.currentTarget.value })} data={['', ...(effortOptions.includes(d.effort) || !d.effort ? effortOptions : [d.effort, ...effortOptions])].map((o) => ({ value: o, label: o || '(none)' }))} />
            ) : (
              <TextInput label="Effort" data-testid="task-effort" maxLength={100} value={d.effort} error={errors.effort} onChange={(e) => set({ effort: e.currentTarget.value })} />
            )}
            {note('effort')}
          </div>
          <div className={tint('asset')}>
            {pick('Asset', 'task-asset', d.assetId, options.assets, (v) => set({ assetId: v }), errors.asset)}
            {note('asset')}
          </div>
          <div className={tint('version')}>
            {pick('Version', 'task-version', d.versionId, options.versions, (v) => set({ versionId: v }), errors.version)}
            {note('version')}
          </div>
          {sync.sync && task.versionId ? (
            <div className={tint('artReview')} data-testid="task-art-review">
              <Text size="sm">
                Art Review: {reviewHere ?? 'none'} <Text span size="xs" c="dimmed">(the version’s review; change it on the version)</Text>
              </Text>
              {reviewThere ? (
                <Text size="xs" c="dimmed" data-testid="task-art-review-github">
                  On GitHub: {reviewThere}. GitHub’s value never changes the version’s review.
                </Text>
              ) : null}
              {note('artReview')}
            </div>
          ) : null}
          <NativeSelect label="Project" data-testid="task-project" value={String(d.projectId)} error={errors.project} onChange={(e) => set({ projectId: Number(e.currentTarget.value) })} data={options.projects.map((p) => ({ value: String(p.id), label: p.name }))} />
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
          {task.owner ? (
            <Text size="sm" data-testid="task-owner-text" title="An older free-text owner field. It is read-only.">
              Owner (text): {task.owner}
            </Text>
          ) : null}
          {missing.length ? (
            <p className="gg-fnote" data-testid="note-missing-fields">
              {missingFieldsText(missing, missing.some((k) => sync.notes[k]?.note === 'fields-not-read'))}
            </p>
          ) : null}
        </Stack>
      </aside>
    </div>
  )
}
