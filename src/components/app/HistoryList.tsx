'use client'

import { Button, Stack, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text } from '@mantine/core'
import Link from 'next/link'
import React, { useEffect, useRef, useState } from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'
import type { RecentEvent } from '@/runtime/history'

import { formatSize, relativeTime } from './format'

/** What each event type looks like: shape + word + colour. */
const KINDS: Record<string, { icon: string; word: string; color: string }> = {
  added: { icon: '+', word: 'Added', color: 'var(--mantine-color-green-text)' },
  changed: { icon: '●', word: 'Changed', color: 'var(--mantine-color-blue-text)' },
  moved: { icon: '→', word: 'Moved', color: 'var(--mantine-color-grape-text)' },
  removed: { icon: '✕', word: 'Removed', color: 'var(--mantine-color-red-text)' },
  restored: { icon: '↺', word: 'Restored', color: 'var(--mantine-color-teal-text)' },
}

type Row = Omit<RecentEvent, 'file' | 'sourceId'> & Partial<Pick<RecentEvent, 'file' | 'sourceId'>>

interface State {
  /** The query these rows answer; a different one means loading again. */
  url: string
  rows: Row[]
  nextBefore: number | null
  /** When the rows arrived, for the "5 minutes ago" hints. */
  now: number
  failed: boolean
}

async function fetchPage(url: string, before: number | null): Promise<{ events: Row[]; nextBefore: number | null } | null> {
  try {
    const sep = url.includes('?') ? '&' : '?'
    const r = await fetch(before === null ? url : `${url}${sep}before=${before}`, { cache: 'no-store' })
    if (!r.ok) return null
    const body = (await r.json()) as { events?: unknown; nextBefore?: unknown }
    return Array.isArray(body.events) ? { events: body.events as Row[], nextBefore: typeof body.nextBefore === 'number' ? body.nextBefore : null } : null
  } catch {
    return null
  }
}

function Details({ e, sizeMode }: { e: Row; sizeMode: 'iec' | 'si' }) {
  const lines: string[] = []
  if (e.type === 'moved' && e.fromPath && e.toPath) lines.push(`${e.fromPath} → ${e.toPath}`)
  if (e.prevSize !== null && e.size !== null && e.prevSize !== e.size) lines.push(`Size ${formatSize(e.prevSize, sizeMode)} → ${formatSize(e.size, sizeMode)}`)
  else if (e.size !== null) lines.push(`Size ${formatSize(e.size, sizeMode)}`)
  else if (e.prevSize !== null) lines.push(`Size was ${formatSize(e.prevSize, sizeMode)}`)
  if (e.checksumChanged !== null) lines.push(e.checksumChanged ? 'Contents changed' : 'Contents unchanged')
  return (
    <>
      {lines.map((l) => (
        <Text key={l} size="sm" style={{ overflowWrap: 'anywhere' }}>
          {l}
        </Text>
      ))}
    </>
  )
}

/**
 * Change events from one of the read-only history routes, newest first, with "Show older". Times are
 * local, with a relative hint. `withFiles` adds a column linking to each file.
 */
