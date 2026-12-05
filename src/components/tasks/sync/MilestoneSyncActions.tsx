'use client'

import { Button, Checkbox, Group, NativeSelect, Stack, Text } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useEffect, useRef, useState } from 'react'

import { FIELD_WORD } from '@/components/app/milestoneView'
import { apiSend } from '@/components/app/taskApi'
import { TrackerMark } from '@/components/app/TrackerMark'
import { sendFailText } from '@/components/tasks/github/writeText'
import type { MilestoneDeleteAnswer, MilestoneResolveUnsureAnswer, MilestoneSendAnswer } from '@/tasks/sync/screenTypes'

import {
  armTrackerWrite,
  milestoneDeleteResultText,
  milestoneSendResultText,
  planMilestoneSendView,
  type MilestoneViewWithUnsure,
} from './milestoneWriteView'

/**
 * Explicit milestone Send (create / multi-repo update) and uncertain-create recovery controls
 * on `/milestones/[id]` (and compact quick-send on `/milestones`).
 */
export function MilestoneSyncControl({
  milestoneId,
  trackerName = 'GitHub',
  view,
  canWrite,
  grantedRepos,
  compact = false,
}: {
  milestoneId: number
  trackerName?: string
  view?: MilestoneViewWithUnsure
  canWrite: boolean
  grantedRepos: readonly string[]
  compact?: boolean
}) {
  const router = useRouter()
  const plan = planMilestoneSendView(view, grantedRepos)
  const [selectedRepo, setSelectedRepo] = useState(() => plan.createRepos[0] ?? '')
  const [extraPicked, setExtraPicked] = useState<string[]>([])
  const [sending, setSending] = useState(false)
  const [resolvingRepo, setResolvingRepo] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)

  const targetCreateRepo =
    selectedRepo && plan.createRepos.includes(selectedRepo) ? selectedRepo : (plan.createRepos[0] ?? '')
  const activeExtras = extraPicked.filter((r) => plan.extraRepos.some((e) => e.repo === r))

  const toggleExtra = (repo: string, checked: boolean) => {
    setExtraPicked((prev) => (checked ? (prev.includes(repo) ? prev : [...prev, repo]) : prev.filter((r) => r !== repo)))
  }

  const runSend = async () => {
    const armed = armTrackerWrite()
    setSending(true)
    setMsg(null)
    const permit = armed ? await armed : null
    if (permit && !permit.ok) {
      setSending(false)
      setMsg({ text: sendFailText(permit.reason ?? 'no-input', permit.retryAt) ?? 'Could not open confirmation.', bad: true })
      return
    }

    let body: { repo?: string; repos?: string[] } = {}
    if (plan.mode === 'create') {
      if (!targetCreateRepo) {
        setSending(false)
        return
      }
      body = { repo: targetCreateRepo }
    } else {
      const repos: string[] = []
      if (plan.sourceRepo && plan.sourceGranted && plan.changedFields.length > 0 && plan.conflictFields.length === 0) {
        repos.push(plan.sourceRepo)
      }
      for (const r of activeExtras) {
        if (!repos.includes(r)) repos.push(r)
      }
      if (!repos.length) {
        setSending(false)
        return
      }
      body = repos.length === 1 ? { repo: repos[0] } : { repos }
    }

    const res = await apiSend<MilestoneSendAnswer>(
      `/runtime/milestones/${milestoneId}/send`,
      'POST',
      body,
      `Could not send milestone to ${trackerName}.`,
    )
    setSending(false)
    if (!res.ok) {
      setMsg({ text: res.error, bad: true })
      return
    }
    setExtraPicked([])
    setMsg(milestoneSendResultText(res.doc, trackerName))
    router.refresh()
  }

  const resolveUnsure = async (repo: string, choice: 'retry' | 'already-sent') => {
    const armed = choice === 'retry' ? armTrackerWrite() : undefined
    setResolvingRepo(repo)
    setMsg(null)
    if (armed) {
      const permit = await armed
      if (!permit.ok) {
        setResolvingRepo(null)
        setMsg({ text: sendFailText(permit.reason ?? 'no-input', permit.retryAt) ?? 'Could not retry now.', bad: true })
        return
      }
    }
    const res = await apiSend<MilestoneResolveUnsureAnswer>(
      `/runtime/milestones/${milestoneId}/resolve-unsure`,
      'POST',
      { repo, choice },
      choice === 'already-sent'
        ? `Could not find a matching milestone on ${repo}.`
        : `Could not clear uncertain create for ${repo}.`,
    )
    setResolvingRepo(null)
    if (!res.ok) {
      setMsg({ text: res.error, bad: true })
      return
    }
    const matched = res.doc.ok ? res.doc.matchedNumber : undefined
    setMsg({
      text:
        choice === 'already-sent'
          ? `Matched existing milestone${matched ? ` #${matched}` : ''} on ${repo}.`
          : `Ready to retry sending to ${repo}.`,
      bad: false,
    })
    router.refresh()
  }

  if (compact) {
    if (!canWrite || plan.mode !== 'create' || plan.unsureCreates.length > 0 || plan.createRepos.length !== 1) {
      return null
    }
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 8 }}>
        <Button
          type="button"
          size="compact-xs"
          variant="default"
          loading={sending}
          data-testid="milestone-row-send"
          onClick={() => void runSend()}
        >
          Send to {trackerName}
        </Button>
        {msg ? (
          <Text span size="xs" role={msg.bad ? 'alert' : 'status'} style={msg.bad ? { color: 'var(--gg-bad)' } : undefined}>
            {msg.text}
          </Text>
        ) : null}
      </span>
    )
  }

  const hasUnsure = plan.unsureCreates.length > 0
  const canSendUpdate =
    plan.mode === 'update' &&
    plan.conflictFields.length === 0 &&
    ((plan.sourceGranted && plan.changedFields.length > 0) || activeExtras.length > 0)
  const canSendCreate = plan.mode === 'create' && Boolean(targetCreateRepo)

  if (!hasUnsure && !canWrite) return null

  return (
    <Stack gap="xs" mt="sm" maw={600} data-testid="milestone-sync-controls">
      {plan.unsureCreates.map((u) => (
        <Stack
          key={u.repo}
          gap={6}
          p={10}
          role="group"
          aria-label={`Uncertain milestone create on ${u.repo}`}
          data-testid="milestone-unsure-box"
          style={{
            border: '1px solid var(--gg-warn-bd)',
            background: 'var(--gg-warn-bg)',
            borderRadius: 6,
          }}
        >
          <Text size="xs" style={{ color: 'var(--gg-warn)' }} fw={600}>
            <span aria-hidden="true">▲ </span>
            May already exist on {u.repo}
          </Text>
          <Text size="xs">
            {trackerName} did not answer when creating this milestone in {u.repo}, so GameGrid will not create it twice
            automatically.
          </Text>
          <Group gap="xs">
            <Button
              type="button"
              size="compact-sm"
              variant="default"
              loading={resolvingRepo === u.repo}
              data-testid="milestone-unsure-already"
              onClick={() => void resolveUnsure(u.repo, 'already-sent')}
            >
              Already on {trackerName}
            </Button>
            <Button
              type="button"
              size="compact-sm"
              variant="default"
              loading={resolvingRepo === u.repo}
              data-testid="milestone-unsure-retry"
              onClick={() => void resolveUnsure(u.repo, 'retry')}
            >
              Retry
            </Button>
          </Group>
        </Stack>
      ))}

      {canWrite && plan.mode === 'create' && plan.createRepos.length > 0 ? (
        <Group gap="xs" align="flex-end" wrap="wrap" data-testid="milestone-create-bar">
          {plan.createRepos.length > 1 ? (
            <NativeSelect
              size="xs"
              label="Repository"
              aria-label={`Repository on ${trackerName}`}
              data-testid="milestone-send-repo"
              disabled={sending}
              value={targetCreateRepo}
              onChange={(e) => setSelectedRepo(e.currentTarget.value)}
              data={plan.createRepos}
            />
          ) : null}
          <Button
            type="button"
            size="compact-sm"
            variant="default"
            loading={sending}
            disabled={!canSendCreate}
            data-testid="milestone-send"
            onClick={() => void runSend()}
          >
            <TrackerMark size={14} />
            <span style={{ marginLeft: 6 }}>
              Send to {plan.createRepos.length === 1 ? plan.createRepos[0] : trackerName}
            </span>
          </Button>
        </Group>
      ) : null}

      {canWrite && plan.mode === 'update' ? (
        <Stack gap={6} data-testid="milestone-update-bar">
          {plan.changedFields.length > 0 ? (
            <Text size="xs" c="dimmed" data-testid="milestone-unsent-summary">
              Unsent local edits: {plan.changedFields.map((f) => FIELD_WORD[f]).join(', ')}.
            </Text>
          ) : null}
          {plan.extraRepos.length > 0 ? (
            <Group gap="sm" wrap="wrap" role="group" aria-label="Additional repositories">
              {plan.extraRepos.map((er) => (
                <Checkbox
                  key={er.repo}
                  size="xs"
                  label={er.existsThere ? `Also update in ${er.repo}` : `Also send to ${er.repo}`}
                  checked={activeExtras.includes(er.repo)}
                  disabled={sending}
                  data-testid="milestone-extra-repo"
                  data-repo={er.repo}
                  onChange={(e) => toggleExtra(er.repo, e.currentTarget.checked)}
                />
              ))}
            </Group>
          ) : null}
          {plan.changedFields.length > 0 || plan.extraRepos.length > 0 ? (
            <Group gap="xs" align="center" wrap="wrap">
              <Button
                type="button"
                size="compact-sm"
                variant="default"
                loading={sending}
                disabled={!canSendUpdate}
                data-testid="milestone-send"
                onClick={() => void runSend()}
              >
                <TrackerMark size={14} />
                <span style={{ marginLeft: 6 }}>
                  {plan.sourceGranted && plan.changedFields.length > 0
                    ? activeExtras.length > 0
                      ? `Send changes (${1 + activeExtras.length} repositories)`
                      : `Send changes to ${plan.sourceRepo}`
                    : activeExtras.length > 0
                      ? `Send to ${activeExtras.length === 1 ? activeExtras[0] : `${activeExtras.length} repositories`}`
                      : `Send changes to ${plan.sourceRepo ?? trackerName}`}
                </span>
              </Button>
              {plan.conflictFields.length > 0 ? (
                <Text span size="xs" style={{ color: 'var(--gg-warn)' }}>
                  Resolve the field conflict above before sending.
                </Text>
              ) : null}
            </Group>
          ) : null}
        </Stack>
      ) : null}

      {msg ? (
        <Text
          size="xs"
          role={msg.bad ? 'alert' : 'status'}
          style={msg.bad ? { color: 'var(--gg-bad)' } : undefined}
          data-testid="milestone-send-status"
        >
          {msg.text}
        </Text>
      ) : null}
    </Stack>
  )
}

