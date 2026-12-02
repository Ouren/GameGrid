/**
 * What belongs to a project, in words: the counts shown beside each project in Settings > Local projects, and what has
 * to be moved or removed before a project can be deleted. Pure.
 */
export interface ProjectCounts {
  assets: number
  versions: number
  folders: number
  tasks: number
  milestones: number
  labels: number
  /** A GitHub connection (0 or 1). */
  connections: number
}

export const NO_COUNTS: ProjectCounts = { assets: 0, versions: 0, folders: 0, tasks: 0, milestones: 0, labels: 0, connections: 0 }

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const joined = (parts: string[]) => (parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]!}`)

/** The parts that stop a delete, in the order a person would clear them. Versions follow their asset, so they only inform. */
export function blockers(c: ProjectCounts): string[] {
  const out: string[] = []
  if (c.tasks) out.push(plural(c.tasks, 'task'))
  if (c.milestones) out.push(plural(c.milestones, 'milestone'))
  if (c.labels) out.push(plural(c.labels, 'label'))
  if (c.assets) out.push(plural(c.assets, 'asset') + (c.versions ? ` (${plural(c.versions, 'version')})` : ''))
  if (c.folders) out.push(plural(c.folders, 'folder source'))
  if (c.connections) out.push('a GitHub connection')
  return out
}

/** "3 assets, 2 folder sources and 5 tasks.", or "Nothing in it yet." */
export function contentsText(c: ProjectCounts): string {
  const parts = blockers(c)
  return parts.length ? `${joined(parts)}.` : 'Nothing in it yet.'
}

/** The line shown when a project cannot be deleted yet, with what to do first. */
export function cannotDeleteText(c: ProjectCounts): string | null {
  const parts = blockers(c)
  if (!parts.length) return null
  return `It still has ${joined(parts)}. Delete or move them first: GameGrid never deletes them for you, and never touches your folders on disk.`
}

/** The name rules shared by creating and renaming. null: the name is fine. */
export function projectNameProblem(raw: string, others: readonly string[]): string | null {
  const n = raw.trim()
  if (!n) return 'Give the project a name.'
  if (n.length > 100) return 'Use at most 100 characters for the name.'
  if (others.some((o) => o.trim().toLowerCase() === n.toLowerCase())) return 'A project with that name already exists.'
  return null
}
