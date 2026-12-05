'use client'

import { Badge, Button, Progress, Text } from '@mantine/core'
import React, { useCallback, useEffect, useState } from 'react'

import { useRuntimeEvents } from './useRuntimeEvents'

const STATE_TEXT: Record<string, string> = {
  starting: 'Getting ready: waiting for a scan to finish',
  watching: 'Watching the folder for changes',
  offline: 'The folder cannot be reached right now',
  error: 'GameGrid could not start watching this folder',
  'not started': 'This folder is not being watched yet',
  unknown: 'The status could not be read',
}

interface SourceStatus {
  id: string | number
  state: string
  phase?: 'idle' | 'scanning' | 'analyzing'
  pendingAnalysis: number
  filesSeen?: number
  filesTotal?: number | null
  analysisDone?: number
  analysisTotal?: number
  lastReconcile?: {
    unreadableFolders?: string[]
    unreadableTotal?: number
  }
}

/** One source's state, first-scan progress and a Rescan button (File IO: /runtime/status, /runtime/sources/:id/rescan). */
export function RuntimeStatus({ sourceId, beside }: { sourceId: string; /** Shown right after the state badge (the "linked" badge on Sources). */ beside?: React.ReactNode }) {
  const [s, setS] = useState<SourceStatus | null>(null)
  const [reached, setReached] = useState(true)
  const [note, setNote] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/runtime/status', { cache: 'no-store' })
      if (!res.ok) throw new Error('status')
      const body = (await res.json()) as { sources?: SourceStatus[] }
      setS(body.sources?.find((x) => String(x.id) === sourceId) ?? null)
      setReached(true)
    } catch {
      setReached(false)
    }
  }, [sourceId])

  useEffect(() => {
    const first = setTimeout(() => void load(), 0)
    const t = setInterval(() => void load(), 3000)
    return () => {
      clearTimeout(first)
      clearInterval(t)
    }
  }, [load])

  useRuntimeEvents((e) => {
    if (e.name === 'reconnected' || (e.name === 'sourceStatus' && String(e.data?.sourceId) === sourceId)) void load()
  })

  const state = !reached ? 'unknown' : (s?.state ?? 'not started')
  const phase = s?.phase ?? 'idle'
  const busy = phase !== 'idle'
  const unreadableTotal = s?.lastReconcile?.unreadableTotal ?? 0
  const unreadableFolders = s?.lastReconcile?.unreadableFolders ?? []
  const unreadableExtra = Math.max(0, unreadableTotal - unreadableFolders.length)
  const color = state === 'watching' ? 'green' : state === 'error' ? 'red' : state === 'offline' ? 'orange' : 'gray'

  let progress: { label: string; value: number | null } | null = null
  if (phase === 'scanning') {
    const total = s?.filesTotal ?? null
    progress = { label: `Scanning: ${s?.filesSeen ?? 0}${total ? ` of ${total}` : ''} files`, value: total ? ((s?.filesSeen ?? 0) / total) * 100 : null }
  } else if (phase === 'analyzing') {
    const total = s?.analysisTotal ?? 0
    progress = { label: `Analyzing: ${s?.analysisDone ?? 0} of ${total}`, value: total ? ((s?.analysisDone ?? 0) / total) * 100 : null }
  }

  async function rescan() {
    setNote(null)
    try {
      const res = await fetch(`/runtime/sources/${encodeURIComponent(sourceId)}/rescan`, { method: 'POST' })
      const body = (await res.json().catch(() => ({}))) as { started?: boolean }
      setNote(!res.ok ? 'Could not start a rescan.' : body.started === false ? 'A scan is already running.' : 'Rescan started.')
      void load()
    } catch {
      setNote('Could not start a rescan.')
    }
  }

  return (
    <span data-testid="runtime-status" data-state={state} data-phase={phase}>
      <Badge color={color} variant="light" aria-label={`Source status: ${state}`} title={STATE_TEXT[state]}>
        {state}
      </Badge>
      {beside}
      {state === 'offline' || state === 'error' ? (
        <Text span size="xs" ml="xs">
          {STATE_TEXT[state]}
        </Text>
      ) : null}
      {progress ? (
        <span data-testid="scan-progress" style={{ display: 'inline-block', minWidth: 220, marginLeft: 8, verticalAlign: 'middle' }}>
          <Text size="xs" role="status" aria-live="polite">
            {progress.label}
          </Text>
          <Progress value={progress.value ?? 100} animated={progress.value === null} aria-label={progress.label} size="sm" />
        </span>
      ) : s?.pendingAnalysis ? (
        <Text span size="sm" ml="xs">
          {s.pendingAnalysis} waiting for analysis
        </Text>
      ) : null}
      <span style={{ display: 'inline-block', marginLeft: 'var(--mantine-spacing-xs)' }}>
          <Button size="compact-sm" variant="default" onClick={() => void rescan()} disabled={busy || !reached} data-testid="rescan" aria-label="Rescan this folder" title={!reached ? 'The status could not be read, so a rescan cannot be started' : busy ? 'This folder is busy. Rescan is available when it finishes.' : 'Check the folder on disk again for changes'}>
          Rescan
        </Button>
      </span>
      {note ? (
        <Text span size="xs" ml="xs" role="status">
          {note}
        </Text>
      ) : null}
      {unreadableTotal > 0 ? (
        <Text size="xs" mt={4} style={{ color: 'var(--gg-warn)', overflowWrap: 'anywhere' }} data-testid="unreadable-folders" role="status" aria-live="polite">
          <span aria-hidden="true">▲ </span>
          {unreadableTotal === 1 ? "1 folder couldn't be read" : `${unreadableTotal} folders couldn't be read`}
          {unreadableFolders.length ? `: ${unreadableFolders.join(', ')}` : ''}
          {unreadableExtra > 0 ? ` (and ${unreadableExtra} more)` : ''}
        </Text>
      ) : null}
    </span>
  )
}
