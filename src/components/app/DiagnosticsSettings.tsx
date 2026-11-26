'use client'

import { Button, Group, Stack, Switch, Text, Title } from '@mantine/core'
import { useVirtualizer } from '@tanstack/react-virtual'
import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'
import { applyDebugLogging } from './debugActions'
import { formatSize } from './format'
import { Tip } from './Tip'

const LINES = 300
const ROW_H = 18

interface Tail {
  lines: string[]
  truncated: boolean
  sizeBytes: number
}

/** The route's answer is checked before it is shown. */
function asTail(body: unknown): Tail | null {
  const b = body as Partial<Tail> | null
  if (!b || !Array.isArray(b.lines)) return null
  return { lines: b.lines.map(String), truncated: b.truncated === true, sizeBytes: typeof b.sizeBytes === 'number' ? b.sizeBytes : 0 }
}

const canOpenFolder = () => typeof window !== 'undefined' && typeof window.gamegrid?.openLogFolder === 'function'
const never = () => () => undefined

/** The log lines: only the visible ones are in the page. Opens at the newest line. */
function LogView({ lines }: { lines: string[] }) {
  const box = useRef<HTMLDivElement>(null)
  // eslint-disable-next-line react-hooks/incompatible-library
  const rows = useVirtualizer({ count: lines.length, getScrollElement: () => box.current, estimateSize: () => ROW_H, overscan: 20, initialRect: { width: 600, height: 320 } })
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [lines])
  return (
    <div ref={box} data-testid="log-view" tabIndex={0} role="region" aria-label="Log lines, newest at the bottom" style={{ height: 320, overflow: 'auto', border: '1px solid var(--mantine-color-default-border)', borderRadius: 4, fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 12 }}>
      <div style={{ height: rows.getTotalSize(), position: 'relative' }}>
        {rows.getVirtualItems().map((r) => (
          <div key={r.index} data-testid="log-line" style={{ position: 'absolute', top: 0, transform: `translateY(${r.start}px)`, height: ROW_H, lineHeight: `${ROW_H}px`, whiteSpace: 'pre', padding: '0 8px' }}>
            {lines[r.index]}
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * Settings > Diagnostics (top5 contract §1): the end of the app's own log (already redacted by the
 * server), refresh, copy, the debug logging switch, and "Open log folder" in the desktop app.
 */
export function DiagnosticsSettings({ debugForced = false }: { debugForced?: boolean }) {
  const { prefs, set } = usePrefs()
  const [tail, setTail] = useState<Tail | null>(null)
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading')
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null)
  const [round, setRound] = useState(0)
  const folder = useSyncExternalStore(never, canOpenFolder, () => false)

  // The server's logger follows the preference however it changes (switch, import, reset); if this fails, the next page render tells it.
  useEffect(() => {
    void applyDebugLogging(prefs.diagnostics.debugLogging).catch(() => undefined)
  }, [prefs.diagnostics.debugLogging])

  useEffect(() => {
    let stale = false
    void (async () => {
      let next: Tail | null = null
      try {
        const r = await fetch(`/runtime/logs?part=server&lines=${LINES}`, { cache: 'no-store' })
        next = r.ok ? asTail(await r.json()) : null
      } catch {
        next = null
      }
      if (stale) return
      if (next) setTail(next)
      setState(next ? 'ok' : 'error')
    })()
    return () => {
      stale = true
    }
  }, [round])

  const refresh = useCallback(() => {
    setNote(null)
    setState('loading')
    setRound((n) => n + 1)
  }, [])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText((tail?.lines ?? []).join('\n'))
      setNote({ text: `Copied ${tail?.lines.length ?? 0} lines.`, bad: false })
    } catch {
      setNote({ text: 'Could not copy. Select the lines and copy them by hand.', bad: true })
    }
  }
  const openFolder = async () => {
    const r = await window.gamegrid?.openLogFolder?.().catch(() => undefined)
    setNote(r?.ok ? null : { text: 'Could not open the log folder.', bad: true })
  }

  const summary =
    state === 'loading'
      ? 'Loading the log…'
      : state === 'error'
        ? ''
        : tail && tail.lines.length
          ? `${tail.truncated ? 'The last ' : ''}${tail.lines.length} lines of the app log (${formatSize(tail.sizeBytes, prefs.units.fileSize)} in all). Tokens and your home folder are removed.`
          : 'The log is empty.'

  return (
    <section aria-labelledby="h-diag" data-testid="settings-diagnostics">
      <Title order={2} size="h3" id="h-diag" mb="xs">
        Diagnostics
      </Title>
      <Stack gap="sm">
        <Switch
          label="Debug logging"
          description={debugForced ? 'Forced by environment (GG_DEBUG=1). It stays on until GameGrid is started without it.' : 'Writes more detail to the log. Turn it on while reproducing a problem.'}
          data-testid="pref-debug-logging"
          data-forced={debugForced ? 'true' : undefined}
          checked={debugForced || prefs.diagnostics.debugLogging}
          disabled={debugForced}
          onChange={(e) => set('diagnostics', { debugLogging: e.currentTarget.checked })}
        />
        <Group gap="xs">
          <Button variant="default" size="compact-md" data-testid="log-refresh" onClick={refresh}>
            Refresh log
          </Button>
          <Tip label="Copies the log lines loaded below">
            <Button variant="default" size="compact-md" data-testid="log-copy" disabled={!tail?.lines.length} onClick={() => void copy()}>
              Copy to clipboard
            </Button>
          </Tip>
          {folder ? (
            <Button variant="default" size="compact-md" data-testid="log-open-folder" onClick={() => void openFolder()}>
              Open log folder
            </Button>
          ) : null}
        </Group>
        {note ? (
          <Text size="sm" c={note.bad ? 'red' : undefined} role={note.bad ? 'alert' : 'status'} data-testid="log-note">
            {note.text}
          </Text>
        ) : null}
        <Text size="xs" c="dimmed" role="status" data-testid="log-summary">
          {summary}
        </Text>
        {state === 'error' ? (
          <Text size="sm" c="red" role="alert" data-testid="log-error">
            Could not read the log. Use Refresh log to try again.
          </Text>
        ) : null}
        {tail && tail.lines.length ? <LogView lines={tail.lines} /> : null}
      </Stack>
    </section>
  )
}
