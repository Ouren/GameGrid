'use client'

import { Button, Group, NativeSelect, Stack, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, TextInput } from '@mantine/core'
import Link from 'next/link'
import React, { useDeferredValue, useMemo, useState } from 'react'

import { FileThumb } from './FileThumb'

export interface AssetCatalogRow {
  id: number
  name: string
  assetType: string
  status: string
  fileCount: number
  thumbFileId: number | null
}

export type AssetCatalogSort = 'name' | 'files' | 'status'

function csvCell(value: unknown): string {
  let s = String(value ?? '')
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return `"${s.replace(/"/g, '""')}"`
}

/** Filters and sorts asset catalog rows by substring name, type, status, and sort mode. */
export function filterAndSortAssets(
  rows: readonly AssetCatalogRow[],
  opts: { query: string; type: string; status: string; sort: AssetCatalogSort },
): AssetCatalogRow[] {
  const q = opts.query.trim().toLowerCase()
  const typeFilter = opts.type.trim().toLowerCase()
  const statusFilter = opts.status.trim().toLowerCase()

  const filtered = rows.filter((r) => {
    if (q && !r.name.toLowerCase().includes(q) && !r.assetType.toLowerCase().includes(q)) return false
    if (typeFilter && r.assetType.toLowerCase() !== typeFilter) return false
    if (statusFilter && r.status.toLowerCase() !== statusFilter) return false
    return true
  })

  return [...filtered].sort((a, b) => {
    if (opts.sort === 'files') return b.fileCount - a.fileCount || a.name.localeCompare(b.name)
    if (opts.sort === 'status') return a.status.localeCompare(b.status) || a.name.localeCompare(b.name)
    return a.name.localeCompare(b.name)
  })
}

/** Formats asset catalog rows into RFC 4180 CSV with spreadsheet formula neutralization. */
export function assetsToCsv(rows: readonly AssetCatalogRow[]): string {
  const header = ['id', 'name', 'assetType', 'status', 'fileCount']
  const lines = [header.map(csvCell).join(',')]
  for (const r of rows) {
    lines.push([r.id, r.name, r.assetType, r.status, r.fileCount].map(csvCell).join(','))
  }
  return `${lines.join('\n')}\n`
}

export function AssetsTable({
  rows,
  initialTypeFilter = '',
}: {
  rows: readonly AssetCatalogRow[]
  initialTypeFilter?: string
}) {
  const [query, setQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState(initialTypeFilter)
  const [statusFilter, setStatusFilter] = useState('')
  const [sort, setSort] = useState<AssetCatalogSort>('name')

  const typeOptions = useMemo(
    () => [
      { value: '', label: 'All types' },
      ...[...new Set(rows.map((r) => r.assetType).filter(Boolean))].sort().map((t) => ({ value: t, label: t })),
    ],
    [rows],
  )

  const statusOptions = useMemo(
    () => [
      { value: '', label: 'All statuses' },
      ...[...new Set(rows.map((r) => r.status).filter(Boolean))].sort().map((s) => ({ value: s, label: s })),
    ],
    [rows],
  )

  const deferredQuery = useDeferredValue(query)

  const visible = useMemo(
    () => filterAndSortAssets(rows, { query: deferredQuery, type: typeFilter, status: statusFilter, sort }),
    [rows, deferredQuery, typeFilter, statusFilter, sort],
  )

  const exportCsv = () => {
    const csv = assetsToCsv(visible)
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `assets-catalog-${new Date().toISOString().slice(0, 10)}.csv`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  return (
    <Stack gap="sm">
      <Group gap="sm" align="flex-end" wrap="wrap">
        <TextInput
          label="Search"
          aria-label="Filter assets"
          placeholder="Search assets…"
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
          data-testid="assets-search"
          miw={200}
        />
        <NativeSelect
          label="Type"
          aria-label="Filter by asset type"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.currentTarget.value)}
          data={typeOptions}
          data-testid="assets-type-filter"
        />
        <NativeSelect
          label="Status"
          aria-label="Filter by asset status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.currentTarget.value)}
          data={statusOptions}
          data-testid="assets-status-filter"
        />
        <NativeSelect
          label="Sort"
          aria-label="Sort assets"
          value={sort}
          onChange={(e) => setSort(e.currentTarget.value as AssetCatalogSort)}
          data={[
            { value: 'name', label: 'Name (A–Z)' },
            { value: 'files', label: 'Most files' },
            { value: 'status', label: 'Status' },
          ]}
          data-testid="assets-sort"
        />
        <Button size="sm" variant="default" onClick={exportCsv} disabled={visible.length === 0} data-testid="assets-export-csv">
          Export CSV
        </Button>
        <Text size="xs" c="dimmed" pb={6} className="gg-num" data-testid="assets-filter-count">
          Showing {visible.length} of {rows.length}
        </Text>
      </Group>

      <Table aria-label="Assets" data-testid="assets-table">
        <TableThead>
          <TableTr>
            <TableTh scope="col" w={52}>
              Preview
            </TableTh>
            <TableTh scope="col">Name</TableTh>
            <TableTh scope="col">Type</TableTh>
            <TableTh scope="col">Status</TableTh>
            <TableTh scope="col">Files</TableTh>
          </TableTr>
        </TableThead>
        <TableTbody>
          {visible.length === 0 ? (
            <TableTr>
              <TableTd colSpan={5}>
                <Text size="sm" c="dimmed">
                  No matching assets.
                </Text>
              </TableTd>
            </TableTr>
          ) : (
            visible.map((a) => (
              <TableTr key={a.id} data-testid="asset-row" data-asset-id={a.id}>
                <TableTd>
                  <FileThumb id={a.thumbFileId} />
                </TableTd>
                <TableTd>
                  <Link prefetch={false} className="gg-link" href={`/assets/${a.id}`} data-testid="asset-link">
                    {a.name}
                  </Link>
                </TableTd>
                <TableTd>{a.assetType}</TableTd>
                <TableTd>{a.status}</TableTd>
                <TableTd className="gg-num">{a.fileCount}</TableTd>
              </TableTr>
            ))
          )}
        </TableTbody>
      </Table>
    </Stack>
  )
}
