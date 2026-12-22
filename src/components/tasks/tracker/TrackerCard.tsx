'use client'

import { Alert, Badge, Button, Group, NativeSelect, Skeleton, Stack, Text, TextInput } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useRef, useState } from 'react'

import { Hint } from '@/components/app/PageHeader'
import type { TaskRowSync, TaskSyncBadgeState } from '@/components/app/taskQueryView'
import { apiSend } from '@/components/app/taskApi'
import { describeTracker } from '@/tasks/providers/tracker'

import { changeLine, commitLine, issueRef, syncStateText, type LinkPreview, type TaskConnection, type TaskGithubData, type TaskPullView } from '../github/githubTasksView'
import { escapeCancels, useReturnFocus } from '../github/useReturnFocus'
import { CreatedNotLinked, MayExist } from '../github/writeParts'
import { SyncBadge } from '../sync/SyncBadge'
import { sendButtonState } from '../sync/syncView'
import { useTaskSync } from '../sync/TaskSync'

type Named = { id: number; name: string }

const capFirst = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)

type ChipTone = 'ok' | 'warn' | 'bad' | 'muted' | 'info'

const CHIP_STYLES: Record<ChipTone, { borderColor: string; background: string; color: string }> = {
  ok: { borderColor: 'var(--mantine-color-default-border)', background: 'var(--gg-ok-bg)', color: 'var(--gg-ok)' },
  warn: { borderColor: 'var(--gg-warn-bd)', background: 'var(--gg-warn-bg)', color: 'var(--gg-warn)' },
  bad: { borderColor: 'var(--gg-bad-bd)', background: 'var(--gg-bad-bg)', color: 'var(--gg-bad)' },
  info: { borderColor: 'var(--mantine-color-default-border)', background: 'var(--gg-tint)', color: 'var(--mantine-color-text)' },
  muted: { borderColor: 'var(--mantine-color-default-border)', background: 'transparent', color: 'var(--mantine-color-dimmed)' },
}

function PrChip({ tone, glyph, label, testId }: { tone: ChipTone; glyph: string; label: string; testId: string }) {
  const st = CHIP_STYLES[tone]
  return (
    <span
      data-testid={testId}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '0 6px',
        border: `1px solid ${st.borderColor}`,
        borderRadius: 999,
        fontSize: 11,
        fontWeight: 600,
        lineHeight: '16px',
        whiteSpace: 'nowrap',
        background: st.background,
        color: st.color,
      }}
    >
      <span aria-hidden="true">{glyph}</span>
      <span>{label}</span>
    </span>
  )
}

function pullStateChip(state: string): { tone: ChipTone; glyph: string; label: string } {
  switch (state) {
    case 'merged':
      return { tone: 'ok', glyph: '✓', label: 'Merged' }
    case 'open':
      return { tone: 'info', glyph: '○', label: 'Open' }
    case 'draft':
      return { tone: 'muted', glyph: '◌', label: 'Draft' }
    case 'closed':
      return { tone: 'muted', glyph: '⊘', label: 'Closed' }
    default:
      return { tone: 'muted', glyph: '○', label: capFirst(state || 'Open') }
  }
}

function pullReviewChip(review: TaskPullView['review']): { tone: ChipTone; glyph: string; label: string } | null {
  switch (review) {
    case 'approved':
      return { tone: 'ok', glyph: '✓', label: 'Approved' }
    case 'changes':
      return { tone: 'warn', glyph: '!', label: 'Changes requested' }
    case 'pending':
      return { tone: 'muted', glyph: '◑', label: 'Review pending' }
    default:
      return null
  }
}

function pullChecksChip(checks: TaskPullView['checks']): { tone: ChipTone; glyph: string; label: string } | null {
  switch (checks) {
    case 'pass':
      return { tone: 'ok', glyph: '✓', label: 'Checks passing' }
    case 'fail':
      return { tone: 'bad', glyph: '✕', label: 'Checks failing' }
    case 'running':
      return { tone: 'info', glyph: '◌', label: 'Checks running' }
    default:
      return null
  }
}

function formatWaitingTime(iso: string): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

/** A link to an external tracker: always the system browser, never inside the app. */
function Outside({ href, children, testId }: { href: string; children: React.ReactNode; testId?: string }) {
  return href.startsWith('https://') ? (
    <a className="gg-link" href={href} target="_blank" rel="noreferrer noopener" data-testid={testId} style={{ overflowWrap: 'anywhere' }}>
      {children}
    </a>
  ) : (
    <span data-testid={testId}>{children}</span>
  )
}

