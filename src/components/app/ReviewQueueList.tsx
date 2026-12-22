'use client'

import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  NativeSelect,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
} from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useState, useTransition } from 'react'

import { ASSET_TYPES } from '@/model/assetConstants'
import { VERSION_REVIEW_VALUES } from '@/model/filterSchema'
import type { PlaylistView } from '@/model/playlists'

import { ConfirmAction } from './ConfirmAction'
import { EmptyState } from './EmptyState'
import { createReviewPlaylistAction, deleteReviewPlaylistAction } from './reviewQueueActions'

export interface PlaylistSummaryRow {
  playlist: PlaylistView
  resolvedCount: number
}

export interface VersionPickOption {
  id: number
  label: string
  reviewStatus: string
}

export function ReviewQueueList({
  queues,
  recentVersions,
}: {
  queues: PlaylistSummaryRow[]
  recentVersions: VersionPickOption[]
}) {
  const router = useRouter()
  const [createOpen, setCreateOpen] = useState(false)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'dynamic' | 'manual'>('dynamic')
  const [review, setReview] = useState('pending')
  const [assetType, setAssetType] = useState('')
  const [q, setQ] = useState('')
  const [selectedIds, setSelectedIds] = useState<number[]>([])
  const [msg, setMsg] = useState<string | null>(null)
  const [pending, start] = useTransition()

  const toggleVersion = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const createQueue = (e: React.FormEvent) => {
    e.preventDefault()
    setMsg(null)
    start(async () => {
      const res = await createReviewPlaylistAction({
        name,
        kind,
        ...(kind === 'dynamic'
          ? {
              filter: {
                ...(review ? { review } : {}),
                ...(assetType ? { assetType } : {}),
                ...(q.trim() ? { q: q.trim() } : {}),
              },
            }
          : { versionIds: selectedIds }),
      })
      if (!res.ok) {
        setMsg(res.error)
        return
      }
      setName('')
      setSelectedIds([])
      router.push(`/review/${res.id}`)
    })
  }

  const quickCreate = (presetName: string, presetReview: string) => {
    setMsg(null)
    start(async () => {
      const res = await createReviewPlaylistAction({
        name: presetName,
        kind: 'dynamic',
        filter: { review: presetReview },
      })
      if (!res.ok) {
        setMsg(res.error)
        return
      }
      router.push(`/review/${res.id}`)
    })
  }

  const removeQueue = async (id: number): Promise<boolean> => {
    setMsg(null)
    const res = await deleteReviewPlaylistAction(id)
    if (!res.ok) {
      setMsg(res.error)
      return false
    }
    router.refresh()
    return true
  }

  return (
    <Stack gap="lg">
      <Group gap="xs" wrap="wrap">
        <Button
          variant="light"
          size="sm"
          disabled={pending}
          data-testid="review-quick-pending"
          onClick={() => quickCreate('Pending Review', 'pending')}
        >
          Start pending queue
        </Button>
        <Button
          variant="default"
          size="sm"
          disabled={pending}
          data-testid="review-quick-changes"
          onClick={() => quickCreate('Needs Changes Follow-up', 'needs-changes')}
        >
          Start needs-changes queue
        </Button>
        <Button
          variant={createOpen ? 'filled' : 'default'}
          size="sm"
          aria-expanded={createOpen}
          data-testid="review-queue-new-toggle"
          onClick={() => setCreateOpen((o) => !o)}
        >
          {createOpen ? 'Close form' : 'New queue'}
        </Button>
      </Group>

      {msg && !createOpen ? (
        <Alert color="red" role="alert">
          {msg}
        </Alert>
      ) : null}

      {createOpen ? (
      <Card withBorder radius="md" p="md">
        <form onSubmit={createQueue} aria-label="Create review queue" data-testid="review-queue-create-form">
          <Stack gap="sm">
            <Group justify="space-between" align="center" wrap="wrap">
              <Text fw={600} size="sm">
                New queue
              </Text>
              <SegmentedControl
                size="xs"
                value={kind}
                onChange={(v) => setKind(v === 'manual' ? 'manual' : 'dynamic')}
                data={[
                  { value: 'dynamic', label: 'Dynamic filter' },
                  { value: 'manual', label: 'Manual pick' },
                ]}
                data-testid="review-queue-kind"
              />
            </Group>

            <TextInput
              label="Queue name"
              placeholder="e.g. Character Blockout Dailies"
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
              maxLength={120}
              required
              data-testid="review-queue-name"
            />

            {kind === 'dynamic' ? (
              <Group gap="sm" align="flex-end" wrap="wrap">
                <NativeSelect
                  label="Review status"
                  value={review}
                  onChange={(e) => setReview(e.currentTarget.value)}
                  data={[
                    { value: '', label: 'Any review status' },
                    ...VERSION_REVIEW_VALUES.map((r) => ({ value: r, label: r.replace('-', ' ') })),
                  ]}
                  data-testid="review-queue-filter-review"
                />
                <NativeSelect
                  label="Asset type"
                  value={assetType}
                  onChange={(e) => setAssetType(e.currentTarget.value)}
                  data={[
                    { value: '', label: 'All asset types' },
                    ...ASSET_TYPES.map((t) => ({ value: t, label: t })),
                  ]}
                  data-testid="review-queue-filter-type"
                />
                <TextInput
                  label="Asset name contains"
                  value={q}
                  onChange={(e) => setQ(e.currentTarget.value)}
                  maxLength={100}
                  data-testid="review-queue-filter-q"
                />
              </Group>
            ) : (
              <Stack gap={4} mah={200} style={{ overflowY: 'auto' }}>
                <Text size="xs" c="dimmed">
                  Pick versions ({selectedIds.length} selected):
                </Text>
                {recentVersions.length === 0 ? (
                  <Text size="xs" c="dimmed">
                    No versions in this project yet.
                  </Text>
                ) : (
                  recentVersions.map((v) => (
                    <Checkbox
                      key={v.id}
                      size="xs"
                      checked={selectedIds.includes(v.id)}
                      onChange={() => toggleVersion(v.id)}
                      label={`${v.label} (${v.reviewStatus.replace('-', ' ')})`}
                    />
                  ))
                )}
              </Stack>
            )}

            {msg ? (
              <Alert color="red" role="alert">
                {msg}
              </Alert>
            ) : null}

            <Group gap="xs">
              <Button
                type="submit"
                loading={pending}
                disabled={!name.trim() || (kind === 'manual' && selectedIds.length === 0)}
                data-testid="review-queue-create-submit"
              >
                Create &amp; Open Queue
              </Button>
              <Button
                type="button"
                variant="subtle"
                disabled={pending}
                onClick={() => {
                  setCreateOpen(false)
                  setMsg(null)
                }}
              >
                Cancel
              </Button>
            </Group>
          </Stack>
        </form>
      </Card>
      ) : null}

      {queues.length === 0 ? (
        <EmptyState
          icon="version"
          testId="review-queues-empty"
          action={
            !createOpen ? (
              <Button size="xs" variant="light" onClick={() => setCreateOpen(true)}>
                New queue
              </Button>
            ) : undefined
          }
        >
          No review queues yet.
        </EmptyState>
      ) : (
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="md" data-testid="review-queues-list">
          {queues.map(({ playlist, resolvedCount }) => (
            <Card key={playlist.id} withBorder radius="md" p="md" data-testid={`review-queue-card-${playlist.id}`}>
              <Stack gap="xs" justify="space-between" h="100%">
                <Stack gap={4}>
                  <Group justify="space-between" align="flex-start" gap="xs">
                    <Link prefetch={false} className="gg-link" href={`/review/${playlist.id}`} style={{ fontWeight: 600 }}>
                      {playlist.name}
                    </Link>
                    <Badge variant="light" color={playlist.kind === 'dynamic' ? 'blue' : 'gray'} size="xs">
                      {playlist.kind}
                    </Badge>
                  </Group>
                  <Text size="xs" c="dimmed" className="gg-num">
                    {resolvedCount} version{resolvedCount === 1 ? '' : 's'}
                  </Text>
                </Stack>
                <Group gap="xs" justify="space-between" wrap="wrap">
                  <Button
                    component={Link} prefetch={false}
                    href={`/review/${playlist.id}`}
                    size="xs"
                    variant="light"
                    data-testid={`review-queue-open-${playlist.id}`}
                  >
                    Open
                  </Button>
                  <ConfirmAction
                    label="Delete"
                    ariaLabel={`Delete queue ${playlist.name}`}
                    prompt={`Delete "${playlist.name}"?`}
                    confirmLabel="Yes, delete"
                    cancelLabel="Keep"
                    size="xs"
                    disabled={pending}
                    groupLabel={`Delete queue ${playlist.name}`}
                    triggerTestId={`review-queue-delete-${playlist.id}`}
                    confirmTestId={`review-queue-delete-confirm-${playlist.id}`}
                    cancelTestId={`review-queue-delete-keep-${playlist.id}`}
                    onConfirm={() => removeQueue(playlist.id)}
                  />
                </Group>
              </Stack>
            </Card>
          ))}
        </SimpleGrid>
      )}
    </Stack>
  )
}
