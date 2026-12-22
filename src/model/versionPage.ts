/**
 * Parallelized read-model for `/versions/[id]`.
 * Collapses the page's sequential `await` rounds into 3 parallel stages.
 */
import type { Payload } from 'payload'

import { getPublishState, publishHistory, reviewHistory } from '@/model'
import { fieldDefsFor, loadNotes, loadTaskData } from '@/model/pageHelpers'
import { requiredIdOf } from '@/model/relationIds'
import { loadVersionPreview, type VersionPreviewFileDoc } from '@/model/versionPreview'
import { taskSettings } from '@/tasks/actions'

export async function loadVersionPageData(payload: Payload, id: number) {
  // Stage 1: fetch the version itself.
  const version = await payload.findByID({ collection: 'versions', id, depth: 1 }).catch(() => null)
  if (!version) return null

  const fileIds = (version.files ?? []).map(requiredIdOf)

  // Stage 2: fan out all version-scoped queries in parallel.
  const [notes, defs, tasks, files, reviews, pubs, states] = await Promise.all([
    loadNotes(payload, 'versions', id),
    fieldDefsFor(payload, 'versions'),
    loadTaskData(payload, { versionId: id }),
    fileIds.length
      ? payload.find({ collection: 'files', where: { id: { in: fileIds } }, limit: 0, pagination: false, depth: 0 })
      : Promise.resolve({ docs: [] }),
    reviewHistory(payload, id),
    publishHistory(payload, id),
    getPublishState(payload, fileIds),
  ])

  // Stage 3: preview assembly + task-project settings + GitHub connection presence in parallel.
  const [preview, projectOfTasks, connCount] = await Promise.all([
    loadVersionPreview(payload, version, {
      files: files.docs as VersionPreviewFileDoc[],
      projectId: tasks.projectId,
    }),
    payload.findByID({ collection: 'projects', id: tasks.projectId, depth: 0 }).catch(() => null),
    payload.count({ collection: 'task-connections' as never, where: { project: { equals: tasks.projectId } } as never }),
  ])

  const cf =
    version.customFields && typeof version.customFields === 'object' && !Array.isArray(version.customFields)
      ? (version.customFields as Record<string, unknown>)
      : {}
  const asset = typeof version.asset === 'object' && version.asset ? version.asset.name : `Asset ${requiredIdOf(version.asset)}`

  return {
    version,
    cf,
    asset,
    status: version.reviewStatus ?? 'pending',
    notes,
    defs,
    tasks,
    files: files.docs,
    reviews,
    pubs,
    states,
    preview,
    createTaskDefault: taskSettings(projectOfTasks).reviewToTask,
    onGithub: connCount.totalDocs > 0,
  }
}
