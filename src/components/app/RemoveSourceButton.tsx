'use client'

import { Button, Group, Stack, Text } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useEffect, useId, useRef, useState } from 'react'

import { SOURCES_CHANGED } from './sourceLinks'

export interface SourceRemovePreview {
  sourceId: number
  name: string
  files: number
  gitRepos: number
  linkedAssets: number
  linkedVersions: number
  linkedTasks: number
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function joinList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  if (items.length === 2) return `${items[0]} and ${items[1]}`
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`
}

/** Builds the confirmation copy showing dry-run impact counts and disk safety reassurance. */
export function removeSourceSentence(sourceName: string, p: Omit<SourceRemovePreview, 'sourceId' | 'name'>): string {
  const lead = 'Stop watching and remove indexed entries from GameGrid? Nothing in your folder on disk is touched.'
  const removed = [plural(p.files, 'indexed file')]
  if (p.gitRepos > 0) removed.push(plural(p.gitRepos, 'Git repository', 'Git repositories'))
  const impact = `Removes ${joinList(removed)} for ${sourceName} from GameGrid.`

  const kept: string[] = []
  if (p.linkedAssets > 0) kept.push(plural(p.linkedAssets, 'asset'))
  if (p.linkedVersions > 0) kept.push(plural(p.linkedVersions, 'version'))
  if (p.linkedTasks > 0) kept.push(plural(p.linkedTasks, 'task'))
  if (kept.length === 0) return `${lead} ${impact}`

  const singleKept = kept.length === 1 && (p.linkedAssets + p.linkedVersions + p.linkedTasks === 1)
  return `${lead} ${impact} ${joinList(kept)} ${singleKept ? 'stays' : 'stay'} in GameGrid without links to these files.`
}

async function fetchPreview(sourceId: string): Promise<SourceRemovePreview | null> {
  try {
    const res = await fetch(`/runtime/folder-sources/${encodeURIComponent(sourceId)}`, { cache: 'no-store' })
    if (!res.ok) return null
    return (await res.json()) as SourceRemovePreview
  } catch {
    return null
  }
}

/** Inline-confirmed button on /sources that stops watching a folder and cleans up its indexed DB rows. */
export function RemoveSourceButton({ sourceId, sourceName }: { sourceId: string; sourceName: string }) {
  const router = useRouter()
  const descId = useId()
  const [preview, setPreview] = useState<SourceRemovePreview | null>(null)
  const [asking, setAsking] = useState(false)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (asking) panel.current?.focus()
  }, [asking])

  const keep = () => {
    setAsking(false)
    setError(null)
    setTimeout(() => opener.current?.focus(), 0)
  }

  const ask = async () => {
    setError(null)
    setLoadingPreview(true)
    const p = await fetchPreview(sourceId)
    setLoadingPreview(false)
    if (!p) {
      setError('Could not check what removing this folder affects.')
      return
    }
    setPreview(p)
    setAsking(true)
  }

  const confirm = async () => {
    setError(null)
    setRemoving(true)
    let ok = false
    let notFound = false
    try {
      const res = await fetch(`/runtime/folder-sources/${encodeURIComponent(sourceId)}`, { method: 'DELETE' })
      ok = res.ok
      notFound = res.status === 404
    } catch {
      ok = false
    }
    setRemoving(false)
    if (!ok) {
      setError(notFound ? 'This folder was already removed.' : 'Could not remove this folder from GameGrid.')
      const fresh = await fetchPreview(sourceId)
      if (fresh) setPreview(fresh)
      return
    }
    setAsking(false)
    setPreview(null)
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(SOURCES_CHANGED))
    router.refresh()
  }

  if (asking && preview) {
    return (
      <Stack
        gap="xs"
        role="group"
        aria-label={`Remove ${sourceName}?`}
        aria-describedby={descId}
        tabIndex={-1}
        ref={panel}
        data-testid="source-remove-ask"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !removing) {
            e.preventDefault()
            e.stopPropagation()
            keep()
          }
        }}
        style={{
          flexBasis: '100%',
          maxWidth: 560,
          marginTop: 4,
          padding: '8px 10px',
          border: '1px solid var(--gg-bad-bd)',
          background: 'var(--gg-bad-bg)',
          borderRadius: 6,
        }}
      >
        <Text id={descId} size="xs" data-testid="source-remove-summary">
          {removeSourceSentence(sourceName, preview)}
        </Text>
        <Group gap="xs">
          <Button type="button" color="red" size="compact-sm" loading={removing} data-testid="source-remove-confirm" onClick={() => void confirm()}>
            Yes, remove folder
          </Button>
          <Button type="button" variant="default" size="compact-sm" disabled={removing} data-testid="source-remove-keep" onClick={keep}>
            Keep
          </Button>
        </Group>
        {error ? (
          <Text size="xs" role="alert" style={{ color: 'var(--gg-bad)' }} data-testid="source-remove-error">
            {error}
          </Text>
        ) : null}
      </Stack>
    )
  }

  return (
    <Group gap="xs" wrap="wrap" align="center">
      <Button
        ref={opener}
        type="button"
        size="compact-sm"
        variant="subtle"
        color="red"
        loading={loadingPreview}
        data-testid="source-remove"
        aria-label={`Remove ${sourceName}`}
        onClick={() => void ask()}
      >
        Remove
      </Button>
      {error ? (
        <Text span size="xs" role="alert" style={{ color: 'var(--gg-bad)' }} data-testid="source-remove-error">
          {error}
        </Text>
      ) : null}
    </Group>
  )
}
