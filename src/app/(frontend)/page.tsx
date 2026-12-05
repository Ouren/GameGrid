import { Table, TableTbody, TableTd, TableTh, TableThead, TableTr } from '@mantine/core'
import Link from 'next/link'
import { getPayload } from 'payload'
import React from 'react'

import { listAudits } from '@/audits/run'
import { HealthSummary } from '@/components/app/HealthSummary'
import { MyTasksCard } from '@/components/app/MyTasks'
import { OverviewRefresh } from '@/components/app/OverviewRefresh'
import { auditSignature, auditsMayChange, scanSignature } from '@/components/app/overviewSignature'
import { Hint, PageHeader } from '@/components/app/PageHeader'
import { RuntimeStatus } from '@/components/app/RuntimeStatus'
import { localDay } from '@/components/app/tasksView'
import { currentPrefs, currentProfileId, currentProject, projectHasFolders } from '@/components/app/serverHelpers'
import { engineHiddenCounts, loadEngineClassifier } from '@/model'
import config from '@/payload.config'
import { getRuntimeStatus } from '@/runtime/state'
import { myTasks } from '@/tasks/query'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Overview' }

const CLASSES = [
  { value: 'asset', label: 'Assets' },
  { value: 'engine-binary', label: 'Engine files' },
  { value: 'code', label: 'Code (excluded)' },
] as const

const CLASS_TITLE: Record<(typeof CLASSES)[number]['value'], string> = {
  asset: 'Content files such as models, images, audio and video',
  'engine-binary': "Files in a game engine's own binary formats",
  code: 'Source code files: counted, but not listed in Files',
}

export default async function OverviewPage() {
  const payload = await getPayload({ config: await config })
  // Taken before the counting: a scan that finishes while it runs then makes the page count again.
  const seen = scanSignature(getRuntimeStatus().sources)
  const sources = await payload.find({ collection: 'folder-sources', limit: 0, pagination: false, depth: 0 })
  // Files an engine writes by itself (.import, .uid, Unity .meta ...) are left out of the counts unless
  // the profile shows them; they stay indexed.
  const showEngine = (await currentPrefs(payload)).fileBrowser.showEngineFiles
  const classifier = showEngine ? null : await loadEngineClassifier(payload)
  // Single grouped query for present file counts per (source_id, class) instead of 3*N count queries.
  const countMap = new Map<string, number>()
  const client = (payload.db as unknown as { client?: { execute?: (sql: string) => Promise<{ rows: Record<string, unknown>[] }> } }).client
  if (client?.execute && sources.docs.length > 0) {
    const res = await client.execute(`SELECT source_id, class, COUNT(*) AS n FROM files WHERE status = 'present' GROUP BY source_id, class`)
    for (const row of res.rows) {
      countMap.set(`${String(row.source_id)}:${String(row.class)}`, Number(row.n ?? 0))
    }
  }
  const rows = await Promise.all(
    sources.docs.map(async (s) => {
      const sid = String(s.id)
      const counts = client?.execute
        ? CLASSES.map((c) => countMap.get(`${sid}:${c.value}`) ?? 0)
        : await Promise.all(
            CLASSES.map(async (c) => {
              const r = await payload.count({
                collection: 'files',
                where: { and: [{ sourceId: { equals: sid } }, { status: { equals: 'present' } }, { class: { equals: c.value } }] },
              })
              return r.totalDocs
            }),
          )
      const hiddenByClass = classifier?.any ? await engineHiddenCounts(payload, sid, { classifier }) : {}
      return { id: sid, name: s.name, counts: counts.map((n, i) => n - (hiddenByClass[CLASSES[i].value] ?? 0)), hidden: Object.values(hiddenByClass).reduce((a, b) => a + b, 0) }
    }),
  )
  const engineHidden = rows.reduce((a, r) => a + r.hidden, 0)

  // The summary never stops the overview from showing.
  const project = await currentProject()
  const hasFolders = await projectHasFolders(payload, project.id)
  const audits = hasFolders ? await listAudits(payload, project.id).catch(() => []) : []
  const me = await currentProfileId(payload)
  const mine = me === null ? null : await myTasks(payload, me, localDay()).catch(() => null)

  return (
    <>
      <OverviewRefresh seen={seen} audits={auditsMayChange(audits) ? { projectId: Number(project.id), seen: auditSignature(audits) } : undefined} />
      <PageHeader icon="home" title="Overview" hint="Your folders at a glance, with your tasks and the project's latest health checks." />
      {rows.length === 0 ? (
        <Hint>
          No folders yet.{' '}
          <Link className="gg-link" href="/sources">
            Add a folder
          </Link>{' '}
          to start.
        </Hint>
      ) : (
        <>
        <Table aria-label="Folder sources" data-testid="overview-table">
          <TableThead>
            <TableTr>
              <TableTh scope="col">Source</TableTh>
              <TableTh scope="col">Status</TableTh>
              {CLASSES.map((c) => (
                <TableTh key={c.value} scope="col" title={CLASS_TITLE[c.value]}>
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
        <Hint>The numbers count files present on disk. Code files are only counted here: they are not listed in Files.</Hint>
        {engineHidden > 0 ? (
          <Hint>
            <span data-testid="overview-engine-hidden" data-count={engineHidden}>
              {engineHidden.toLocaleString('en-US')} engine file{engineHidden === 1 ? '' : 's'} (Godot .import and .uid, Unity .meta and Library) {engineHidden === 1 ? 'is' : 'are'} hidden from these numbers. Turn on Show engine files in Settings or Files to count them.
            </span>
          </Hint>
        ) : null}
        </>
      )}
      {mine ? <div style={{ marginTop: 16 }}><MyTasksCard buckets={mine} /></div> : null}
      {rows.length && (!hasFolders || audits.length) ? <HealthSummary projectName={project.name} audits={audits} hasFolders={hasFolders} /> : null}
    </>
  )
}
