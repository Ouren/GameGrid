'use client'

import { Badge, Button, Group, Paper, Text, Title } from '@mantine/core'
import Link from 'next/link'
import React, { useEffect, useState } from 'react'

import { VCS_PROVIDER_LABELS, type VcsLocksSnapshot } from '@/model/vcsLockTypes'

import { GameIcon } from './GameIcon'
import { VcsLockBadge } from './VcsLockBadge'

const MAX_SHOWN = 12

async function fetchLocks(projectId: number, refresh: boolean, signal?: AbortSignal): Promise<VcsLocksSnapshot | null> {
  const res = await fetch(
    `/runtime/vcs-locks?projectId=${encodeURIComponent(String(projectId))}${refresh ? '&refresh=1' : ''}`,
    { cache: 'no-store', signal },
  )
  if (!res.ok) return null
  return (await res.json()) as VcsLocksSnapshot
}

export function VcsLocksCard({ projectId }: { projectId: number }) {
  const [snapshot, setSnapshot] = useState<VcsLocksSnapshot | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void fetchLocks(projectId, false, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted && data) setSnapshot(data)
        })
        .catch(() => {
          // Silent: VCS locks are advisory and must never disrupt Overview.
        })
    }, 150)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [projectId])

  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      const data = await fetchLocks(projectId, true)
      if (data) setSnapshot(data)
    } catch {
      // Silent: keep previous snapshot on transient failure.
    } finally {
      setRefreshing(false)
    }
  }

  if (!snapshot || snapshot.locks.length === 0) return null

  const shown = snapshot.locks.slice(0, MAX_SHOWN)
  const extra = snapshot.locks.length - shown.length

  return (
    <Paper withBorder bg="var(--gg-card)" radius="md" p="sm" mt="md" data-testid="overview-vcs-locks">
      <Group justify="space-between" mb="xs" wrap="wrap">
        <Group gap="xs">
          <GameIcon name="source" size={20} />
          <Title order={2} size="h4">
            Binary locks
          </Title>
          <Badge size="xs" variant="default">
            {snapshot.locks.length}
          </Badge>
        </Group>
        <Button size="compact-xs" variant="default" loading={refreshing} onClick={() => void handleRefresh()}>
          Refresh
        </Button>
      </Group>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {shown.map((lock) => (
          <li
            key={`${lock.provider}:${lock.sourceId}:${lock.relPath}:${lock.owner}`}
            style={{ padding: '4px 0', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
          >
            {lock.fileId != null ? (
              <Link prefetch={false} className="gg-link" href={`/files/${lock.fileId}`} style={{ fontWeight: 500 }}>
                {lock.relPath}
              </Link>
            ) : (
              <Text span size="sm" style={{ fontWeight: 500 }}>
                {lock.relPath}
              </Text>
            )}
            <Badge size="xs" variant="default">
              {VCS_PROVIDER_LABELS[lock.provider] ?? lock.provider}
            </Badge>
            <VcsLockBadge lock={lock} />
          </li>
        ))}
      </ul>
      {extra > 0 ? (
        <Text size="xs" c="dimmed" mt={6}>
          And {extra} more locked file{extra === 1 ? '' : 's'}.
        </Text>
      ) : null}
    </Paper>
  )
}
