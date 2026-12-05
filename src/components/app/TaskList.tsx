'use client'

import { Alert, Badge, Button, Checkbox, Group, NativeSelect, Stack, Text, TextInput } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useRef, useState, useTransition } from 'react'

import { CustomFieldsForm, customFieldsToSend } from './CustomFieldsForm'
import type { CustomValues, FieldDef } from './CustomFieldsForm'
import { AssignTo } from './AssignTo'
import { Checks } from './Checks'
import { Hint } from './PageHeader'
import { apiSend } from './taskApi'
import type { TaskRowSync } from './taskQueryView'
import { STATUS_COLOR, STATUS_GLYPH, TASK_STATUSES, statusWord } from './tasksView'
import type { CreateTargetOption } from './tasksView'
import { SyncBadge } from '@/components/tasks/sync/SyncBadge'
import { RepoLabelPicker } from '@/components/tasks/tracker/RepoLabelPicker'
import { usePrefs } from '@/prefs/PrefsProvider'
import { describeTracker } from '@/tasks/providers/tracker'

import { Tip } from './Tip'


export interface TaskRow {
  id: number
  title: string
  /** The pre-T1 free-text owner: kept for data compatibility, hidden in unified rows. */
  owner: string
  status: string
  assetId: number | null
  versionId: number | null
  customFields: CustomValues
  sync?: TaskRowSync | null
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
  milestoneId: string
  dueOn: string
  labels: number[]
  cf: CustomValues
  /** Who a new task is assigned to (profile ids). */
  assignees: number[]
}

const toDraft = (fixed?: { assetId?: number; versionId?: number }, assignees: number[] = []): Draft => ({
  title: '',
  status: 'todo',
  assetId: String(fixed?.assetId ?? ''),
  versionId: String(fixed?.versionId ?? ''),
  milestoneId: '',
  dueOn: '',
  labels: [],
  cf: {},
  assignees,
})

