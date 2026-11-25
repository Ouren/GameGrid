import { Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import Link from 'next/link'
import { getPayload } from 'payload'
import React from 'react'

import { listAudits } from '@/audits/run'
import { HealthSummary } from '@/components/app/HealthSummary'
import { RuntimeStatus } from '@/components/app/RuntimeStatus'
import { currentProject, projectHasFolders } from '@/components/app/serverHelpers'
import config from '@/payload.config'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Overview' }

const CLASSES = [
  { value: 'asset', label: 'Assets' },
  { value: 'engine-binary', label: 'Engine files' },
  { value: 'code', label: 'Code (excluded)' },
] as const

export default async function OverviewPage() {
  const payload = await getPayload({ config: await config })
  const sources = await payload.find({ collection: 'folder-sources', limit: 0, pagination: false, depth: 0 })
  const rows = await Promise.all(
    sources.docs.map(async (s) => {
      const counts = await Promise.all(
        CLASSES.map(async (c) => {
          const r = await payload.count({
            collection: 'files',
            where: { and: [{ sourceId: { equals: String(s.id) } }, { status: { equals: 'present' } }, { class: { equals: c.value } }] },
          })
          return r.totalDocs
        }),
      )
      return { id: String(s.id), name: s.name, counts }
    }),
  )

  // The summary never stops the overview from showing.
  const project = await currentProject()
  const hasFolders = await projectHasFolders(payload, project.id)
  const audits = hasFolders ? await listAudits(payload, project.id).catch(() => []) : []

  return (
    <>
      <Title order={1} mb="md">
        Overview
      </Title>
      {rows.length === 0 ? (
        <Text>
          No folders yet.{' '}
          <Link className="gg-link" href="/sources">
            Add a folder
          </Link>{' '}
          to start.
        </Text>
      ) : (
        <Table aria-label="Folder sources" data-testid="overview-table">
          <TableThead>
            <TableTr>
              <TableTh scope="col">Source</TableTh>
              <TableTh scope="col">Status</TableTh>
              {CLASSES.map((c) => (
                <TableTh key={c.value} scope="col">
                  {c.label}
                </TableTh>
              ))}
            </TableTr>
          </TableThead>
          <TableTbody>
            {rows.map((r) => (
              <TableTr key={r.id}>
                <TableTd>{r.name}</TableTd>
                <TableTd>
                  <RuntimeStatus sourceId={r.id} />
                </TableTd>
                {r.counts.map((n, i) => (
                  <TableTd key={CLASSES[i].value}>{n}</TableTd>
                ))}
              </TableTr>
            ))}
          </TableTbody>
        </Table>
      )}
      {rows.length && (!hasFolders || audits.length) ? <HealthSummary projectName={project.name} audits={audits} hasFolders={hasFolders} /> : null}
    </>
  )
}
