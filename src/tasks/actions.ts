/**
 * Task actions that span collections (contract §2-3): the per-project tasks settings, review-to-task,
 * the tasks linked to an approved version, and moving a task on the board. Server only.
 */
import type { Payload, PayloadRequest } from 'payload'
import { ValidationError } from 'payload'

import { updateProjectSetting } from '@/storage'

import { TASK_LIMITS, isTaskPriority, isTaskStatus } from './constants'
import { docFromPlainText, idOf, idsOf } from './validate'

type Doc = Record<string, unknown>

// ---- settings --------------------------------------------------------------------------------------

export interface TaskSettings {
  /** "Create a task for these changes" is ticked by default on a change into needs-changes. */
  reviewToTask: boolean
}

const plainObject = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** `projects.settings.tasks`, with defaults for anything unset. */
export function taskSettings(project: { settings?: unknown } | null | undefined): TaskSettings {
  const tasks = plainObject(plainObject(project?.settings).tasks)
  return { reviewToTask: tasks.reviewToTask !== false }
}

/** Saves the review-to-task default; naming and audits settings are kept. */
export async function setTaskSettings(payload: Payload, projectId: number, patch: Partial<TaskSettings>): Promise<TaskSettings> {
  const tasks = await updateProjectSetting(payload, projectId, 'tasks', (current: unknown) => ({
    ...plainObject(current),
    ...(typeof patch.reviewToTask === 'boolean' ? { reviewToTask: patch.reviewToTask } : {}),
  }))
  return taskSettings({ settings: { tasks } })
}

// ---- review-to-task ----------------------------------------------------------------------------------

const withProfile = (req: PayloadRequest, profileId: number | null | undefined) => {
  const ctx = ((req as { context?: Record<string, unknown> }).context ??= {})
  if (profileId != null) ctx.ggProfileId = Number(profileId)
  return req
}

/**
 * Creates the task for a "needs changes" review, inside the review's transaction (`req`): title
 * "Changes: <asset> v<n>", the note as one paragraph per line, linked to the version and its asset,
 * assigned to the version's last publisher if there is one. Returns the new task's id.
 */
export async function createReviewTask(
  payload: Payload,
  req: PayloadRequest,
  input: { version: Doc; note: string; profileId?: number | string | null },
): Promise<number> {
  const versionId = idOf(input.version)
  const assetId = idOf(input.version.asset)
  if (versionId === null || assetId === null) throw new Error('review task: the version has no asset')
  const asset = await payload.findByID({ collection: 'assets', id: assetId, depth: 0, req })
  const lastPublish = (
    await payload.find({ collection: 'publishes', where: { version: { equals: versionId } }, sort: '-publishedAt', limit: 1, depth: 0, req })
  ).docs[0]
  // Not a deleted one: nobody is assigned then.
  const published = idOf(lastPublish?.profile)
  const publisher = published !== null && (await payload.count({ collection: 'profiles', where: { and: [{ id: { equals: published } }, { deletedAt: { exists: false } }] }, req })).totalDocs ? published : null
  const title = `Changes: ${String(asset.name)} v${String(input.version.number ?? '')}`.slice(0, TASK_LIMITS.titleMax)
  const note = input.note.trim()
  const task = await payload.create({
    collection: 'tasks',
    data: {
      project: idOf(asset.project),
      title,
      status: 'todo',
      asset: assetId,
      version: versionId,
      ...(note ? { description: docFromPlainText(note) } : {}),
      ...(publisher !== null ? { assignees: [publisher] } : {}),
    } as never,
    req: withProfile(req, input.profileId != null ? Number(input.profileId) : null),
    depth: 0,
  })
  return Number(task.id)
}

/** Open (not done) tasks linked to a version: what the UI offers to mark done on approval. Never closed here. */
export async function openTasksForVersion(payload: Payload, versionId: number, req?: PayloadRequest): Promise<number[]> {
  const res = await payload.find({
    collection: 'tasks',
    where: { and: [{ version: { equals: versionId } }, { status: { not_in: ['done', 'cancelled'] } }] },
    limit: 0,
    pagination: false,
    depth: 0,
    select: {} as never,
    sort: 'id',
    req,
  })
  return (res.docs as unknown as { id: number }[]).map((d) => Number(d.id))
}

