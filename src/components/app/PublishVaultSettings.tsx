'use client'

import { Alert, Button, Group, NativeSelect, Stack, Switch, Text, Title } from '@mantine/core'
import React, { useEffect, useState } from 'react'

import type { PublishVaultConfig, PublishVaultStats } from '@/model/publishVault'

const CAP_OPTIONS = [
  { value: String(128 * 1024 * 1024), label: '128 MiB' },
  { value: String(512 * 1024 * 1024), label: '512 MiB' },
  { value: String(1024 * 1024 * 1024), label: '1 GiB' },
  { value: String(2 * 1024 * 1024 * 1024), label: '2 GiB' },
  { value: String(4 * 1024 * 1024 * 1024), label: '4 GiB' },
]

function formatBytes(n: number): string {
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GiB`
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MiB`
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`
  return `${n} B`
}

export function PublishVaultSettings() {
  const [config, setConfig] = useState<PublishVaultConfig | null>(null)
  const [stats, setStats] = useState<PublishVaultStats | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void fetch('/runtime/publish-vault', { cache: 'no-store', signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return
        const data = (await res.json()) as { config: PublishVaultConfig; stats: PublishVaultStats }
        if (!controller.signal.aborted) {
          setConfig(data.config)
          setStats(data.stats)
        }
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [])

  const updateConfig = async (patch: { enabled?: boolean; maxBytes?: number }) => {
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch('/runtime/publish-vault', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'config', ...patch }),
      })
      if (res.ok) {
        const data = (await res.json()) as { config: PublishVaultConfig; stats: PublishVaultStats }
        setConfig(data.config)
        setStats(data.stats)
      }
    } finally {
      setBusy(false)
    }
  }

  const prune = async (clearAll: boolean) => {
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch('/runtime/publish-vault', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'prune', clearAll }),
      })
      if (res.ok) {
        const data = (await res.json()) as { removedEntries: number; removedBlobs: number; stats: PublishVaultStats }
        setStats(data.stats)
        setMessage(
          clearAll
            ? `Cleared ${data.removedEntries} snapshot${data.removedEntries === 1 ? '' : 's'} and ${data.removedBlobs} file blob${data.removedBlobs === 1 ? '' : 's'}.`
            : `Removed ${data.removedBlobs} unused file blob${data.removedBlobs === 1 ? '' : 's'}.`,
        )
      }
    } finally {
      setBusy(false)
    }
  }

  const capValue = config ? String(config.maxBytes) : CAP_OPTIONS[1]!.value
  const hasCustomCap = config && !CAP_OPTIONS.some((o) => o.value === String(config.maxBytes))
  const selectData = hasCustomCap
    ? [...CAP_OPTIONS, { value: String(config.maxBytes), label: formatBytes(config.maxBytes) }]
    : CAP_OPTIONS

  return (
    <section aria-labelledby="h-vault" data-testid="settings-publish-vault">
      <Title order={3} size="h4" id="h-vault" mb="xs">
        Publish Vault
      </Title>
      <Stack gap="sm" maw={560}>
        <Text size="sm" c="dimmed">
          Keep deduplicated local snapshots of published files inside GameGrid’s app data folder so you can download or copy-restore an older publish without touching active work. Off by default.
        </Text>
        <Switch
          label="Archive published files locally"
          description="Stores content-addressed copies up to the disk cap below. Code files are never archived."
          checked={config?.enabled ?? false}
          disabled={!config || busy}
          data-testid="publish-vault-toggle"
          onChange={(e) => void updateConfig({ enabled: e.currentTarget.checked })}
        />
        <NativeSelect
          label="Disk cap"
          data={selectData}
          value={capValue}
          disabled={!config || busy}
          onChange={(e) => void updateConfig({ maxBytes: Number(e.currentTarget.value) })}
        />
        {stats ? (
          <Text size="xs" c="dimmed" data-testid="publish-vault-stats">
            {stats.snapshotCount} snapshot{stats.snapshotCount === 1 ? '' : 's'} · {stats.uniqueBlobs} unique file
            {stats.uniqueBlobs === 1 ? '' : 's'} · {formatBytes(stats.usedBytes)} of {formatBytes(stats.maxBytes)} used
          </Text>
        ) : null}
        <Group gap="xs">
          <Button size="compact-sm" variant="default" disabled={busy || !stats} onClick={() => void prune(false)}>
            Prune unused blobs
          </Button>
          <Button
            size="compact-sm"
            variant="default"
            color="red"
            disabled={busy || !stats || (stats.snapshotCount === 0 && stats.usedBytes === 0)}
            onClick={() => void prune(true)}
          >
            Clear vault
          </Button>
        </Group>
        {message ? (
          <Alert color="blue" variant="light" role="status">
            {message}
          </Alert>
        ) : null}
      </Stack>
    </section>
  )
}
