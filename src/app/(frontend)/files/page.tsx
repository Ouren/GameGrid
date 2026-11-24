import { Button, Group, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, TextInput, Title } from '@mantine/core'
import Link from 'next/link'
import { getPayload } from 'payload'
import type { Where } from 'payload'
import React from 'react'

import { TagChips } from '@/components/app/TagChips'
import { effectiveTags } from '@/model'
import config from '@/payload.config'

export const dynamic = 'force-dynamic'

const PAGE_SIZE = 50

const formatSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`)

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? ''

type P = Awaited<ReturnType<typeof getPayload>>

/** File ids that have the tag once the user's overrides are applied. */
async function idsWithTag(payload: P, rawName: string): Promise<number[]> {
  const name = rawName.trim().toLowerCase()
  const tag = (await payload.find({ collection: 'tags', where: { name: { equals: name } }, limit: 1, depth: 0 })).docs[0]
  if (!tag) return []
  const [assigned, overrides] = await Promise.all([
    payload.find({ collection: 'tag-assignments', where: { tag: { equals: tag.id } }, limit: 0, pagination: false, depth: 0 }),
    payload.find({ collection: 'tag-overrides', where: { tag: { equals: tag.id } }, limit: 0, pagination: false, depth: 0 }),
  ])
  const ids = new Set<number>()
  const fileId = (t: { relationTo: string; value: unknown }) =>
    t.relationTo === 'files' ? Number(typeof t.value === 'object' && t.value ? (t.value as { id: number }).id : t.value) : null
  for (const a of assigned.docs) {
    const id = fileId(a.target)
    if (id !== null) ids.add(id)
  }
  for (const o of overrides.docs) {
    const id = fileId(o.target)
    if (id === null) continue
    if (o.action === 'add') ids.add(id)
    else ids.delete(id)
  }
  return [...ids]
}

export default async function FilesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams
  const q = first(sp.q).trim()
  const tag = first(sp.tag).trim()
  const page = Math.max(1, Number.parseInt(first(sp.page), 10) || 1)

  const payload = await getPayload({ config: await config })
  const and: Where[] = [{ status: { equals: 'present' } }, { class: { not_equals: 'code' } }]
  if (q) and.push({ relPath: { contains: q } })
  if (tag) and.push({ id: { in: await idsWithTag(payload, tag) } })

  const result = await payload.find({ collection: 'files', where: { and }, sort: 'relPath', limit: PAGE_SIZE, page, depth: 0 })
  const rows = await Promise.all(result.docs.map(async (f) => ({ file: f, tags: await effectiveTags(payload, { relationTo: 'files', value: f.id }) })))

  const href = (p: number) => {
    const u = new URLSearchParams()
    if (q) u.set('q', q)
    if (tag) u.set('tag', tag)
    if (p > 1) u.set('page', String(p))
    const s = u.toString()
    return s ? `/files?${s}` : '/files'
  }

  return (
    <>
      <Title order={1} mb="md">
        Files
      </Title>
      <form method="get" action="/files" role="search" aria-label="Filter files">
        <Group align="flex-end" mb="md">
          <TextInput label="Path contains" name="q" defaultValue={q} aria-label="Filter by path text" data-testid="files-filter-q" />
          <TextInput label="Tag" name="tag" defaultValue={tag} aria-label="Filter by tag" data-testid="files-filter-tag" />
          <Button type="submit">Filter</Button>
        </Group>
      </form>
      {rows.length === 0 ? (
        <Text>No files match. Code files are excluded from this list.</Text>
      ) : (
        <Table aria-label="Files" data-testid="files-table" highlightOnHover>
          <TableThead>
            <TableTr>
              <TableTh scope="col">Name</TableTh>
              <TableTh scope="col">Path</TableTh>
              <TableTh scope="col">Type</TableTh>
              <TableTh scope="col">Size</TableTh>
              <TableTh scope="col">Tags</TableTh>
            </TableTr>
          </TableThead>
          <TableTbody>
            {rows.map(({ file, tags }) => (
              <TableTr key={file.id} data-testid="file-row" data-file-id={file.id}>
                <TableTd>
                  <Link className="gg-link" href={`/files/${file.id}`} data-testid="file-link">
                    {file.name}
                  </Link>
                </TableTd>
                <TableTd>{file.relPath}</TableTd>
                <TableTd>{file.assetType}</TableTd>
                <TableTd>{formatSize(file.size)}</TableTd>
                <TableTd>
                  <TagChips tags={tags} />
                </TableTd>
              </TableTr>
            ))}
          </TableTbody>
        </Table>
      )}
      <Group mt="md" gap="md" component="nav" aria-label="Pages">
        {result.hasPrevPage ? (
          <Link className="gg-link" href={href(page - 1)}>
            Previous
          </Link>
        ) : null}
        <Text size="sm">
          Page {result.page ?? 1} of {Math.max(1, result.totalPages)} ({result.totalDocs} files)
        </Text>
        {result.hasNextPage ? (
          <Link className="gg-link" href={href(page + 1)}>
            Next
          </Link>
        ) : null}
      </Group>
    </>
  )
}
