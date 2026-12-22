'use client'

import { Button, Table, TableTbody, TableTd, TableTh, TableTr, Text } from '@mantine/core'
import Link from 'next/link'
import React, { useState } from 'react'

import type { UseState } from '@/model/references'

interface Row {
  id: string
  kind: string
  ambiguous: boolean
  source: { id: string; name: string; relPath: string }
}

const STATE: Record<Exclude<UseState, 'ok'>, { glyph: string; text: string }> = {
  moved: { glyph: '↪', text: 'moved (found by id)' },
  case: { glyph: 'Aa', text: 'case differs' },
  ambiguous: { glyph: '?', text: 'ambiguous' },
  missing: { glyph: '✕', text: 'missing' },
  'unknown-target': { glyph: '?', text: 'missing' },
}

/** A state as words plus a shape, never by colour alone. Nothing for an ordinary link. */
export function StateChip({ state }: { state: UseState }) {
  if (state === 'ok') return null
  const s = STATE[state]
  return (
    <span data-testid="use-state" data-state={state} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: '1px solid currentColor', borderRadius: 4, padding: '0 6px', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
      <span aria-hidden="true">{s.glyph}</span> {s.text}
    </span>
  )
}

const FAILED = 'Could not load more. Try again.'

/** The rows of a route answer that are whole; anything else is dropped. An id goes into an address: digits only. */
function rowsIn(body: unknown): { rows: Row[]; next: string | null } | null {
  if (typeof body !== 'object' || body === null) return null
  const b = body as { rows?: unknown; nextAfterId?: unknown }
  if (!Array.isArray(b.rows)) return null
  const rows: Row[] = []
  for (const r of b.rows.slice(0, 100) as Row[]) {
    const s = r?.source
    if (typeof r?.id !== 'string' || !/^\d+$/.test(r.id) || typeof r.kind !== 'string' || !s || typeof s.name !== 'string' || typeof s.relPath !== 'string' || typeof s.id !== 'string' || !/^\d+$/.test(s.id)) continue
    rows.push({ id: r.id, kind: r.kind, ambiguous: r.ambiguous === true, source: { id: s.id, name: s.name, relPath: s.relPath } })
  }
  const next = typeof b.nextAfterId === 'string' && /^\d{1,15}$/.test(b.nextAfterId) ? b.nextAfterId : null
  return { rows, next }
}

/** "Show more" of the Used by panel: asks the route for the next page and appends it. Everything from the answer is React text. */
export function UsedByMore({ fileId, after, labels }: { fileId: number; after: string; labels: Record<string, string> }) {
  const [rows, setRows] = useState<Row[]>([])
  const [next, setNext] = useState<string | null>(after)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const groups = new Map<string, Row[]>()
  for (const r of rows) groups.set(r.kind, [...(groups.get(r.kind) ?? []), r])

  const load = async () => {
    if (next === null || busy) return
    setBusy(true)
    setFailed(false)
    try {
      const response = await fetch(`/files/${fileId}/used-by?after=${encodeURIComponent(next)}&limit=50`, { cache: 'no-store' })
      const found = response.ok ? rowsIn(await response.json()) : null
      if (!found) throw new Error('no answer')
      setRows((old) => [...old, ...found.rows])
      setNext(found.next)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-testid="used-by-more">
      <div aria-live="polite" data-testid="used-by-more-live">
        {groups.size ? (
          <Table aria-label="More files that use this file" withRowBorders>
            {[...groups].map(([kind, list]) => (
              <TableTbody key={kind} data-testid="used-by-more-group" data-kind={kind}>
                <TableTr>
                  <TableTh colSpan={2} scope="colgroup">
                    {labels[kind] ?? kind} ({list.length})
                  </TableTh>
                </TableTr>
                {list.map((r) => (
                  <TableTr key={r.id} data-testid="used-by-item">
                    <TableTd style={{ overflowWrap: 'anywhere' }}>
                      <Link prefetch={false} className="gg-link" href={`/files/${r.source.id}`}>
                        {r.source.name}
                      </Link>
                      <Text size="xs" c="dimmed">
                        {r.source.relPath}
                      </Text>
                    </TableTd>
                    <TableTd>
                      <StateChip state={r.ambiguous ? 'ambiguous' : 'ok'} />
                    </TableTd>
                  </TableTr>
                ))}
              </TableTbody>
            ))}
          </Table>
        ) : null}
        {rows.length ? (
          <Text size="xs" c="dimmed" data-testid="used-by-more-status">
            Showing {rows.length} more
          </Text>
        ) : null}
      </div>
      {next !== null ? (
        <Button variant="default" size="xs" mt={4} onClick={load} loading={busy} data-testid="used-by-show-more">
          Show more
        </Button>
      ) : null}
      {failed ? (
        <Text size="sm" role="alert">
          {FAILED}
        </Text>
      ) : null}
    </div>
  )
}