function TaskForm({ projectId, assets, versions, profiles, milestones, labels, defs, fixed, defaultAssignees, createTarget, availableTargets, titleRef, onDone }: { defaultAssignees?: number[]; profiles?: LinkOption[]; milestones?: LinkOption[]; labels?: (LinkOption & { color?: string })[]; projectId: number; assets: LinkOption[]; versions: LinkOption[]; defs: FieldDef[]; fixed?: FixedLink; createTarget?: CreateTargetOption | null; availableTargets?: CreateTargetOption[]; titleRef?: React.RefObject<HTMLInputElement | null>; onDone: () => void }) {
  const [d, setD] = useState<Draft>(() => toDraft(fixed, defaultAssignees))
  const [error, setError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [pending, start] = useTransition()
  const hasSingleDefault = Boolean(createTarget)
  const hasMultipleChoices = !createTarget && Boolean(availableTargets?.length)
  const offersOnline = hasSingleDefault || hasMultipleChoices
  const [createOnline, setCreateOnline] = useState(offersOnline)
  const [chosenRepo, setChosenRepo] = useState('')
  const [madeLabels, setMadeLabels] = useState<{ id: number; name: string; color: string }[]>([])
  const [labelRefreshSeq, setLabelRefreshSeq] = useState(0)
  const effectiveTarget: CreateTargetOption | null = createTarget ?? (availableTargets?.find((t) => t.repo === chosenRepo) ?? null)
  const labelTarget: CreateTargetOption | null = effectiveTarget ?? createTarget ?? availableTargets?.[0] ?? null
  const missingRepoChoice = createOnline && hasMultipleChoices && !effectiveTarget
  const localTitleBox = useRef<HTMLInputElement>(null)
  const titleBox = titleRef ?? localTitleBox
  const { prefs, set } = usePrefs()
  // A new task on /tasks keeps its extra fields folded away until asked for; the choice is kept per profile.
  const foldable = !fixed
  const moreOpen = !foldable || prefs.taskForm.moreOpen || Object.keys(fieldErrors).some((k) => k !== 'title')

  const submit = () =>
    start(async () => {
      setError(null)
      setFieldErrors({})
      const customFields = customFieldsToSend(defs, undefined, d.cf)
      const input = {
        title: d.title.trim(),
        status: d.status,
        asset: d.assetId ? Number(d.assetId) : null,
        version: d.versionId ? Number(d.versionId) : null,
        ...(d.assignees.length ? { assignees: d.assignees } : {}),
        ...(d.milestoneId ? { milestone: Number(d.milestoneId) } : {}),
        ...(d.dueOn ? { dueDate: d.dueOn } : {}),
        ...(d.labels.length ? { labels: d.labels } : {}),
        ...(customFields ? { customFields } : {}),
      }
      const r = await apiSend<{ id?: number }>('/api/tasks', 'POST', { ...input, project: projectId, ...(fixed?.fileId ? { files: [fixed.fileId] } : {}) }, 'Could not create the task.')
      if (r.ok) {
        if (createOnline && effectiveTarget && typeof r.doc?.id === 'number') {
          try {
            const armed = window.gamegrid?.armGithubSend?.()
            const permit = armed ? await armed : null
            if (!permit || permit.ok) {
              const sendRes = await fetch(`/runtime/tasks/${r.doc.id}/tracker/send`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ repo: effectiveTarget.repo, anyway: false }),
              })
              const sendBody = (await sendRes.json().catch(() => null)) as { kind?: string; reason?: string } | null
              if (sendBody?.kind === 'not-sent' && sendBody.reason === 'label-gone') {
                setLabelRefreshSeq((n) => n + 1)
              }
            }
          } catch {
            // Keep the local task quiet on network/offline failure; pending_creates marks it "Will create on <name>".
          }
        }
        // The next new task starts empty, except for who it is for: that usually stays the same.
        setD({ ...toDraft(fixed), assignees: d.assignees })
        onDone()
        // Enter adds the task and the form stays ready for the next one.
        if (foldable) titleBox.current?.focus()
      } else {
        setError(r.error)
        setFieldErrors(Object.fromEntries(Object.entries(r.fieldErrors).map(([k, v]) => [k.replace(/^customFields./, ''), v])))
      }
    })

  const statusSelect = <NativeSelect label="Status" data-testid="task-status" value={d.status} onChange={(e) => setD({ ...d, status: e.currentTarget.value })} data={TASK_STATUSES.map((value) => ({ value, label: statusWord(value) }))} />
  const titleInput = <TextInput ref={titleBox} label="Title" required={foldable} style={foldable ? { flex: 1, minWidth: 220 } : undefined} data-testid="task-title" value={d.title} maxLength={256} error={fieldErrors.title} placeholder={foldable ? 'Add a task, then press Enter to add the next' : undefined} onChange={(e) => setD({ ...d, title: e.currentTarget.value })} />
  const people = profiles?.map((p) => ({ id: p.id, name: p.label }))
  const assignees = people ? foldable ? <AssignTo people={people} chosen={d.assignees} onChange={(next) => setD({ ...d, assignees: next })} /> : <Checks legend="Assignees" testId="task-assignees" items={people} chosen={d.assignees} onChange={(next) => setD({ ...d, assignees: next })} /> : null
  const onlineToggle = !offersOnline ? null : hasSingleDefault && createTarget ? (
    <Checkbox
      size="xs"
      data-testid="task-create-online"
      checked={createOnline}
      onChange={(e) => setCreateOnline(e.currentTarget.checked)}
      label={`Create on ${describeTracker(createTarget.kind).name} (${createTarget.repo})`}
    />
  ) : availableTargets?.length ? (
    <Group gap="xs" align="center" wrap="wrap">
      <Checkbox
        size="xs"
        data-testid="task-create-online"
        checked={createOnline}
        onChange={(e) => setCreateOnline(e.currentTarget.checked)}
        label={`Create on ${describeTracker(availableTargets[0]!.kind).name}`}
      />
      {createOnline ? (
        <NativeSelect
          size="xs"
          aria-label="Repository for new task"
          data-testid="task-create-repo"
          value={chosenRepo}
          onChange={(e) => setChosenRepo(e.currentTarget.value)}
          data={[{ value: '', label: '(choose a repository)' }, ...availableTargets.map((t) => ({ value: t.repo, label: t.repo }))]}
        />
      ) : null}
    </Group>
  ) : null
  const submitDisabled = !d.title.trim() || missingRepoChoice
  const submitRow = (
    <Group>
      <Tip label={!d.title.trim() ? 'Type a title first' : 'Choose a repository first'} disabled={!submitDisabled}>
        <span>
          <Button type="submit" loading={pending} disabled={submitDisabled} data-testid="task-create">
            Add task
          </Button>
        </span>
      </Tip>
    </Group>
  )
  const errorAlert = error ? (
    <Alert color="red" role="alert" data-testid="task-error">
      {error}
    </Alert>
  ) : null
  const link = (id: string, value: string, items: LinkOption[], key: 'milestoneId') => (
    <NativeSelect label="Milestone" data-testid={id} value={value} onChange={(e) => setD({ ...d, [key]: e.currentTarget.value })} data={[{ value: '', label: '(none)' }, ...items.map((m) => ({ value: String(m.id), label: m.label }))]} />
  )

  const assetVersion = fixed ? null : (
    <Group align="flex-end" gap="xs">
      <NativeSelect label="Asset" data-testid="task-asset" value={d.assetId} onChange={(e) => setD({ ...d, assetId: e.currentTarget.value })} data={[{ value: '', label: '(none)' }, ...assets.map((a) => ({ value: String(a.id), label: a.label }))]} />
      <NativeSelect label="Version" data-testid="task-version" value={d.versionId} onChange={(e) => setD({ ...d, versionId: e.currentTarget.value })} data={[{ value: '', label: '(none)' }, ...versions.map((v) => ({ value: String(v.id), label: v.label }))]} />
    </Group>
  )
  const customFields = <CustomFieldsForm defs={defs} values={d.cf} onChange={(cf) => setD({ ...d, cf })} errors={fieldErrors} idPrefix="task-cf" />
  const baseLabels = labels?.map((l) => ({ id: l.id, name: l.label, color: l.color })) ?? []
  const allFormLabels = [...baseLabels, ...madeLabels.filter((m) => !baseLabels.some((b) => b.id === m.id))].sort((a, b) => a.name.localeCompare(b.name))
  const labelsControl =
    labels !== undefined || labelTarget !== null ? (
      <Checks
        legend="Labels"
        testId="task-labels"
        items={allFormLabels}
        chosen={d.labels}
        onChange={(next) => setD({ ...d, labels: next })}
        color
        footer={
          labelTarget ? (
            <RepoLabelPicker
              projectId={projectId}
              connectionId={labelTarget.connectionId}
              repo={labelTarget.repo}
              refreshSeq={labelRefreshSeq}
              labels={allFormLabels}
              chosen={d.labels}
              onToggle={(id, checked) =>
                setD((prev) => ({
                  ...prev,
                  labels: checked ? (prev.labels.includes(id) ? prev.labels : [...prev.labels, id]) : prev.labels.filter((x) => x !== id),
                }))
              }
              onMade={(l) => {
                setMadeLabels((m) => [...m, l])
                setD((prev) => ({ ...prev, labels: prev.labels.includes(l.id) ? prev.labels : [...prev.labels, l.id] }))
              }}
            />
          ) : undefined
        }
      />
    ) : null

  if (foldable) {
    return (
      <form
        aria-label="New task"
        data-testid="task-form"
        className="gg-card"
        style={{ padding: 12, marginBottom: 12 }}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <Stack gap="xs">
          <Group align="flex-end" gap="xs" wrap="wrap">
            {titleInput}
            {statusSelect}
            {assignees}
            {submitRow}
          </Group>
          {onlineToggle ? <Group gap="xs" align="center" wrap="wrap">{onlineToggle}</Group> : null}
          <Group justify="space-between" gap="xs">
            <Text size="xs" c="dimmed">
              Enter adds the task and keeps this open for the next one. The assignee stays as you set it.
            </Text>
            <Button type="button" variant="subtle" size="compact-sm" aria-expanded={moreOpen} data-testid="task-more" onClick={() => set('taskForm', { moreOpen: !moreOpen })}>
              {moreOpen ? 'Fewer fields' : 'More fields'}
              {moreOpen ? '' : ' (asset, version, labels, milestone, due date…)'}
            </Button>
          </Group>
          {moreOpen ? (
            <Stack gap="xs" data-testid="task-more-fields">
              {assetVersion}
              <Group align="flex-end" gap="xs">
                {milestones ? link('task-milestone', d.milestoneId, milestones, 'milestoneId') : null}
                <TextInput label="Due date" type="date" data-testid="task-due" value={d.dueOn} error={fieldErrors.dueDate} onChange={(e) => setD({ ...d, dueOn: e.currentTarget.value })} />
              </Group>
              {labelsControl}
              {customFields}
            </Stack>
          ) : null}
          {errorAlert}
        </Stack>
      </form>
    )
  }

  return (
    <form
      aria-label="New task"
      data-testid="task-form"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <Stack gap="xs" maw={640}>
        <Group align="flex-end" gap="xs">
          {titleInput}
          {statusSelect}
        </Group>
        {assetVersion}
        {assignees}
        {onlineToggle}
        {customFields}
        {errorAlert}
        {submitRow}
      </Stack>
    </form>
  )
}