function LinkForm({
  taskId,
  trackerName,
  itemNoun,
  connections,
  profiles,
  onChanged,
}: {
  taskId: number
  trackerName: string
  itemNoun: string
  connections: TaskConnection[]
  profiles: Named[]
  onChanged: () => void
}) {
  const [connection, setConnection] = useState(connections[0]?.id ?? 0)
  const [ref, setRef] = useState('')
  const [preview, setPreview] = useState<LinkPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const names = new Map(profiles.map((p) => [p.id, p.name]))
  const previewButton = useRef<HTMLButtonElement>(null)
  const nounWord = capFirst(itemNoun)
  const send = async (dryRun: boolean) => {
    if (!ref.trim()) return setError(`Paste an ${itemNoun}: #123, owner/repo#123 or its link.`)
    setBusy(true)
    setError(null)
    const r = await apiSend<LinkPreview>(`/runtime/tasks/${taskId}/link`, 'POST', { connection, ref: ref.trim(), dryRun }, 'Could not link.')
    setBusy(false)
    if (!r.ok) return setError(r.error)
    if (dryRun) return setPreview(r.doc)
    setPreview(null)
    onChanged()
  }
  return (
    <Stack gap="xs" data-testid="tgh-link-form">
      <form
        aria-label={`Link to a ${trackerName} ${itemNoun}`}
        onSubmit={(e) => {
          e.preventDefault()
          void send(true)
        }}
      >
        <Group gap="xs" align="flex-end" wrap="wrap">
          {connections.length > 1 ? (
            <NativeSelect
              size="xs"
              label="Connection"
              value={String(connection)}
              onChange={(e) => (setConnection(Number(e.currentTarget.value)), setPreview(null))}
              data={connections.map((c) => ({ value: String(c.id), label: c.repos.map((r) => r.fullName).join(', ') }))}
            />
          ) : null}
          <TextInput
            size="xs"
            label={nounWord}
            placeholder={`#123, owner/repo#123 or the ${itemNoun} link`}
            data-testid="tgh-link-ref"
            maxLength={300}
            value={ref}
            onChange={(e) => {
              setRef(e.currentTarget.value)
              setPreview(null)
            }}
          />
          <Button ref={previewButton} type="submit" size="compact-md" variant="default" loading={busy && !preview} data-testid="tgh-link-preview">
            Preview
          </Button>
        </Group>
      </form>
      {preview ? (
        <Stack gap={4} data-testid="tgh-link-preview-result">
          <Text size="sm">
            <Outside href={preview.item.url}>{issueRef(preview.item.repo, preview.item.number)}</Outside> {preview.item.title} ({preview.item.state})
          </Text>
          {preview.changes.length ? (
            <>
              <Text size="sm" fw={500}>
                Linking replaces:
              </Text>
              <ul style={{ margin: 0, paddingLeft: 18 }} data-testid="tgh-link-changes">
                {preview.changes.map((c) => (
                  <li key={c.field} data-field={c.field}>
                    <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                      {changeLine(c, names)}
                    </Text>
                  </li>
                ))}
              </ul>
              <Hint>Every replaced value, the old description included, is kept in the change log.</Hint>
            </>
          ) : (
            <Text size="sm">Nothing on the task changes.</Text>
          )}
          <Group gap="xs">
            <Button type="button" size="compact-md" loading={busy} data-testid="tgh-link-confirm" onClick={() => void send(false)}>
              {preview.changes.length ? 'Link and replace' : 'Link'}
            </Button>
            <Button type="button" size="compact-md" variant="subtle" onClick={() => (setPreview(null), previewButton.current?.focus())}>
              Cancel
            </Button>
          </Group>
        </Stack>
      ) : null}
      {error ? (
        <Text size="sm" c="red" role="alert" data-testid="tgh-link-error">
          {error}
        </Text>
      ) : null}
    </Stack>
  )
}

