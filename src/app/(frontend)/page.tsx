import { Group, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Title } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

import { GameIcon } from '@/components/app/GameIcon'
import { HealthSummary } from '@/components/app/HealthSummary'
import { LoadDemoButton } from '@/components/app/LoadDemoButton'
import { MyTasksCard } from '@/components/app/MyTasksCard'
import { OverviewActionPanels } from '@/components/app/OverviewActionPanels'
import { OverviewRefresh } from '@/components/app/OverviewRefresh'
import { auditSignature, auditsMayChange, scanSignature } from '@/components/app/overviewSignature'
import { Hint, PageHeader } from '@/components/app/PageHeader'
import { RuntimeStatus } from '@/components/app/RuntimeStatus'
import { VcsLocksCard } from '@/components/app/VcsLocksCard'
import { WorkingOnCard } from '@/components/app/WorkingOnCard'
import { notifyFirstPageRendered } from '@/desktop/bootSignals'
import { getAppPayload } from '@/lib/getAppPayload'
import { loadOverviewPageData, OVERVIEW_CLASSES as CLASSES } from '@/model/overviewPage'
import { getRuntimeStatus } from '@/runtime/state'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Overview' }

const CLASS_TITLE: Record<(typeof CLASSES)[number]['value'], string> = {
  asset: 'Content files such as models, images, audio and video',
  'engine-binary': "Files in a game engine's own binary formats",
  code: 'Source code files: counted, but not listed in Files',
}

export default async function OverviewPage() {
  const payload = await getAppPayload()
  // Taken before the counting: a scan that finishes while it runs then makes the page count again.
  const seen = scanSignature(getRuntimeStatus().sources)
  const { project, hasFolders, rows, audits, mine, overviewActions, engineHidden } = await loadOverviewPageData(payload)
  notifyFirstPageRendered()

  return (
    <>
      <OverviewRefresh seen={seen} audits={auditsMayChange(audits) ? { projectId: Number(project.id), seen: auditSignature(audits) } : undefined} />
      <PageHeader icon="home" title="Overview" hint="Your tasks, reviews, project health and indexed folders." />
      <WorkingOnCard />
      {mine ? <MyTasksCard buckets={mine} /> : null}
      <OverviewActionPanels data={overviewActions} hasFolders={hasFolders} />
      {rows.length && (!hasFolders || audits.length) ? <HealthSummary projectName={project.name} audits={audits} hasFolders={hasFolders} /> : null}
      <section aria-labelledby="overview-folders-h" style={{ marginTop: 20 }}>
        <Group gap="xs" mb="xs">
          <GameIcon name="source" size={20} />
          <Title order={2} size="h4" id="overview-folders-h">
            Folders
          </Title>
        </Group>
        {rows.length === 0 ? (
          <Group gap="sm" align="center" wrap="wrap">
            <Hint>
              No folders yet.{' '}
              <Link prefetch={false} className="gg-link" href="/sources">
                Add a folder
              </Link>{' '}
              to start.
            </Hint>
            <LoadDemoButton size="compact-xs" variant="default" testId="overview-load-demo" />
          </Group>
        ) : (
          <>
            <Table aria-label="Folder sources" data-testid="overview-table">
              <TableThead>
                <TableTr>
                  <TableTh scope="col">Source</TableTh>
                  <TableTh scope="col">Status</TableTh>
                  {CLASSES.map((c) => (
                    <TableTh key={c.value} scope="col" className="gg-num" title={CLASS_TITLE[c.value]}>
                      {c.label}
                    </TableTh>
                  ))}
                </TableTr>
              </TableThead>
              <TableTbody>
                {rows.map((r) => (
                  <TableTr key={r.id}>
                    <TableTd>
                      <Link prefetch={false} className="gg-link" href={`/files?c=${encodeURIComponent(`source:is:${r.id}`)}`}>
                        {r.name}
                      </Link>
                    </TableTd>
                    <TableTd>
                      <RuntimeStatus sourceId={r.id} />
                    </TableTd>
                    {r.counts.map((n, i) => (
                      <TableTd key={CLASSES[i].value} className="gg-num">
                        {n}
                      </TableTd>
                    ))}
                  </TableTr>
                ))}
              </TableTbody>
            </Table>
            {engineHidden > 0 ? (
              <Hint>
                <span data-testid="overview-engine-hidden" data-count={engineHidden}>
                  {engineHidden.toLocaleString('en-US')} engine file{engineHidden === 1 ? '' : 's'} (Godot .import and .uid, Unity .meta and Library) {engineHidden === 1 ? 'is' : 'are'} hidden from these numbers. Turn on Show engine files in Settings or Files to count them.
                </span>
              </Hint>
            ) : null}
          </>
        )}
      </section>
      {hasFolders ? <VcsLocksCard projectId={Number(project.id)} /> : null}
    </>
  )
}
