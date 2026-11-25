/**
 * Which schema applies to a project (docs/contracts/naming-and-audits.md §4). A valid
 * .gamegrid/naming.json in one of the project's folder sources wins (the first source by id that
 * has one); otherwise the schema stored in `projects.settings.naming`. Server only.
 */
import type { Payload } from 'payload'

import { toStorageSource } from '../model/folderSources'
import { localAdapter, type StorageAdapter } from '../storage'
import { readRepoNaming } from '../storage/projectConfig'
import { emptySchema, parseNamingSchema, type NamingSchema } from './schema'

export interface ActiveSchema {
  active: NamingSchema
  source: 'repo' | 'app'
  appSchema: NamingSchema
  /** A repo file exists but cannot be used. */
  repoError?: string
  /** The stored schema is not valid (it can be written through Payload's REST API); it is ignored. */
  appError?: string
}

export class ProjectNotFoundError extends Error {
  constructor() {
    super('no such project')
    this.name = 'ProjectNotFoundError'
  }
}

export async function findProject(payload: Payload, projectId: string | number) {
  if (!/^\d{1,15}$/.test(String(projectId))) throw new ProjectNotFoundError()
  const doc = await payload.findByID({ collection: 'projects', id: Number(projectId), depth: 0, disableErrors: true })
  if (!doc) throw new ProjectNotFoundError()
  return doc
}

/** The project's folder sources, oldest first. */
export async function projectSources(payload: Payload, projectId: string | number) {
  return (await payload.find({ collection: 'folder-sources', where: { project: { equals: Number(projectId) } }, sort: 'id', limit: 0, pagination: false, depth: 0 })).docs
}

export async function getActiveSchema(payload: Payload, projectId: string | number, adapter: StorageAdapter = localAdapter): Promise<ActiveSchema> {
  const project = await findProject(payload, projectId)
  const stored = (project.settings as { naming?: unknown } | null | undefined)?.naming
  let appSchema = emptySchema()
  let appError: string | undefined
  if (stored != null) {
    const parsed = parseNamingSchema(stored)
    if (parsed.ok) appSchema = parsed.schema
    else appError = `the saved schema is not valid: ${parsed.issues[0]?.path} ${parsed.issues[0]?.message}`
  }

  let repoError: string | undefined
  for (const doc of await projectSources(payload, projectId)) {
    let found
    try {
      const root = await adapter.mount(toStorageSource(doc))
      try {
        found = await readRepoNaming(root)
      } finally {
        await root.unmount()
      }
    } catch {
      continue // an unavailable or misconfigured folder has no say
    }
    if (found.status === 'absent') continue
    if (found.status === 'invalid') {
      repoError ??= found.error
      continue
    }
    const parsed = parseNamingSchema(found.json)
    if (parsed.ok) return { active: parsed.schema, source: 'repo', appSchema, ...(appError ? { appError } : {}) }
    const first = parsed.issues[0]
    repoError ??= `.gamegrid/naming.json is not a valid schema: ${first?.path || '(top level)'}: ${first?.message}`.slice(0, 500)
  }
  return { active: appSchema, source: 'app', appSchema, ...(repoError ? { repoError } : {}), ...(appError ? { appError } : {}) }
}
