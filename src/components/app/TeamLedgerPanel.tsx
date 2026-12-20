'use client'

import { Alert, Badge, Button, Group, NativeSelect, SegmentedControl, Stack, Text, Title } from '@mantine/core'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import type { LedgerApplySummary, LedgerDiffSummary, LedgerStatusResponse } from '@/model/ledgerTypes'

/**
 * Git-Native Team Production Ledger panel mounted in Settings -> Connections (`h-ledger`).
 * Writes commits solely to `refs/heads/gamegrid-state` inside `.git` without touching
 * HEAD or working tree files, and supports deterministic JSON export/import with conflict resolution.
 */
export function TeamLedgerPanel({ project }: { project: { id: number; name: string } | null }) {
  const [status, setStatus] = useState<LedgerStatusResponse | null>(null)
  const [selectedSourceId, setSelectedSourceId] = useState<string>('')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [strategy, setStrategy] = useState<'keep-local' | 'prefer-incoming'>('keep-local')
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [pendingPreview, setPendingPreview] = useState<{
    source: 'git' | 'json'
    sourceId?: string
    ledgerJson?: unknown
    diff: LedgerDiffSummary
  } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const loadStatus = useCallback(async () => {
    if (!project) return
    try {
      const res = await fetch(`/runtime/ledger?projectId=${project.id}`, { cache: 'no-store' })
      if (!res.ok) {
        setLoadError('Could not load team ledger status.')
        return
      }
      const data = (await res.json()) as LedgerStatusResponse
      setStatus(data)
      setLoadError(null)
    } catch {
      setLoadError('Could not load team ledger status.')
    }
  }, [project])

  useEffect(() => {
    if (!project) return
    let active = true
    fetch(`/runtime/ledger?projectId=${project.id}`, { cache: 'no-store' })
      .then((res) => (res.ok ? (res.json() as Promise<LedgerStatusResponse>) : null))
      .then((data) => {
        if (!active) return
        if (data) {
          setStatus(data)
          setLoadError(null)
        } else {
          setLoadError('Could not load team ledger status.')
        }
      })
      .catch(() => {
        if (active) setLoadError('Could not load team ledger status.')
      })
    return () => {
      active = false
    }
  }, [project])

  const commitToGit = async (sourceId?: string) => {
    if (!project) return
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/runtime/ledger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'commit-git', projectId: project.id, sourceId }),
      })
      const data = (await res.json().catch(() => null)) as { ok?: boolean; oid?: string; changed?: boolean; error?: string } | null
      if (!res.ok || !data?.ok) {
        setMsg({ text: data?.error || 'Could not commit ledger to gamegrid-state.', bad: true })
        return
      }
      setMsg({
        text: data.changed
          ? `Committed production ledger to refs/heads/gamegrid-state (${data.oid?.slice(0, 7)}).`
          : `refs/heads/gamegrid-state is already up to date (${data.oid?.slice(0, 7)}).`,
        bad: false,
      })
      await loadStatus()
    } finally {
      setBusy(false)
    }
  }

  const previewPullGit = async (sourceId?: string) => {
    if (!project) return
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/runtime/ledger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pull-git-preview', projectId: project.id, sourceId }),
      })
      const data = (await res.json().catch(() => null)) as { ok?: boolean; diff?: LedgerDiffSummary; error?: string } | null
      if (!res.ok || !data?.ok || !data.diff) {
        setMsg({ text: data?.error || 'Could not read refs/heads/gamegrid-state.', bad: true })
        return
      }
      setPendingPreview({ source: 'git', sourceId, diff: data.diff })
    } finally {
      setBusy(false)
    }
  }

  const handleJsonPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0]
    e.currentTarget.value = ''
    if (!file || !project) return
    setBusy(true)
    setMsg(null)
    try {
      const ledger = JSON.parse(await file.text()) as unknown
      const res = await fetch('/runtime/ledger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'preview-json', projectId: project.id, ledger }),
      })
      const data = (await res.json().catch(() => null)) as { ok?: boolean; diff?: LedgerDiffSummary; error?: string } | null
      if (!res.ok || !data?.ok || !data.diff) {
        setMsg({ text: data?.error || 'Invalid ledger JSON file.', bad: true })
        return
      }
      setPendingPreview({ source: 'json', ledgerJson: ledger, diff: data.diff })
    } catch {
      setMsg({ text: 'Selected file is not valid ledger JSON.', bad: true })
    } finally {
      setBusy(false)
    }
  }

  const applyPending = async () => {
    if (!project || !pendingPreview) return
    setBusy(true)
    setMsg(null)
    try {
      const action = pendingPreview.source === 'git' ? 'pull-git-apply' : 'apply-json'
      const res = await fetch('/runtime/ledger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          projectId: project.id,
          sourceId: pendingPreview.sourceId,
          strategy,
          ...(pendingPreview.source === 'json' ? { ledger: pendingPreview.ledgerJson } : {}),
        }),
      })
      const data = (await res.json().catch(() => null)) as { ok?: boolean; applied?: LedgerApplySummary; error?: string } | null
      if (!res.ok || !data?.ok || !data.applied) {
        setMsg({ text: data?.error || 'Could not apply ledger changes.', bad: true })
        return
      }
      const a = data.applied
      setPendingPreview(null)
      setMsg({
        text: `Applied ledger: +${a.createdAssets} assets, +${a.createdVersions} versions, ${a.updatedReviews} review updates, +${a.createdNotes} notes, +${a.createdWaivers} waivers.`,
        bad: false,
      })
      await loadStatus()
    } finally {
      setBusy(false)
    }
  }

  const downloadLedgerJson = async () => {
    if (!project) return
    setBusy(true)
    try {
      const res = await fetch(`/runtime/ledger?projectId=${project.id}&download=1`)
      if (!res.ok) {
        setMsg({ text: 'Could not export ledger JSON.', bad: true })
        return
      }
      const text = await res.text()
      const slug = project.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'project'
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }))
      const a = document.createElement('a')
      a.href = url
      a.download = `gamegrid-ledger-${slug}.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } finally {
      setBusy(false)
    }
  }

  const repos = status?.repos ?? []
  const primaryRepo = repos.find((r) => r.sourceId === selectedSourceId) ?? repos[0] ?? null

  return (
    <section aria-labelledby="h-ledger" data-testid="settings-team-ledger">
      <Title order={3} size="h4" id="h-ledger" mb="xs">
        Team ledger
      </Title>
      <Text size="sm" c="dimmed" mb="xs" maw={600}>
        Sync assets, versions, review history, notes, waivers, and tag overrides on an isolated{' '}
        <code>refs/heads/gamegrid-state</code> branch inside Git — without modifying your active branch or working files.
      </Text>

      {!project ? (
        <Text size="sm" c="dimmed" data-testid="ledger-no-project">
          Open a project to sync or export its team ledger.
        </Text>
      ) : (
        <Stack gap="sm" maw={600}>
          {loadError ? (
            <Group gap="xs" align="center" data-testid="ledger-load-error">
              <Text size="sm" c="red" role="alert">
                {loadError}
              </Text>
              <Button size="compact-xs" variant="default" onClick={() => void loadStatus()}>
                Try again
              </Button>
            </Group>
          ) : null}
          {status ? (
            <Group gap="xs" wrap="wrap">
              <Badge variant="outline" color="gray" size="sm">
                Assets: {status.localCounts.assets}
              </Badge>
              <Badge variant="outline" color="gray" size="sm">
                Versions: {status.localCounts.versions}
              </Badge>
              <Badge variant="outline" color="gray" size="sm">
                Notes: {status.localCounts.notes}
              </Badge>
              <Badge variant="outline" color="gray" size="sm">
                Waivers: {status.localCounts.waivers}
              </Badge>
            </Group>
          ) : null}

          {primaryRepo ? (
            <Stack gap="xs">
              {repos.length > 1 ? (
                <NativeSelect
                  size="xs"
                  label="Git repository"
                  data-testid="ledger-repo-select"
                  value={primaryRepo.sourceId}
                  onChange={(e) => setSelectedSourceId(e.currentTarget.value)}
                  data={repos.map((r) => ({ value: r.sourceId, label: `${r.sourceName} (${r.repoPath})` }))}
                  maw={360}
                />
              ) : null}
              <Text size="sm">
                Git repository: <strong>{primaryRepo.sourceName}</strong> ({primaryRepo.repoPath}) —{' '}
                {primaryRepo.hasLedgerBranch ? `gamegrid-state at ${primaryRepo.oid?.slice(0, 7)}` : 'gamegrid-state not initialized yet'}
              </Text>
              <Group gap="xs" wrap="wrap">
                <Button size="xs" variant="default" loading={busy} onClick={() => commitToGit(primaryRepo.sourceId)} data-testid="ledger-commit-git">
                  Commit to gamegrid-state
                </Button>
                <Button
                  size="xs"
                  variant="default"
                  disabled={!primaryRepo.hasLedgerBranch}
                  loading={busy}
                  onClick={() => previewPullGit(primaryRepo.sourceId)}
                  data-testid="ledger-pull-git"
                >
                  Pull & preview from gamegrid-state
                </Button>
              </Group>
            </Stack>
          ) : (
            <Text size="xs" c="dimmed">
              No Git repository detected in this project&apos;s attached folders. You can still export and import deterministic ledger JSON files below.
            </Text>
          )}

          <Group gap="xs" wrap="wrap">
            <Button size="xs" variant="default" loading={busy} onClick={downloadLedgerJson} data-testid="ledger-export-json">
              Export ledger JSON
            </Button>
            <Button size="xs" variant="default" loading={busy} onClick={() => fileInputRef.current?.click()} data-testid="ledger-import-json">
              Import ledger JSON
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleJsonPick}
              style={{ display: 'none' }}
              aria-label="Import team ledger JSON"
            />
          </Group>

          {pendingPreview ? (
            <Alert color="blue" title="Ledger diff preview" data-testid="ledger-diff-preview">
              <Stack gap="xs">
                <Text size="sm">
                  New: {pendingPreview.diff.additions.assets} assets, {pendingPreview.diff.additions.versions} versions,{' '}
                  {pendingPreview.diff.additions.notes} notes, {pendingPreview.diff.additions.waivers} waivers.{' '}
                  Conflicts: {pendingPreview.diff.conflicts.length}.
                </Text>
                <Group gap="xs" align="center" wrap="wrap">
                  <Text size="xs">When status differs:</Text>
                  <SegmentedControl
                    size="xs"
                    value={strategy}
                    onChange={(v) => setStrategy(v as 'keep-local' | 'prefer-incoming')}
                    data={[
                      { value: 'keep-local', label: 'Keep local' },
                      { value: 'prefer-incoming', label: 'Prefer incoming' },
                    ]}
                  />
                </Group>
                <Group gap="xs">
                  <Button size="compact-sm" color="blue" loading={busy} onClick={applyPending} data-testid="ledger-apply-btn">
                    Apply ledger changes
                  </Button>
                  <Button size="compact-sm" variant="default" disabled={busy} onClick={() => setPendingPreview(null)}>
                    Cancel
                  </Button>
                </Group>
              </Stack>
            </Alert>
          ) : null}

          {msg ? (
            <Alert color={msg.bad ? 'red' : 'green'} role={msg.bad ? 'alert' : 'status'} data-testid="ledger-status-msg">
              {msg.text}
            </Alert>
          ) : null}
        </Stack>
      )}
    </section>
  )
}
