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
  /** Tags that belong to this project. */
  tags: number
}

export const NO_COUNTS: ProjectCounts = { assets: 0, versions: 0, folders: 0, tasks: 0, milestones: 0, labels: 0, connections: 0, tags: 0 }

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const joined = (parts: string[]) => (parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]!}`)

/** One thing that stops a delete: what it is, where to clear it (a page, or none when the app has no way to). */
export interface Blocker {
  key: string
  text: string
  /** What to do, or why nothing can be done yet. */
  help: string
  /** Where it is cleared. Absent when GameGrid has no way to move or delete it. */
  href?: string
  hrefLabel?: string
}

/**
 * The parts that stop a delete, in the order a person would clear them, each with where it is moved or removed. The
 * app can delete tasks, milestones and labels, move a task to another project, give a folder source another project
 * and disconnect GitHub; it has no way yet to move or delete an asset or a project tag, and says so instead of
 * sending anyone nowhere. Versions follow their asset, so they only inform. These pages show the project in use.
 */
export function blockerDetails(c: ProjectCounts): Blocker[] {
  const out: Blocker[] = []
  if (c.tasks) out.push({ key: 'tasks', text: plural(c.tasks, 'task'), help: 'Delete them, or move each to another project from its page.', href: '/tasks', hrefLabel: 'Tasks' })
  if (c.milestones) out.push({ key: 'milestones', text: plural(c.milestones, 'milestone'), help: 'Delete them in Settings, Tasks.', href: '/settings#h-tasks', hrefLabel: 'Settings, Tasks' })
  if (c.labels) out.push({ key: 'labels', text: plural(c.labels, 'label'), help: 'Delete them in Settings, Tasks.', href: '/settings#h-tasks', hrefLabel: 'Settings, Tasks' })
  if (c.assets)
    out.push({ key: 'assets', text: plural(c.assets, 'asset') + (c.versions ? ` (${plural(c.versions, 'version')})` : ''), help: 'GameGrid cannot move or delete assets yet, so this project cannot be deleted yet.' })
  if (c.folders) out.push({ key: 'folders', text: plural(c.folders, 'folder source'), help: 'Choose another project for each folder (your folders on disk are not touched).', href: '/sources', hrefLabel: 'Sources' })
  if (c.connections) out.push({ key: 'connections', text: 'a GitHub connection', help: 'Disconnect GitHub for this project.', href: '/settings#h-gh', hrefLabel: 'Settings, Connections, GitHub' })
  if (c.tags) out.push({ key: 'tags', text: plural(c.tags, 'project tag'), help: 'GameGrid cannot move or delete tags yet, so this project cannot be deleted yet.' })
  return out
}

/** The parts that stop a delete, as words. */
export function blockers(c: ProjectCounts): string[] {
  return blockerDetails(c).map((b) => b.text)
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
  const stuck = blockerDetails(c).filter((b) => !b.href)
  const tail = stuck.length ? ` GameGrid cannot move or delete ${joined(stuck.map((b) => b.text.replace(/^\d+ /, '').replace(/ \(.*\)$/, '')))} yet.` : ' Delete or move them first.'
  return `It still has ${joined(parts)}.${tail} GameGrid never deletes them for you, and never touches your folders on disk.`
}

/** True when nothing in GameGrid belongs to the project. */
export function isEmptyProject(c: ProjectCounts): boolean {
  return (Object.keys(NO_COUNTS) as (keyof ProjectCounts)[]).every((k) => c[k] === 0)
}

/** Summaries of what "Really Delete?" removes or unassigns for a project confirmation panel. */
export function deleteImpactSummary(c: ProjectCounts): string[] {
  const items: string[] = []
  if (c.assets) items.push(`${plural(c.assets, 'asset')}${c.versions ? ` (${plural(c.versions, 'version')})` : ''}`)
  if (c.tasks) items.push(plural(c.tasks, 'task'))
  if (c.milestones) items.push(plural(c.milestones, 'milestone'))
  if (c.labels) items.push(plural(c.labels, 'label'))
  if (c.tags) items.push(plural(c.tags, 'project tag'))
  if (c.connections) items.push('GitHub connection (local link & mirror rows only)')
  if (c.folders) items.push(`${plural(c.folders, 'folder source')} moved to Unassigned`)
  return items
}

export const PROJECTS_CHANGED = 'gg-projects-changed'
export type ProjectsChangeSource = 'sidebar' | 'settings'

/** Tells the sidebar selector and Settings project list that projects or the active project changed. */
export function announceProjectsChange(source?: ProjectsChangeSource): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<{ source?: ProjectsChangeSource }>(PROJECTS_CHANGED, { detail: { source } }))
  }
}

/** Subscribes to project list/selection changes; returns an unsubscribe callback. */
export function onProjectsChange(handler: (source?: ProjectsChangeSource) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const listener = (e: Event) => handler((e as CustomEvent<{ source?: ProjectsChangeSource }>).detail?.source)
  window.addEventListener(PROJECTS_CHANGED, listener)
  return () => window.removeEventListener(PROJECTS_CHANGED, listener)
}

/** Syncs the selected project id into client preferences across sidebar, Settings, and Setup Wizard. */
export function syncProjectSelection(
  id: number,
  prefs: { syncCurrentProject?: (projectId: number) => void; set: (key: 'currentProject', value: never) => void },
): void {
  if (prefs.syncCurrentProject) prefs.syncCurrentProject(id)
  else prefs.set('currentProject', id as never)
}

/** The name rules shared by creating and renaming. null: the name is fine. */
export function projectNameProblem(raw: string, others: readonly string[]): string | null {
  const n = raw.trim()
  if (!n) return 'Give the project a name.'
  if (n.length > 100) return 'Use at most 100 characters for the name.'
  if (others.some((o) => o.trim().toLowerCase() === n.toLowerCase())) return 'A project with that name already exists.'
  return null
}
