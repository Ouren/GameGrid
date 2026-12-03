/**
 * What renaming an existing asset means, in words, counted from the data. Pure. The asset's name is what tasks,
 * versions and GitHub's Asset field show: tasks linked to GitHub will show the new name as a change waiting, and it
 * goes to GitHub only when that task's Send is pressed (a change only in upper or lower case is not a change).
 */
export interface AssetRenameFacts {
  /** Tasks that use this asset. */
  tasks: number
  /** Of those, linked to a GitHub issue. */
  linked: number
  versions: number
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Only the letter case differs: nothing is waiting to be sent for it. */
export const caseOnly = (before: string, after: string): boolean => before.trim() !== after.trim() && before.trim().toLowerCase() === after.trim().toLowerCase()

/** The confirmation lines for Save with a changed name. */
export function renameWarning(before: string, after: string, f: AssetRenameFacts): string[] {
  const lines = [`Rename “${before}” to “${after.trim()}”? The name is what tasks, versions and GitHub’s Asset field show.`]
  const where = [f.tasks ? plural(f.tasks, 'task') : '', f.versions ? plural(f.versions, 'version') : ''].filter(Boolean)
  lines.push(where.length ? `It is used by ${where.join(' and ')}, which show the new name at once.` : 'Nothing uses it yet.')
  if (f.linked) {
    lines.push(
      caseOnly(before, after)
        ? `${plural(f.linked, 'task')} of them ${f.linked === 1 ? 'is' : 'are'} linked to GitHub. Only the letter case changes, so nothing is waiting to send.`
        : `${plural(f.linked, 'linked task')} will show the new name as a change waiting; it goes to GitHub only when you press Send, and GitHub keeps the old name until then.`,
    )
  }
  return lines
}