export function HistoryList({ url, withFiles = false, emptyText, refresh = 0 }: { url: string; withFiles?: boolean; emptyText: string; refresh?: number }) {
  const { prefs } = usePrefs()
  const [state, setState] = useState<State | null>(null)
  const [round, setRound] = useState(0)
  const [older, setOlder] = useState<'idle' | 'loading' | 'failed'>('idle')
  const [added, setAdded] = useState('')
  /** Stays in the page in every state, so it can take focus when a button goes away. */
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let stale = false
    void fetchPage(url, null).then((page) => {
      if (stale) return
      setOlder('idle')
      setAdded('')
      setState({ url, rows: page?.events ?? [], nextBefore: page?.nextBefore ?? null, now: Date.now(), failed: !page })
    })
    return () => {
      stale = true
    }
  }, [url, round, refresh])

  const loadOlder = async () => {
    if (!state || state.nextBefore === null || older === 'loading') return
    setOlder('loading')
    const page = await fetchPage(url, state.nextBefore)
    if (!page) return setOlder('failed')
    setOlder('idle')
    setAdded(`${page.events.length} older ${page.events.length === 1 ? 'change' : 'changes'} added${page.nextBefore === null ? '. No more.' : '.'}`)
    if (page.nextBefore === null) box.current?.focus()
    // An answer for filters that have since changed is dropped.
    setState((s) => (s && s.url === url && s.nextBefore === state.nextBefore ? { ...s, rows: [...s.rows, ...page.events], nextBefore: page.nextBefore } : s))
  }

  const current = state && state.url === url ? state : null
  const status = !current ? 'Loading changes\u2026' : current.failed ? '' : !current.rows.length ? emptyText : added || `${current.rows.length} ${current.rows.length === 1 ? 'change' : 'changes'} shown.`
  const frame = (body: React.ReactNode) => (
    <div ref={box} tabIndex={-1} aria-label="Change history" role="group">
      <p className="gg-sr" role="status" data-testid="history-status">
        {status}
      </p>
      {body}
    </div>
  )

  if (!current) {
    return frame(
      <Text size="sm" aria-hidden="true" data-testid="history-loading">
        Loading changes&hellip;
      </Text>,
    )
  }
  if (current.failed) {
    return frame(
      <Stack gap="xs" align="flex-start">
        <Text size="sm" c="red" role="alert" data-testid="history-error">
          Could not read the history.
        </Text>
        <Button
          variant="default"
          size="compact-md"
          onClick={() => {
            box.current?.focus()
            setState(null)
            setRound((n) => n + 1)
          }}
        >
          Try again
        </Button>
      </Stack>,
    )
  }
  if (!current.rows.length) {
    return frame(
      <Text size="sm" data-testid="history-empty">
        {emptyText}
      </Text>,
    )
  }
  return frame(
    <Stack gap="xs" align="flex-start">
      <Table aria-label="Changes, newest first" data-testid="history-table">
        <TableThead>
          <TableTr>
            <TableTh scope="col">When</TableTh>
            <TableTh scope="col">Change</TableTh>
            {withFiles ? <TableTh scope="col">File</TableTh> : null}
            <TableTh scope="col">Details</TableTh>
          </TableTr>
        </TableThead>
        <TableTbody>
          {current.rows.map((e) => {
            const kind = KINDS[e.type] ?? { icon: '?', word: e.type, color: 'inherit' }
            const at = Date.parse(e.at)
            return (
              <TableTr key={e.id} data-testid="history-row" data-type={e.type}>
                <TableTd style={{ whiteSpace: 'nowrap' }}>
                  {Number.isFinite(at) ? (
                    <>
                      <time dateTime={e.at}>{new Date(at).toLocaleString()}</time>
                      <Text size="xs" c="dimmed">
                        {relativeTime(at, current.now)}
                      </Text>
                    </>
                  ) : (
                    'unknown'
                  )}
                </TableTd>
                <TableTd style={{ whiteSpace: 'nowrap' }} title={e.type === 'restored' ? 'A missing file that was found again' : undefined}>
                  <span aria-hidden="true" style={{ display: 'inline-block', width: 18, fontWeight: 700, color: kind.color }}>
                    {kind.icon}
                  </span>
                  {kind.word}
                </TableTd>
                {withFiles ? (
                  <TableTd>
                    {e.file ? (
                      <>
                        <Link prefetch={false} className="gg-link" href={`/files/${e.fileId}`} data-testid="history-file">
                          {e.file.name}
                        </Link>
                        <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
                          {e.file.relPath}
                          {e.file.status === 'present' ? '' : ` (now ${e.file.status})`}
                        </Text>
                      </>
                    ) : (
                      <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                        {e.toPath ?? e.fromPath ?? 'no longer indexed'}
                      </Text>
                    )}
                  </TableTd>
                ) : null}
                <TableTd>
                  <Details e={e} sizeMode={prefs.units.fileSize} />
                </TableTd>
              </TableTr>
            )
          })}
        </TableTbody>
      </Table>
      {current.nextBefore !== null ? (
        <Button variant="default" size="compact-md" aria-disabled={older === 'loading' || undefined} onClick={() => void loadOlder()} data-testid="history-older">
          {older === 'loading' ? 'Loading older changes\u2026' : 'Show older changes'}
        </Button>
      ) : null}
      {older === 'failed' ? (
        <Text size="sm" c="red" role="alert">
          Could not load older changes.
        </Text>
      ) : null}
    </Stack>,
  )
}
