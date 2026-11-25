/**
 * A folder source moved to another project (or out of every project). Its files are checked again
 * under the new project's naming schema, both projects' audit results are marked stale, and the
 * cheap audits each project runs after a scan are run again. Server only.
 */
import type { Payload } from 'payload'

import { getJobQueue } from '../jobs'
import { writesSettled } from '../lib/singleWriter'
import { announceNaming, namingPass } from '../naming/pass'
import { markRunsStale, startAfterScanAudits } from './run'

const G = globalThis as unknown as { __ggProjectMoves?: Promise<unknown>; __ggProjectMoveRuns?: number }

/** A project may be gone: deleting it is one way a source loses it. */
async function existing(payload: Payload, projects: string[]): Promise<string[]> {
  const out: string[] = []
  for (const project of projects) {
    if ((await payload.count({ collection: 'projects', where: { id: { equals: Number(project) } } })).totalDocs) out.push(project)
  }
  return out
}

async function apply(payload: Payload, sourceId: string, projects: string[]): Promise<void> {
  for (const project of await existing(payload, projects)) await markRunsStale(payload, project)
  // The whole source, as a background job. Unassigned, it ends up with no results and no tags.
  const run = (G.__ggProjectMoveRuns = (G.__ggProjectMoveRuns ?? 0) + 1)
  await getJobQueue().enqueue('audit', { key: `naming:${sourceId}:move:${run}`, priority: 2 }, async ({ signal }) =>
    announceNaming(sourceId, await namingPass(payload, sourceId, { signal })),
  ).promise
  for (const project of await existing(payload, projects)) await startAfterScanAudits(payload, project)
}

/**
 * Called from the folder-sources change hook, which runs inside the saving transaction: the work
 * starts once that has finished, and the save does not wait for it. Moves are applied in order.
 */
export function scheduleProjectMove(payload: Payload, sourceId: string | number, projects: (string | number)[]): void {
  const ids = [...new Set(projects.map(String))]
  G.__ggProjectMoves = (G.__ggProjectMoves ?? Promise.resolve())
    .then(async () => {
      await writesSettled((payload.db as unknown as { client?: unknown }).client)
      await apply(payload, String(sourceId), ids)
    })
    .catch((e) => console.error('[audits] applying a project change failed:', e instanceof Error ? e.name : 'unknown error'))
}

/** Resolves once every move saved so far has been applied. For tests. */
export async function projectMovesSettled(): Promise<void> {
  await G.__ggProjectMoves
}