/**
 * Explicit milestone delete control on `/milestones/[id]`.
 * When synced to any repository on the tracker, asks cleanly before deleting:
 *  - "Delete here only" (`local-only`)
 *  - "Remove from <tracker> (keep here)" (`remote-only`)
 *  - "Delete here and on <tracker>" (`also-remote`)
 */
export function MilestoneDeleteControl({
  milestoneId,
  title,
  trackerName = 'GitHub',
  syncedRepos,
  canWrite,
  grantedRepos,
}: {
  milestoneId: number
  title: string
  trackerName?: string
  syncedRepos: readonly string[]
  canWrite: boolean
  grantedRepos: readonly string[]
}) {
  const router = useRouter()
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const grantedSynced = syncedRepos.filter((r) => grantedRepos.some((g) => g.toLowerCase() === r.toLowerCase()))
  const [pickedRepos, setPickedRepos] = useState<string[]>(() => grantedSynced)
  const panelRef = useRef<HTMLDivElement>(null)
  const openerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (asking) panelRef.current?.focus()
  }, [asking])

  const close = () => {
    setAsking(false)
    setTimeout(() => openerRef.current?.focus(), 0)
  }

  const activePicked = pickedRepos.filter((r) => grantedSynced.includes(r))
  const effectiveRemoteRepos = syncedRepos.length > 1 ? activePicked : grantedSynced
  const canDeleteRemote = canWrite && effectiveRemoteRepos.length > 0

  const runDelete = async (choice: 'local-only' | 'remote-only' | 'also-remote') => {
    const needsRemote = choice !== 'local-only'
    const armed = needsRemote ? armTrackerWrite() : undefined
    setBusy(true)
    setMsg(null)
    if (armed) {
      const permit = await armed
      if (!permit.ok) {
        setBusy(false)
        setMsg({ text: sendFailText(permit.reason ?? 'no-input', permit.retryAt) ?? 'Could not open confirmation.', bad: true })
        return
      }
    }

    const res = await apiSend<MilestoneDeleteAnswer>(
      `/runtime/milestones/${milestoneId}/delete`,
      'POST',
      {
        choice,
        ...(needsRemote && effectiveRemoteRepos.length ? { repos: effectiveRemoteRepos } : {}),
      },
      'Could not delete this milestone.',
    )
    setBusy(false)
    if (!res.ok) {
      setMsg({ text: res.error, bad: true })
      return
    }
    if (res.doc.deletedLocal) {
      router.push('/milestones')
      router.refresh()
      return
    }
    setAsking(false)
    setMsg(milestoneDeleteResultText(res.doc, trackerName))
    router.refresh()
  }

  if (asking) {
    const hasRemote = syncedRepos.length > 0
    return (
      <Stack
        gap="xs"
        p={10}
        role="group"
        aria-label={`Delete milestone ${title}?`}
        tabIndex={-1}
        ref={panelRef}
        data-testid="milestone-delete-ask"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !busy) {
            e.preventDefault()
            e.stopPropagation()
            close()
          }
        }}
        style={{
          maxWidth: 600,
          border: '1px solid var(--gg-bad-bd)',
          background: 'var(--gg-bad-bg)',
          borderRadius: 6,
        }}
      >
        {hasRemote ? (
          <>
            <Text size="sm">
              Delete milestone &ldquo;{title}&rdquo;? Tasks keep all their other fields. It is never removed from{' '}
              {trackerName} unless you choose so below.
            </Text>
            {syncedRepos.length > 1 && grantedSynced.length > 0 ? (
              <Group gap="sm" wrap="wrap" role="group" aria-label={`Repositories on ${trackerName}`}>
                {grantedSynced.map((repo) => (
                  <Checkbox
                    key={repo}
                    size="xs"
                    label={repo}
                    checked={activePicked.includes(repo)}
                    disabled={busy}
                    data-testid="milestone-delete-repo"
                    data-repo={repo}
                    onChange={(e) => {
                      const on = e.currentTarget.checked
                      setPickedRepos((prev) => (on ? (prev.includes(repo) ? prev : [...prev, repo]) : prev.filter((x) => x !== repo)))
                    }}
                  />
                ))}
              </Group>
            ) : null}
            {!canWrite ? (
              <Text size="xs" c="dimmed" data-testid="milestone-delete-readonly-hint">
                Two-way edits are off for {trackerName}, so only local deletion is available right now.
              </Text>
            ) : null}
            <Group gap="xs" wrap="wrap">
              <Button
                type="button"
                variant="default"
                size="compact-sm"
                loading={busy}
                data-testid="milestone-delete-local"
                onClick={() => void runDelete('local-only')}
              >
                Delete here only
              </Button>
              <Button
                type="button"
                variant="default"
                size="compact-sm"
                loading={busy}
                disabled={!canDeleteRemote}
                data-testid="milestone-delete-remote"
                onClick={() => void runDelete('remote-only')}
              >
                Remove from {trackerName} (keep here)
              </Button>
              <Button
                type="button"
                color="red"
                size="compact-sm"
                loading={busy}
                disabled={!canDeleteRemote}
                data-testid="milestone-delete-both"
                onClick={() => void runDelete('also-remote')}
              >
                Delete here and on {trackerName}
              </Button>
              <Button
                type="button"
                variant="subtle"
                size="compact-sm"
                disabled={busy}
                data-testid="milestone-delete-keep"
                onClick={close}
              >
                Keep
              </Button>
            </Group>
          </>
        ) : (
          <>
            <Text size="sm">
              Delete milestone &ldquo;{title}&rdquo; from GameGrid? Tasks keep all their other fields.
            </Text>
            <Group gap="xs">
              <Button
                type="button"
                color="red"
                size="compact-sm"
                loading={busy}
                data-testid="milestone-delete-confirm"
                onClick={() => void runDelete('local-only')}
              >
                Yes, delete milestone
              </Button>
              <Button
                type="button"
                variant="default"
                size="compact-sm"
                disabled={busy}
                data-testid="milestone-delete-keep"
                onClick={close}
              >
                Keep
              </Button>
            </Group>
          </>
        )}
        {msg ? (
          <Text
            size="xs"
            role={msg.bad ? 'alert' : 'status'}
            style={msg.bad ? { color: 'var(--gg-bad)' } : undefined}
            data-testid="milestone-delete-status"
          >
            {msg.text}
          </Text>
        ) : null}
      </Stack>
    )
  }

  return (
    <Stack gap={4} align="flex-start">
      <Button
        ref={openerRef}
        type="button"
        variant="default"
        color="red"
        size="sm"
        data-testid="milestone-delete"
        aria-label={`Delete milestone ${title}`}
        onClick={() => {
          setPickedRepos(grantedSynced)
          setMsg(null)
          setAsking(true)
        }}
      >
        Delete milestone…
      </Button>
      {msg ? (
        <Text
          size="xs"
          role={msg.bad ? 'alert' : 'status'}
          style={msg.bad ? { color: 'var(--gg-bad)' } : undefined}
          data-testid="milestone-delete-status"
        >
          {msg.text}
        </Text>
      ) : null}
    </Stack>
  )
}