function LinkedDetails({
  data,
  taskId,
  trackerName,
  showPulls,
  onChanged,
}: {
  data: TaskGithubData
  taskId: number
  trackerName: string
  showPulls: boolean
  onChanged: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const unlinkButton = useReturnFocus(confirming)
  if (!data.link) return null

  const unlink = async () => {
    setBusy(true)
    const r = await apiSend(`/runtime/tasks/${taskId}/unlink`, 'POST', undefined, 'Could not unlink.')
    setBusy(false)
    if (!r.ok) return setError(r.error)
    onChanged()
  }

  return (
    <Stack gap="xs" data-testid="tgh-linked">
      {data.willClose.length ? (
        <Text size="sm" data-testid="tgh-will-close">
          Will close: {data.willClose.join(', ')}
        </Text>
      ) : null}
      {showPulls && data.pulls.length ? (
        <div>
          <Text size="sm" fw={500}>
            Pull requests
          </Text>
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }} data-testid="tgh-pulls">
            {data.pulls.map((p) => {
              if (p.unavailable) {
                return (
                  <li key={`${p.repo}#${p.number}`} data-testid="tgh-pull-row" style={{ marginBottom: 4 }}>
                    <Group gap={6} wrap="wrap" align="center">
                      <Text size="sm" span style={{ overflowWrap: 'anywhere' }}>
                        <Outside href="">{issueRef(p.repo, p.number)}</Outside>
                        {p.title ? ` ${p.title}` : ''}
                      </Text>
                      <PrChip tone="muted" glyph="✕" label="Not available" testId="tgh-pull-unavailable" />
                    </Group>
                  </li>
                )
              }
              const st = pullStateChip(p.state)
              const rev = pullReviewChip(p.review)
              const chk = pullChecksChip(p.checks)
              return (
                <li key={`${p.repo}#${p.number}`} data-testid="tgh-pull-row" style={{ marginBottom: 4 }}>
                  <Group gap={6} wrap="wrap" align="center">
                    <Text size="sm" span style={{ overflowWrap: 'anywhere' }}>
                      <Outside href={p.url}>{issueRef(p.repo, p.number)}</Outside> {p.title}
                      {p.closes ? ', will close it' : ''}
                    </Text>
                    <PrChip tone={st.tone} glyph={st.glyph} label={st.label} testId="tgh-pull-state" />
                    {rev ? <PrChip tone={rev.tone} glyph={rev.glyph} label={rev.label} testId="tgh-pull-review" /> : null}
                    {chk ? <PrChip tone={chk.tone} glyph={chk.glyph} label={chk.label} testId="tgh-pull-checks" /> : null}
                  </Group>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
      {data.commits.length ? (
        <div>
          <Text size="sm" fw={500}>
            Commits that mention it
          </Text>
          <ul style={{ margin: 0, paddingLeft: 18 }} data-testid="tgh-commits">
            {data.commits.map((c) => (
              <li key={c.oid}>
                <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                  {commitLine(c)}
                </Text>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {error ? (
        <Text size="sm" c="red" role="alert">
          {error}
        </Text>
      ) : null}
      {confirming ? (
        <Group gap="xs" role="group" aria-label={`Unlink from ${trackerName}?`} onKeyDown={escapeCancels(() => setConfirming(false))}>
          <Text size="sm">Unlink? The task stays as it is now, as a local task. Nothing changes on {trackerName}.</Text>
          <Button type="button" size="compact-md" color="red" loading={busy} data-testid="tgh-unlink-confirm" onClick={() => void unlink()}>
            Unlink
          </Button>
          <Button type="button" size="compact-md" variant="subtle" autoFocus onClick={() => setConfirming(false)}>
            Keep
          </Button>
        </Group>
      ) : (
        <div>
          <Button ref={unlinkButton} type="button" size="compact-md" variant="subtle" data-testid="tgh-unlink" onClick={() => setConfirming(true)}>
            Unlink from {trackerName}
          </Button>
        </div>
      )}
    </Stack>
  )
}

/**
 * Single tracker status & link card shown directly below the task title on /tasks/[id].
 * Merges the former TaskSyncHeader status line and TaskGithubPanel into one card with fixed-height skeleton loading.
 * Linked: a status summary plus a "Go to Send" link to SendDock (#gg-send), which owns every send, review and retry.
 * Unlinked: Create on the tracker (with the MayExist / CreatedNotLinked recovery) and Link an existing item.
 */
export function TrackerCard({ taskId, profiles }: { taskId: number; profiles: Named[] }) {
  const t = useTaskSync()
  const router = useRouter()
  const [refreshing, setRefreshing] = useState(false)
  const data = t.data
  const connections = t.connections ?? []

  if (data === undefined) {
    return (
      <section className="gg-card" data-testid="tracker-card" aria-busy="true" aria-label="Tracker status loading" style={{ minHeight: 88 }}>
        <Stack gap="xs" data-testid="tracker-card-skeleton">
          <Skeleton height={18} width="35%" />
          <Skeleton height={28} width="65%" />
        </Stack>
      </section>
    )
  }

  if (data && !data.link && !connections.length) return null

  const changed = () => {
    void t.reload()
    router.refresh()
  }

  const tracker = t.sync?.tracker
  const trackerKind = tracker?.kind ?? connections[0]?.provider ?? 'github'
  const desc = describeTracker(trackerKind)
  const trackerName = tracker?.name ?? desc.name
  const itemNoun = tracker?.itemNoun ?? desc.itemNoun
  const itemWord = capFirst(itemNoun)
  const pendingCount = (t.view?.pending.length ?? 0) + (t.view?.pendingComments ?? 0)

  if (data === null) {
    return (
      <section aria-labelledby="tgh-panel-h" data-testid="tgh-panel" className="gg-card">
        <Alert color="orange" role="status" data-testid="tgh-panel-error">
          GameGrid could not load this task’s {trackerName} link.{' '}
          <Button type="button" size="compact-sm" variant="default" onClick={() => void t.reload()}>
            Try again
          </Button>
        </Alert>
      </section>
    )
  }

  const link = data.link
  const item = data.item
  const syncView = t.sync
  const sendState = t.view ? sendButtonState(t.view) : null

  const refresh = async () => {
    if (!link) return
    setRefreshing(true)
    await apiSend(`/runtime/task-connections/${link.connection}/sync`, 'POST', undefined, `Could not read ${trackerName} now.`)
    setRefreshing(false)
    await t.reload()
    router.refresh()
  }

  if (link) {
    const isMissing = Boolean(item?.missing || link.syncState === 'remote-missing')
    const hasConflict = (syncView?.conflicts.length ?? 0) > 0 || (t.view?.commentConflicts ?? 0) > 0
    const hasPending = (syncView?.pending.length ?? 0) > 0 || (t.view?.pendingComments ?? 0) > 0
    const badgeState: TaskSyncBadgeState = isMissing
      ? 'remote-missing'
      : hasConflict
        ? 'conflict'
        : hasPending
          ? 'unsent'
          : 'in-step'
    const rowSync: TaskRowSync | null =
      item || syncView?.tracker
        ? {
            kind: trackerKind,
            ref: item ? `#${item.number}` : syncView?.tracker?.label ?? '',
            state: badgeState,
            url: item?.url || syncView?.tracker?.url || '',
            ...(badgeState === 'unsent' && syncView?.queuedResend ? { queuedResend: true } : {}),
          }
        : null
    const rawState = syncStateText(link, item ?? null)
    const stateText = trackerKind === 'github' ? rawState.text : rawState.text.replaceAll('GitHub', trackerName)
    const waitingUntil = data.waitingUntil ?? syncView?.waitingUntil ?? data.pulls.find((p) => p.waitingUntil)?.waitingUntil
    const showPulls = tracker?.capabilities ? tracker.capabilities.pullRequests : desc.capabilities.pullRequests

    // The card is a summary only: SendDock (#gg-send) is the one place to send, review a conflict or retry.
    // When the dock has something to do, the card points to it instead of repeating its controls.
    const goToSend = sendState && !sendState.inactive
    const goToSendText =
      sendState?.kind === 'conflict' || (sendState?.kind === 'ready' && hasConflict)
        ? 'Go to Send to review the conflict'
        : sendState?.kind === 'failed'
          ? 'Go to Send to try again'
          : pendingCount > 0
            ? `Go to Send (${pendingCount} ${pendingCount === 1 ? 'change' : 'changes'})`
            : 'Go to Send'

    return (
      <section aria-labelledby="tgh-panel-h" data-testid="tgh-panel" data-tracker-card="true" className="gg-card">
        <h2 id="tgh-panel-h" className="gg-sr">
          {trackerName} status
        </h2>
        <Stack gap="xs">
          <Group justify="space-between" gap="xs" wrap="wrap">
            <Group gap="xs" wrap="wrap" align="center" data-testid="task-sync-line">
              {rowSync ? <SyncBadge sync={rowSync} showLocal={false} /> : null}
              {item ? (
                <>
                  <Badge variant="light" color={item.missing ? 'gray' : item.state === 'closed' ? 'grape' : 'green'} data-testid="tgh-issue-state">
                    {item.kind === 'pull' ? 'Pull request' : itemWord} {item.missing ? 'missing' : item.state === 'closed' ? 'closed' : 'open'}
                  </Badge>
                  <Outside href={item.url} testId="tgh-issue-link">
                    {issueRef(item.repo, item.number)}
                  </Outside>
                  <Text size="sm" span fw={500} style={{ overflowWrap: 'anywhere' }} data-testid="tgh-issue-title">
                    {item.title}
                  </Text>
                </>
              ) : null}
            </Group>
            <Button type="button" size="compact-sm" variant="subtle" loading={refreshing} data-testid="tracker-refresh" onClick={() => void refresh()}>
              Refresh
            </Button>
          </Group>
          <Group gap="xs" align="center" wrap="wrap">
            <Text size="sm" c={rawState.attention ? undefined : 'dimmed'} span role="status" data-testid="tgh-link-state">
              {tracker?.unavailable ? `${trackerName} is not available right now. ` : ''}
              {t.view && !t.view.online ? 'Offline. ' : ''}
              {stateText}
            </Text>
            {goToSend ? (
              <a
                className="gg-link"
                href="#gg-send"
                data-testid="skip-to-send"
                onClick={(e) => {
                  const dock = document.getElementById('gg-send')
                  if (!dock) return
                  e.preventDefault()
                  dock.scrollIntoView({ block: 'nearest' })
                  dock.focus()
                }}
              >
                {goToSendText}
              </a>
            ) : null}
          </Group>
          {waitingUntil ? (
            <Text size="xs" c="dimmed" role="status" data-testid="tracker-waiting-until">
              Waiting for {trackerName} until {formatWaitingTime(waitingUntil)}
            </Text>
          ) : null}
          <LinkedDetails data={data} taskId={taskId} trackerName={trackerName} showPulls={showPulls} onChanged={changed} />
        </Stack>
      </section>
    )
  }

  return (
    <section aria-labelledby="tgh-panel-h" data-testid="tgh-panel" data-tracker-card="true" className="gg-card">
      <h2 id="tgh-panel-h" className="gg-sr">
        {trackerName}
      </h2>
      <Stack gap="sm">
        <Group align="flex-start" gap="md" wrap="wrap">
          <div style={{ flex: '1 1 220px' }} data-testid="tracker-create-panel">
            <Text size="sm" fw={600} mb={6}>
              Create on {trackerName}
            </Text>
            {t.createPending?.queued ? (
              <Group gap="xs" align="center" wrap="wrap">
                <SyncBadge sync={{ kind: trackerKind, ref: '', state: 'pending-create', url: '' }} />
                <Button type="button" size="compact-sm" variant="default" loading={t.waiting} data-testid="tracker-card-create" onClick={() => void t.send(false)}>
                  Retry now
                </Button>
              </Group>
            ) : t.createPending && t.createPending.repo === t.repo && !t.waiting ? (
              t.createPending.number !== undefined && t.createPending.issueUrl ? (
                <CreatedNotLinked number={t.createPending.number} issueUrl={t.createPending.issueUrl} waiting={t.waiting} onLink={() => void t.send(false)} />
              ) : (
                <MayExist issuesUrl={t.createPending.issuesUrl} at={t.createPending.at} waiting={t.waiting} onCreateAnyway={() => void t.send(true)} />
              )
            ) : (
              <Group gap="xs" align="flex-end" wrap="wrap">
                {t.repos.length > 1 ? (
                  <NativeSelect size="xs" label={capFirst(desc.containerNoun)} data-testid="tracker-card-repo" value={t.repo} disabled={t.waiting} onChange={(e) => t.setRepo(e.currentTarget.value)} data={t.repos} />
                ) : null}
                <Button type="button" size="compact-md" loading={t.waiting} disabled={Boolean(sendState && sendState.inactive)} data-testid="tracker-card-create" onClick={() => void t.send(false)}>
                  Create on {trackerName}
                </Button>
                {t.view?.blocked ? (
                  <Text size="xs" c="dimmed">
                    {t.view.blocked}
                  </Text>
                ) : null}
              </Group>
            )}
          </div>
          <div style={{ flex: '1 1 280px' }}>
            <Text size="sm" fw={600} mb={6}>
              Link existing {itemNoun}
            </Text>
            <LinkForm taskId={taskId} trackerName={trackerName} itemNoun={itemNoun} connections={connections} profiles={profiles} onChanged={changed} />
          </div>
        </Group>
        <Hint>
          Connections are in{' '}
          <Link prefetch={false} className="gg-link" href="/settings#h-gh">
            Settings, Connections, GitHub
          </Link>
          .
        </Hint>
      </Stack>
    </section>
  )
}
