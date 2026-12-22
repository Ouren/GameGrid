/**
 * Server read-model for the Overview page (`src/app/(frontend)/page.tsx`).
 * Keeps `engineFiles`, `tasks/query`, `audits/list`, and `overviewSummary` behind lazy dynamic
 * `import()` calls gated on the exact same presence checks to preserve fast cold startup (`bench:startup`).
 */
import type { Payload } from 'payload'

import { localDay } from '@/components/app/tasksView'
import { getRequestProfile, getRequestProject } from '@/runtime/workspaceContext'

export const OVERVIEW_CLASSES = [
  { value: 'asset', label: 'Assets' },
  { value: 'engine-binary', label: 'Engine files' },
  { value: 'code', label: 'Code (excluded)' },
] as const

const EMPTY_MY_TASKS = {
  open: { count: 0, tasks: [] },
  dueSoon: { count: 0, tasks: [] },
  overdue: { count: 0, tasks: [] },
  blocked: { count: 0, tasks: [] },
}

export async function loadOverviewPageData(payload: Payload) {
  const client = (
    payload.db as unknown as { client?: { execute?: (sql: string) => Promise<{ rows: Record<string, unknown>[] }> } }
  ).client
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
          ? OVERVIEW_CLASSES.map((c) => countMap.get(`${sid}:${c.value}`) ?? 0)
          : await Promise.all(
              OVERVIEW_CLASSES.map(async (c) => {
                const r = await payload.count({
                  collection: 'files',
                  where: { and: [{ sourceId: { equals: sid } }, { status: { equals: 'present' } }, { class: { equals: c.value } }] },
                })
                return r.totalDocs
              }),
            )
        const hiddenByClass = classifier?.any && engineFilesMod ? await engineFilesMod.engineHiddenCounts(payload, sid, { classifier, protectedIds }) : {}
        return {
          id: sid,
          name: s.name,
          counts: counts.map((n, i) => n - (hiddenByClass[OVERVIEW_CLASSES[i].value] ?? 0)),
          hidden: Object.values(hiddenByClass).reduce((a, b) => a + b, 0),
        }
      }),
    ),
    hasFolders ? import('@/audits/list').then((m) => m.listAudits(payload, project.id)).catch(() => []) : Promise.resolve([]),
    hasAnyVersions || hasAnyPlaylists
      ? import('@/model/overviewSummary')
          .then((m) => m.loadOverviewActions(payload, project.id, { hasVersions: hasAnyVersions, hasPlaylists: hasAnyPlaylists }))
          .catch(() => ({ needsReview: [], playlists: [] }))
      : Promise.resolve({ needsReview: [], playlists: [] }),
  ])

  const engineHidden = rows.reduce((a, r) => a + r.hidden, 0)
  return {
    project,
    hasFolders,
    rows,
    audits,
    mine,
    overviewActions,
    engineHidden,
  }
}
