import type { CollectionBeforeDeleteHook, CollectionBeforeValidateHook, CollectionConfig } from 'payload'
import { ValidationError } from 'payload'

const projectsCustomFieldsHook: CollectionBeforeValidateHook = async (args) => {
  const { customFieldsHook } = await import('../model/customFields')
  return customFieldsHook('projects')(args)
}

/**
 * A project with tasks, milestones, labels, assets, folder sources, a GitHub connection or a project tag is not
 * deleted: nothing cascades. For the first three the database would refuse with an error nobody can read; for the
 * rest it would set their project to nothing and orphan them (an asset or a folder with no project is in no list).
 */
const refuseWhileTracked: CollectionBeforeDeleteHook = async ({ id, req }) => {
  const left: string[] = []
  for (const [collection, one, many] of [
    ['tasks', 'task', 'tasks'],
    ['milestones', 'milestone', 'milestones'],
    ['task-labels', 'label', 'labels'],
    ['assets', 'asset', 'assets'],
    ['folder-sources', 'folder source', 'folder sources'],
    ['task-connections', 'GitHub connection', 'GitHub connections'],
    ['tags', 'project tag', 'project tags'],
  ] as const) {
    const { totalDocs } = await req.payload.count({ collection, where: { project: { equals: id } }, req })
    if (totalDocs) left.push(`${totalDocs} ${totalDocs === 1 ? one : many}`)
  }
  if (left.length) {
    const message = `This project still has ${left.join(', ')}. Delete or move them first.`
    const error = new ValidationError({ collection: 'projects', errors: [{ path: 'id', message }] })
    error.message = message
    throw error
  }
}

/**
 * A project: the top-level container for folder sources, assets and tasks (docs/context.md §4).
 * v1 is single-user with no login, so access is open; the server binds to 127.0.0.1 only.
 */
export const Projects: CollectionConfig = {
  slug: 'projects',
  admin: { useAsTitle: 'name' },
  access: {
    read: () => true,
    create: () => true,
    update: () => true,
    delete: () => true,
  },
  hooks: { beforeValidate: [projectsCustomFieldsHook], beforeDelete: [refuseWhileTracked] },
  fields: [
    { name: 'name', type: 'text', required: true },
    { name: 'description', type: 'text' },
    { name: 'settings', type: 'json' },
    { name: 'customFields', type: 'json' },
    /** Default tracker connection id used when creating new tasks online (optional; cleared on disconnect). */
    { name: 'defaultConnection', type: 'number', min: 1 },
    /** Default repository/container fullName on defaultConnection (e.g. 'owner/repo'). */
    { name: 'defaultRepo', type: 'text' },
  ],
}
