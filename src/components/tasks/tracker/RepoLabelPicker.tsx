'use client'

import { Button, Group, Text, TextInput } from '@mantine/core'
import React, { useEffect, useState } from 'react'

import { apiSend } from '@/components/app/taskApi'
import type { Named } from '@/components/app/taskDetailView'

export interface RepoLabelItem {
  name: string
  color: string
}

interface RepoLabelsResponse {
  labels: RepoLabelItem[]
  repo: string
  capabilities: { labels: 'none' | 'apply' | 'manage' }
}

export function normalizeRepoHex(raw: string | undefined): string {
  if (!raw) return '#868e96'
  const clean = raw.trim().replace(/^#/, '')
  return /^[0-9a-fA-F]{6}$/.test(clean) ? `#${clean.toLowerCase()}` : '#868e96'
}

async function fetchRepoLabels(url: string): Promise<RepoLabelsResponse | null> {
  try {
    const r = await fetch(url, { cache: 'no-store' })
    if (!r.ok) return null
    const body = (await r.json().catch(() => null)) as RepoLabelsResponse | null
    if (!body || !Array.isArray(body.labels)) return null
    return {
      labels: body.labels
        .filter((x): x is RepoLabelItem => Boolean(x && typeof x.name === 'string' && x.name.trim()))
        .map((x) => ({ name: x.name.trim().slice(0, 50), color: typeof x.color === 'string' ? x.color : '' })),
      repo: typeof body.repo === 'string' ? body.repo : '',
      capabilities: { labels: body.capabilities?.labels ?? 'apply' },
    }
  } catch {
    return null
  }
}

/**
 * Suggests labels from the connected repository (read-only apply capability; never creates labels on the tracker).
 * Renders untrusted label names strictly as plain text with a bordered swatch and glyph, and reloads on `label-gone`.
 */
export function RepoLabelPicker({
  projectId,
  taskId,
  connectionId,
  repo,
  refreshSeq = 0,
  labels,
  chosen,
  onToggle,
  onMade,
}: {
  projectId: number
  taskId?: number
  connectionId?: number
  repo?: string
  refreshSeq?: number
  labels: readonly (Named & { color?: string })[]
  chosen: readonly number[]
  onToggle: (id: number, checked: boolean) => void
  onMade: (label: { id: number; name: string; color: string }) => void
}) {
  const [loaded, setLoaded] = useState<RepoLabelsResponse | null>(null)
  const [manualRefresh, setManualRefresh] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const totalRefresh = refreshSeq + manualRefresh
  const basePath =
    taskId !== undefined
      ? `/runtime/tasks/${taskId}/tracker/labels`
      : connectionId !== undefined && repo
        ? `/runtime/task-connections/${connectionId}/labels`
        : null

  useEffect(() => {
    const onRefreshEvent = (e: Event) => {
      const detail = (e as CustomEvent<{ taskId?: number }>).detail
      if (detail?.taskId !== undefined && taskId !== undefined && detail.taskId !== taskId) return
      setManualRefresh((n) => n + 1)
    }
    window.addEventListener('gg:tracker-labels-refresh', onRefreshEvent)
    return () => window.removeEventListener('gg:tracker-labels-refresh', onRefreshEvent)
  }, [taskId])

  useEffect(() => {
    if (!basePath) return
    let stale = false
    const params = new URLSearchParams()
    if (repo) params.set('repo', repo)
    if (totalRefresh > 0) params.set('refresh', '1')
    const qs = params.toString()
    const url = qs ? `${basePath}?${qs}` : basePath
    void fetchRepoLabels(url).then((res) => {
      if (stale) return
      setRefreshing(false)
      if (res) setLoaded(res)
    })
    return () => {
      stale = true
    }
  }, [basePath, repo, totalRefresh])

  if (!basePath || !loaded || loaded.capabilities.labels === 'none' || loaded.labels.length === 0) return null

  const needle = query.trim().toLowerCase()
  const visible = needle ? loaded.labels.filter((l) => l.name.toLowerCase().includes(needle)) : loaded.labels

  const triggerRefresh = () => {
    setRefreshing(true)
    setManualRefresh((n) => n + 1)
  }

  const pick = async (item: RepoLabelItem) => {
    const key = item.name.trim().toLowerCase()
    const existing = labels.find((l) => l.name.trim().toLowerCase() === key)
    if (existing) {
      onToggle(existing.id, !chosen.includes(existing.id))
      return
    }
    if (creating) return
    setError(null)
    setCreating(key)
    const hex = normalizeRepoHex(item.color)
    const r = await apiSend<{ id: number; name: string; color?: string }>('/api/task-labels', 'POST', { project: projectId, name: item.name, color: hex }, 'Could not add the label.')
    setCreating(null)
    if (!r.ok) {
      setError(r.fieldErrors.name ?? r.error)
      return
    }
    onMade({ id: Number(r.doc.id), name: r.doc.name, color: r.doc.color ?? hex })
  }

  return (
    <div data-testid="repo-labels" style={{ marginTop: 8 }}>
      <Group justify="space-between" gap="xs" mb={4} wrap="wrap">
        <Text size="xs" c="dimmed" fw={500}>
          Repository labels{loaded.repo ? ` (${loaded.repo})` : ''}
        </Text>
        <Button type="button" size="compact-xs" variant="subtle" loading={refreshing} data-testid="repo-labels-refresh" onClick={triggerRefresh}>
          Refresh labels
        </Button>
      </Group>
      {loaded.labels.length > 8 ? (
        <TextInput
          size="xs"
          mb={6}
          aria-label="Filter repository labels"
          placeholder="Filter repository labels…"
          data-testid="repo-labels-filter"
          maxLength={50}
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
      ) : null}
      <Group gap={6} wrap="wrap" role="group" aria-label="Repository labels" style={{ maxHeight: 140, overflowY: 'auto' }}>
        {visible.map((rl) => {
          const key = rl.name.trim().toLowerCase()
          const existing = labels.find((l) => l.name.trim().toLowerCase() === key)
          const isChosen = Boolean(existing && chosen.includes(existing.id))
          const hex = normalizeRepoHex(rl.color)
          return (
            <button
              key={key}
              type="button"
              data-testid="repo-label"
              data-label-name={rl.name}
              aria-pressed={isChosen}
              disabled={creating === key}
              onClick={() => void pick(rl)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '2px 8px',
                borderRadius: 999,
                border: `1px solid ${isChosen ? 'var(--mantine-primary-color-filled)' : 'var(--mantine-color-default-border)'}`,
                background: isChosen ? 'var(--gg-tint)' : 'var(--gg-card)',
                color: 'var(--mantine-color-text)',
                fontFamily: 'inherit',
                fontSize: 12,
                fontWeight: isChosen ? 600 : 500,
                lineHeight: '18px',
                cursor: 'pointer',
              }}
            >
              <span
                aria-hidden="true"
                data-testid="repo-label-swatch"
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 2,
                  background: hex,
                  border: '1px solid var(--mantine-color-default-border)',
                  flex: 'none',
                }}
              />
              <span aria-hidden="true">{isChosen ? '✓' : '+'}</span>
              <span>{rl.name}</span>
            </button>
          )
        })}
      </Group>
      {error ? (
        <Text size="xs" c="red" mt={4} role="alert" data-testid="repo-labels-error">
          {error}
        </Text>
      ) : null}
    </div>
  )
}