// ---- moving a task (the board) -------------------------------------------------------------------------

export const MOVE_FIELDS = ['status', 'assignee', 'milestone', 'priority'] as const
export type MoveField = (typeof MOVE_FIELDS)[number]

export class MoveError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly current?: Doc,
  ) {
    super(message)
    this.name = 'MoveError'
  }
}

export interface MoveInput {
  field: MoveField
  /** For assignee: the column the card left (a profile id, or null for "Unassigned"). */
  from?: number | null
  /** The column the card arrived in. null clears a milestone or means "Unassigned". */
  value: string | number | null
  /** The task's updatedAt as the board saw it. A different one means someone else changed it: 409. */
  expectedUpdatedAt?: string
}

const posId = (v: unknown): number | null => (v === null ? null : typeof v === 'number' || (typeof v === 'string' && /^\d{1,15}$/.test(v)) ? idOf(v) : NaN)

/** Parses an untrusted /move body. Throws MoveError(400). */
export function parseMove(body: unknown): MoveInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new MoveError('expected JSON like { "field": "status", "value": "done" }', 400)
  const b = body as Record<string, unknown>
  if (!(MOVE_FIELDS as readonly string[]).includes(b.field as string)) throw new MoveError('field must be status, assignee, milestone or priority', 400)
  const field = b.field as MoveField
  if (b.expectedUpdatedAt !== undefined && typeof b.expectedUpdatedAt !== 'string') throw new MoveError('expectedUpdatedAt must be text', 400)
  const out: MoveInput = { field, value: null, ...(typeof b.expectedUpdatedAt === 'string' ? { expectedUpdatedAt: b.expectedUpdatedAt } : {}) }
  if (field === 'status' || field === 'priority') {
    if (!(field === 'status' ? isTaskStatus(b.value) : isTaskPriority(b.value))) throw new MoveError(`not a valid ${field}`, 400)
    out.value = b.value as string
  } else {
    const v = b.value === undefined ? undefined : posId(b.value)
    if (v === undefined || Number.isNaN(v)) throw new MoveError(`value must be an id or null`, 400)
    out.value = v
    if (field === 'assignee') {
      const f = b.from === undefined ? null : posId(b.from)
      if (Number.isNaN(f)) throw new MoveError('from must be an id or null', 400)
      out.from = f
    }
  }
  return out
}

/**
 * Applies a board move through the normal update, so validation and the change log run. Assignee
 * moves replace `from` with `value` and keep the other assignees.
 */
export async function moveTask(payload: Payload, taskId: number, move: MoveInput, profileId: number | null): Promise<Doc> {
  let task: Doc
  try {
    task = (await payload.findByID({ collection: 'tasks', id: taskId, depth: 0 })) as unknown as Doc
  } catch {
    throw new MoveError('no such task', 404)
  }
  if (move.expectedUpdatedAt && move.expectedUpdatedAt !== task.updatedAt) throw new MoveError('the task was changed meanwhile', 409, task)
  let data: Doc
  if (move.field === 'assignee') {
    const list = idsOf(task.assignees).filter((id) => id !== move.from)
    if (move.value !== null && !list.includes(move.value as number)) list.push(move.value as number)
    data = { assignees: list }
  } else data = { [move.field]: move.value }
  try {
    // The change log reads the author from req.context.ggProfileId (src/tasks/events.ts).
    const context = profileId !== null ? { ggProfileId: profileId } : {}
    return (await payload.update({ collection: 'tasks', id: taskId, data: data as never, depth: 0, context })) as unknown as Doc
  } catch (e) {
    if (e instanceof ValidationError) throw new MoveError(e.data?.errors?.[0]?.message ?? 'not a valid move', 400)
    throw e
  }
}
