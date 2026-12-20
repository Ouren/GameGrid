/**
 * Consolidated project onboarding model (`src/model/projectOnboarding.ts`).
 * Single server-side seam for creating or updating a project (name + description in one write)
 * and attaching initial folder sources without double-writing. Never touches `fs`.
 */
import type { Payload } from 'payload'

export interface OnboardFolderInput {
  name: string
  path: string
}

export interface OnboardFolderRow {
  id: number | string
  name: string
}

export interface OnboardProjectInput {
  mode: 'create' | 'update'
  projectId?: number
  name: string
  description?: string
  os?: string
  folders?: readonly OnboardFolderInput[]
}

export type OnboardProjectResult =
  | {
      ok: true
      id: number
      name: string
      description: string
      folders: OnboardFolderRow[]
      folderErrors: string[]
    }
  | { ok: false; error: string }

function validateProjectFields(name: string, description: string): string | null {
  if (!name) return 'Give the project a name.'
  if (name.length > 100) return 'Use at most 100 characters for the name.'
  if (description.length > 500) return 'Use at most 500 characters for the description.'
  return null
}

/** Creates or updates a project in a single DB write, then attaches any staged folder sources. */
export async function onboardProjectModel(
  payload: Payload,
  input: OnboardProjectInput,
): Promise<OnboardProjectResult> {
  const name = String(input.name ?? '').trim()
  const description = String(input.description ?? '').trim()
  const fieldError = validateProjectFields(name, description)
  if (fieldError) return { ok: false, error: fieldError }

  let projectId: number
  if (input.mode === 'create') {
    try {
      const dup = await payload.count({ collection: 'projects', where: { name: { equals: name } } })
      if (dup.totalDocs > 0) return { ok: false, error: 'A project with that name already exists.' }
      const created = await payload.create({
        collection: 'projects',
        data: { name, ...(description ? { description } : {}) },
        depth: 0,
      })
      projectId = Number(created.id)
    } catch {
      return { ok: false, error: 'Could not create the project.' }
    }
  } else {
    const id = input.projectId
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) {
      return { ok: false, error: 'That project does not exist.' }
    }
    try {
      const dup = await payload.count({
        collection: 'projects',
        where: { and: [{ name: { equals: name } }, { id: { not_equals: id } }] },
      })
      if (dup.totalDocs > 0) return { ok: false, error: 'A project with that name already exists.' }
      await payload.update({
        collection: 'projects',
        id,
        data: { name, description },
        depth: 0,
      })
      projectId = id
    } catch {
      return { ok: false, error: 'Could not update the project.' }
    }
  }

  const folders: OnboardFolderRow[] = []
  const folderErrors: string[] = []
  const osKey = (input.os || process.platform).trim() || process.platform
  for (const f of input.folders ?? []) {
    const fn = String(f.name ?? '').trim()
    const fp = String(f.path ?? '').trim()
    if (!fn || !fp) {
      folderErrors.push('Enter both a folder name and path.')
      continue
    }
    try {
      const doc = await payload.create({
        collection: 'folder-sources',
        data: {
          name: fn,
          mappings: { [osKey]: fp },
          project: projectId,
        } as never,
        depth: 0,
      })
      folders.push({ id: doc.id, name: String((doc as { name?: unknown }).name ?? fn) })
    } catch (err) {
      const msg = err instanceof Error ? err.message : ''
      folderErrors.push(msg ? `Could not add folder “${fn}”: ${msg}` : `Could not add folder “${fn}”.`)
    }
  }

  return { ok: true, id: projectId, name, description, folders, folderErrors }
}
