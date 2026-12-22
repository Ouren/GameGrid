import { Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

import { USES_LIMIT, referenceKindLabels, type UsedBy, type UsedByRow, type UsesRow } from '@/model/references'

import { StateChip, UsedByMore } from './UsedByMore'

const USES_SHOWN = 20
const USED_BY_SHOWN = 50

const lastSegment = (p: string) => p.slice(p.lastIndexOf('/') + 1)

const CELL = { overflowWrap: 'anywhere' } as const

function UseItem({ row }: { row: UsesRow }) {
  const present = row.target && row.state !== 'missing' && row.state !== 'unknown-target' && /^\d+$/.test(row.target.id)
  return (
    <TableTr data-testid="uses-item">
      <TableTd style={CELL}>
        {present ? (
          <>
            <Link prefetch={false} className="gg-link" href={`/files/${row.target!.id}`}>
              {row.target!.name}
            </Link>
            <Text size="xs" c="dimmed">
              {row.target!.relPath}
            </Text>
          </>
        ) : (
          <>
            <Text span>{row.targetPath ? lastSegment(row.targetPath) : (row.targetKey ?? 'Unknown file')}</Text>
            <Text size="xs" c="dimmed">
              {row.targetPath ?? row.targetKey}
            </Text>
          </>
        )}
      </TableTd>
      <TableTd>
        <StateChip state={row.state} />
      </TableTd>
    </TableTr>
  )
}

/** What this file refers to, grouped by kind. Nothing when it refers to nothing. */
export function UsesPanel({ rows }: { rows: UsesRow[] }) {
  if (rows.length === 0) return null
  const groups = new Map<string, UsesRow[]>()
  for (const r of rows) {
    const bucket = groups.get(r.kind)
    if (bucket) bucket.push(r)
    else groups.set(r.kind, [r])
  }
  return (
    <section aria-labelledby="uses-h" data-testid="uses-panel">
      <Title order={2} size="h3" id="uses-h" mb="xs">
        Uses
      </Title>
      <Table aria-label="Files this file uses" withRowBorders>
        <TableThead>
          <TableTr>
            <TableTh>File</TableTh>
            <TableTh>State</TableTh>
          </TableTr>
        </TableThead>
        {[...groups].map(([kind, list]) => {
          const label = referenceKindLabels(kind, list[0]?.analyzer).uses
          return (
            <TableTbody key={kind} data-testid="uses-group" data-kind={kind}>
              <TableTr>
                <TableTh colSpan={2} scope="colgroup">
                  {label} ({list.length})
                </TableTh>
              </TableTr>
              {list.slice(0, USES_SHOWN).map((r) => (
                <UseItem key={r.id} row={r} />
              ))}
              {list.length > USES_SHOWN ? (
                <TableTr>
                  <TableTd colSpan={2}>
                    <details>
                      <summary>Show {list.length - USES_SHOWN} more</summary>
                      <Table aria-label={`More: ${label}`} withRowBorders>
                        <TableTbody>
                          {list.slice(USES_SHOWN).map((r) => (
                            <UseItem key={r.id} row={r} />
                          ))}
                        </TableTbody>
                      </Table>
                    </details>
                  </TableTd>
                </TableTr>
              ) : null}
            </TableTbody>
          )
        })}
      </Table>
      {rows.length >= USES_LIMIT ? <Text size="sm">Up to {USES_LIMIT} are listed.</Text> : null}
    </section>
  )
}

function UsedByItem({ row }: { row: UsedByRow }) {
  return (
    <TableTr data-testid="used-by-item">
      <TableTd style={CELL}>
        <Link prefetch={false} className="gg-link" href={`/files/${row.source.id}`}>
          {row.source.name}
        </Link>
        <Text size="xs" c="dimmed">
          {row.source.relPath}
        </Text>
      </TableTd>
      <TableTd>
        <StateChip state={row.ambiguous ? 'ambiguous' : 'ok'} />
      </TableTd>
    </TableTr>
  )
}

export const NOTHING_REFERS = 'Nothing indexed refers to this file. Code files are never read, so a script may still load it.'

/** Which files refer to this one, grouped by kind, with counts from the whole index. */
export function UsedByPanel({ fileId, used }: { fileId: number; used: UsedBy }) {
  const shown = used.rows.slice(0, USED_BY_SHOWN)
  const atLeast = used.totalIsLowerBound ? 'at least ' : ''
  const groups = new Map<string, UsedByRow[]>()
  for (const r of shown) groups.set(r.kind, [...(groups.get(r.kind) ?? []), r])
  const analyzerByKind = new Map<string, string>()
  for (const r of shown) if (r.analyzer && !analyzerByKind.has(r.kind)) analyzerByKind.set(r.kind, r.analyzer)
  const labels: Record<string, string> = {}
  for (const kind of Object.keys(used.byKind)) labels[kind] = referenceKindLabels(kind, analyzerByKind.get(kind)).usedBy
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
          <Table aria-label="Files that use this file" withRowBorders mt="xs">
            <TableThead>
              <TableTr>
                <TableTh>File</TableTh>
                <TableTh>State</TableTh>
              </TableTr>
            </TableThead>
            {[...groups].map(([kind, list]) => (
              <TableTbody key={kind} data-testid="used-by-group" data-kind={kind}>
                <TableTr>
                  <TableTh colSpan={2} scope="colgroup">
                    {referenceKindLabels(kind, analyzerByKind.get(kind)).usedBy} ({atLeast}
                    {used.byKind[kind] ?? list.length})
                  </TableTh>
                </TableTr>
                {list.map((r) => (
                  <UsedByItem key={r.id} row={r} />
                ))}
              </TableTbody>
            ))}
          </Table>
          {used.nextAfterId ? <UsedByMore fileId={fileId} after={used.nextAfterId} labels={labels} /> : null}
        </>
      )}
    </section>
  )
}