/** /tasks: the quick-add card, always there. The list is told to read itself again after each task. */
export function NewTask({ projectId, assets, versions, profiles, milestones, labels, defs, defaultAssignees, createTarget, availableTargets, titleRef }: { defaultAssignees?: number[]; projectId: number; assets: LinkOption[]; versions: LinkOption[]; profiles?: LinkOption[]; milestones?: LinkOption[]; labels?: (LinkOption & { color?: string })[]; defs: FieldDef[]; createTarget?: CreateTargetOption | null; availableTargets?: CreateTargetOption[]; titleRef?: React.RefObject<HTMLInputElement | null> }) {
  return <TaskForm projectId={projectId} assets={assets} versions={versions} profiles={profiles} milestones={milestones} labels={labels} defs={defs} defaultAssignees={defaultAssignees} createTarget={createTarget} availableTargets={availableTargets} titleRef={titleRef} onDone={() => window.dispatchEvent(new Event('gg:tasks-changed'))} />
}

/**
 * Tasks: create, delete and navigate to /tasks/[id] to edit. Used as a panel on asset, version and file
 * pages (`fixed` links new tasks to that page's item).
 */
export function TaskList({ projectId, tasks, assets, versions, defs, fixed }: { projectId: number; tasks: TaskRow[]; assets: LinkOption[]; versions: LinkOption[]; defs: FieldDef[]; fixed?: FixedLink }) {
  const router = useRouter()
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
              <Group gap="xs">
                <Badge variant="light" color={STATUS_COLOR[t.status]} data-testid="task-status-badge" data-status={t.status} aria-label={`Status: ${statusWord(t.status)}`}>
                  <span aria-hidden="true">{STATUS_GLYPH[t.status]}</span> {statusWord(t.status)}
                </Badge>
                <Link className="gg-link" href={`/tasks/${t.id}`} data-testid="task-row-title" style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                  {t.title}
                </Link>
                {t.sync ? <SyncBadge sync={t.sync} showLocal={false} /> : null}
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
                <Button component={Link} href={`/tasks/${t.id}`} size="compact-sm" variant="default" data-testid="task-edit" aria-label={`Edit task ${t.title}`}>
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
            </li>
          ))}
        </ul>
      )}
    </Stack>
  )
}
