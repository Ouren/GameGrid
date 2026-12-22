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
import { localDay } from '@/components/app/tasksView'
import { getRequestProfile, getRequestProject } from '@/runtime/workspaceContext'
import { notifyFirstPageRendered } from '@/desktop/bootSignals'
import { getAppPayload } from '@/lib/getAppPayload'
import { getRuntimeStatus } from '@/runtime/state'

const EMPTY_MY_TASKS = {
  open: { count: 0, tasks: [] },
  dueSoon: { count: 0, tasks: [] },
  overdue: { count: 0, tasks: [] },
  blocked: { count: 0, tasks: [] },
}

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
  const payload = await getAppPayload()
  // Taken before the counting: a scan that finishes while it runs then makes the page count again.
  const seen = scanSignature(getRuntimeStatus().sources)
  const client = (payload.db as unknown as { client?: { execute?: (sql: string) => Promise<{ rows: Record<string, unknown>[] }> } }).client
  const [sources, profileCtx, project, exists] = await Promise.all([
    payload.find({ collection: 'folder-sources', limit: 0, pagination: false, depth: 0 }),
    getRequestProfile(payload).catch(() => null),
    getRequestProject(payload),
    client?.execute
      ? client
          .execute(
            'SELECT EXISTS(SELECT 1 FROM tasks) AS has_tasks, EXISTS(SELECT 1 FROM versions) AS has_versions, EXISTS(SELECT 1 FROM playlists) AS has_playlists',
          )
          .then((r) => {
            const row = r.rows[0] as Record<string, unknown> | undefined
            return {
              hasTasks: Boolean(Number(row?.has_tasks ?? 1)),
              hasVersions: Boolean(Number(row?.has_versions ?? 1)),
              hasPlaylists: Boolean(Number(row?.has_playlists ?? 1)),
            }
          })
          .catch(() => null)
      : Promise.resolve(null),
  ])
  // Files an engine writes by itself (.import, .uid, Unity .meta ...) are left out of the counts unless
  // the profile shows them; they stay indexed.
  const showEngine = profileCtx?.prefs.fileBrowser.showEngineFiles ?? false
  const hasFolders = sources.docs.some((s) => {
    const p = s.project
    const pid = typeof p === 'object' && p !== null ? p.id : p
    return Number(pid) === Number(project.id)
  })
  const engineFilesPromise = !showEngine && sources.docs.length > 0 ? import('@/model/engineFiles') : null
  const hasAnyVersions = exists ? exists.hasVersions : true
  const hasAnyPlaylists = exists ? exists.hasPlaylists : true
  const [classifier, fileCountRes, mine, engineFilesMod] = await Promise.all([
    engineFilesPromise ? engineFilesPromise.then((m) => m.loadEngineClassifier(payload)) : Promise.resolve(null),
    client?.execute && sources.docs.length > 0
      ? client.execute(`SELECT source_id, class, COUNT(*) AS n FROM files WHERE status = 'present' GROUP BY source_id, class`)
      : Promise.resolve(null),
    profileCtx
      ? (exists && !exists.hasTasks
          ? Promise.resolve(EMPTY_MY_TASKS)
          : import('@/tasks/query').then((m) => m.myTasks(payload, Number(profileCtx.profile.id), localDay()))
        ).catch(() => null)
      : Promise.resolve(null),
    engineFilesPromise ?? Promise.resolve(null),
  ])
  // Single grouped query for present file counts per (source_id, class) instead of 3*N count queries.
  const countMap = new Map<string, number>()
  if (fileCountRes) {
    for (const row of fileCountRes.rows) {
      countMap.set(`${String(row.source_id)}:${String(row.class)}`, Number(row.n ?? 0))
    }
  }
  const protectedIds = classifier?.any && engineFilesMod ? await engineFilesMod.loadProtectedFileIds(payload) : undefined
  const [rows, audits, overviewActions] = await Promise.all([
    Promise.all(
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
        const hiddenByClass = classifier?.any && engineFilesMod ? await engineFilesMod.engineHiddenCounts(payload, sid, { classifier, protectedIds }) : {}
        return { id: sid, name: s.name, counts: counts.map((n, i) => n - (hiddenByClass[CLASSES[i].value] ?? 0)), hidden: Object.values(hiddenByClass).reduce((a, b) => a + b, 0) }
      }),
    ),
    // The summary never stops the overview from showing.
    hasFolders ? import('@/audits/list').then((m) => m.listAudits(payload, project.id)).catch(() => []) : Promise.resolve([]),
    hasAnyVersions || hasAnyPlaylists
      ? import('@/model/overviewSummary')
          .then((m) => m.loadOverviewActions(payload, project.id, { hasVersions: hasAnyVersions, hasPlaylists: hasAnyPlaylists }))
          .catch(() => ({ needsReview: [], playlists: [] }))
      : Promise.resolve({ needsReview: [], playlists: [] }),
  ])
  const engineHidden = rows.reduce((a, r) => a + r.hidden, 0)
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
      <VcsLocksCard projectId={Number(project.id)} />
    </>
  )
}
