import { Text, Title } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

import { referenceKindLabels, type UsedBy, type UsedByRow, type UsesRow } from '@/model/references'

import { StateChip, UsedByMore } from './UsedByMore'

const USES_SHOWN = 20
const USED_BY_SHOWN = 50
const USES_FETCHED = 200

const lastSegment = (p: string) => p.slice(p.lastIndexOf('/') + 1)

function UseItem({ row }: { row: UsesRow }) {
  const present = row.target && row.state !== 'missing' && row.state !== 'unknown-target' && /^\d+$/.test(row.target.id)
  return (
    <li data-testid="uses-item" style={{ overflowWrap: 'anywhere' }}>
      {present ? (
        <>
          <Link className="gg-link" href={`/files/${row.target!.id}`}>
            {row.target!.name}
          </Link>{' '}
          <StateChip state={row.state} />
          <Text size="xs" c="dimmed">
            {row.target!.relPath}
          </Text>
        </>
      ) : (
        <>
          <Text span>{row.targetPath ? lastSegment(row.targetPath) : (row.targetKey ?? 'Unknown file')}</Text> <StateChip state={row.state} />
          <Text size="xs" c="dimmed">
            {row.targetPath ?? row.targetKey}
          </Text>
        </>
      )}
    </li>
  )
}

/** What this file refers to, grouped by kind. Nothing when it refers to nothing. */
export function UsesPanel({ rows }: { rows: UsesRow[] }) {
  if (rows.length === 0) return null
  const groups = new Map<string, UsesRow[]>()
  for (const r of rows) groups.set(r.kind, [...(groups.get(r.kind) ?? []), r])
  return (
    <section aria-labelledby="uses-h" data-testid="uses-panel">
      <Title order={2} size="h3" id="uses-h" mb="xs">
        Uses
      </Title>
      {[...groups].map(([kind, list]) => {
        const label = referenceKindLabels(kind).uses
        const id = `uses-${kind}`
        return (
          <div key={kind} data-testid="uses-group" data-kind={kind}>
            <Title order={3} size="h4" id={id}>
              {label} ({list.length})
            </Title>
            <ul aria-labelledby={id} style={{ margin: 0, paddingLeft: 18 }}>
              {list.slice(0, USES_SHOWN).map((r) => (
                <UseItem key={r.id} row={r} />
              ))}
            </ul>
            {list.length > USES_SHOWN ? (
              <details>
                <summary>Show {list.length - USES_SHOWN} more</summary>
                <ul aria-label={`More: ${label}`} style={{ margin: 0, paddingLeft: 18 }}>
                  {list.slice(USES_SHOWN).map((r) => (
                    <UseItem key={r.id} row={r} />
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        )
      })}
      {rows.length >= USES_FETCHED ? <Text size="sm">Up to {USES_FETCHED} are listed.</Text> : null}
    </section>
  )
}

function UsedByItem({ row }: { row: UsedByRow }) {
  return (
    <li data-testid="used-by-item" style={{ overflowWrap: 'anywhere' }}>
      <Link className="gg-link" href={`/files/${row.source.id}`}>
        {row.source.name}
      </Link>{' '}
      <StateChip state={row.ambiguous ? 'ambiguous' : 'ok'} />
      <Text size="xs" c="dimmed">
        {row.source.relPath}
      </Text>
    </li>
  )
}

export const NOTHING_REFERS = 'Nothing indexed refers to this file. Code files are never read, so a script may still load it.'

/** Which files refer to this one, grouped by kind, with counts from the whole index. */
export function UsedByPanel({ fileId, used }: { fileId: number; used: UsedBy }) {
  const shown = used.rows.slice(0, USED_BY_SHOWN)
  const atLeast = used.totalIsLowerBound ? 'at least ' : ''
  const groups = new Map<string, UsedByRow[]>()
  for (const r of shown) groups.set(r.kind, [...(groups.get(r.kind) ?? []), r])
  const labels: Record<string, string> = {}
  for (const kind of Object.keys(used.byKind)) labels[kind] = referenceKindLabels(kind).usedBy
  return (
    <section aria-labelledby="usedby-h" data-testid="used-by-panel">
      <Title order={2} size="h3" id="usedby-h" mb="xs">
        Used by
      </Title>
      {used.rows.length === 0 ? (
        <Text size="sm">{NOTHING_REFERS}</Text>
      ) : (
        <>
          <Text size="sm" data-testid="used-by-total">
            {atLeast}
            {used.total} {used.total === 1 ? 'file refers' : 'files refer'} to this file.
          </Text>
          {[...groups].map(([kind, list]) => {
            const id = `usedby-${kind}`
            return (
              <div key={kind} data-testid="used-by-group" data-kind={kind}>
                <Title order={3} size="h4" id={id}>
                  {referenceKindLabels(kind).usedBy} ({atLeast}
                  {used.byKind[kind] ?? list.length})
                </Title>
                <ul aria-labelledby={id} style={{ margin: 0, paddingLeft: 18 }}>
                  {list.map((r) => (
                    <UsedByItem key={r.id} row={r} />
                  ))}
                </ul>
              </div>
            )
          })}
          {used.nextAfterId ? <UsedByMore fileId={fileId} after={used.nextAfterId} labels={labels} /> : null}
        </>
      )}
    </section>
  )
}
