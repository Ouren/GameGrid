import type { CollectionBeforeDeleteHook, CollectionConfig } from 'payload'
import { ValidationError } from 'payload'

import { customFieldsHook } from '../model/customFields'

/**
 * A project with tasks, milestones or labels is not deleted: nothing cascades, and the database
 * would refuse anyway with an error nobody can read.
 */
const refuseWhileTracked: CollectionBeforeDeleteHook = async ({ id, req }) => {
  const left: string[] = []
  for (const [collection, one, many] of [
    ['tasks', 'task', 'tasks'],
    ['milestones', 'milestone', 'milestones'],
    ['task-labels', 'label', 'labels'],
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
  hooks: { beforeValidate: [customFieldsHook('projects')], beforeDelete: [refuseWhileTracked] },
  fields: [
    { name: 'name', type: 'text', required: true },
    { name: 'description', type: 'text' },
    { name: 'settings', type: 'json' },
    { name: 'customFields', type: 'json' },
  ],
}
