/**
 * What deleting a local profile means, in words, counted from the data. Pure. A delete marks the profile and keeps
 * its name for history (notes, reviews, the tasks' change log); it clears the profile's own settings, recent items and
 * saved views, takes it off tasks, and removes its GitHub match with nothing left to send about it.
 */
export interface ProfileFacts {
  /** Tasks it is assigned to. */
  tasks: number
  notes: number
  reviews: number
  publishes: number
  taskEvents: number
  /** Saved views kept in its own settings. */
  savedViews: number
  /** GitHub users it is matched to, across the project connections. */
  matches: number
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const joined = (parts: string[]) => (parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]!}`)

/** What it is used by: "is assigned to 4 tasks, wrote 7 notes and has 2 saved views". Empty when nothing. */
export function usedByText(f: ProfileFacts): string {
  const parts: string[] = []
  if (f.tasks) parts.push(`is assigned to ${plural(f.tasks, 'task')}`)
  if (f.notes) parts.push(`wrote ${plural(f.notes, 'note')}`)
  if (f.reviews) parts.push(`made ${plural(f.reviews, 'review')}`)
  if (f.publishes) parts.push(`made ${plural(f.publishes, 'publish', 'publishes')}`)
  if (f.taskEvents) parts.push(`made ${plural(f.taskEvents, 'change')} to tasks`)
  if (f.savedViews) parts.push(`has ${plural(f.savedViews, 'saved view')}`)
  return joined(parts)
}

/** The whole confirmation, in the order a person should read it. */
export function deleteWarning(name: string, f: ProfileFacts, opts: { inUse: boolean; switchTo?: string }): string[] {
  const used = usedByText(f)
  const lines = [`Delete the profile “${name}”?${used ? ` It ${used}.` : ' Nothing uses it yet.'}`]
  lines.push(`Tasks, notes and reviews stay, and keep the name “${name}” as text. Its settings, recent items and saved views are deleted, and it is taken off its tasks.`)
  if (f.matches) lines.push(`It is matched to ${plural(f.matches, 'GitHub user')}: that match goes too. Linked tasks show nothing to send about it, and GitHub keeps its assignees.`)
  if (opts.inUse) lines.push(`You are using it, so GameGrid switches to ${opts.switchTo ? `“${opts.switchTo}”` : 'another profile'} afterwards.`)
  lines.push('This can’t be undone.')
  return lines
}
