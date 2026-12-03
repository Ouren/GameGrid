/**
 * What renaming an existing asset means, in words, counted from the data. Pure. The asset's name is what tasks,
 * versions and GitHub's Asset field show: tasks linked to GitHub will show the new name as a change waiting, and it
 * goes to GitHub only when that task's Send is pressed (a change only in upper or lower case is not a change).
 */
export interface AssetRenameFacts {
  /** Tasks that use this asset. */
  tasks: number
  /** Of those, linked to a GitHub issue whose repository has an Asset field GameGrid can send to (a text field). */
  linked: number
  /** Linked to a GitHub issue, but GitHub has no Asset field GameGrid can use: the name stays in GameGrid. */
  linkedNoField: number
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
  const linkedAll = f.linked + f.linkedNoField
  if (linkedAll && caseOnly(before, after)) {
    lines.push(`${plural(linkedAll, 'task')} of them ${linkedAll === 1 ? 'is' : 'are'} linked to GitHub. Only the letter case changes, so nothing is waiting to send.`)
    return lines
  }
  if (f.linked) {
    lines.push(
      `${plural(f.linked, 'linked task')} ${f.linked === 1 ? 'has' : 'have'} an Asset field on GitHub and will show the new name as a change waiting. It goes to GitHub only when you press Send (not while sending Issue Fields is switched off), and GitHub keeps the old name until then.`,
    )
  }
  if (f.linkedNoField) {
    lines.push(`${f.linked ? plural(f.linkedNoField, 'more task') : plural(f.linkedNoField, 'task')} ${f.linkedNoField === 1 ? 'is' : 'are'} linked, but GitHub has no Asset field GameGrid can send to (a text field named Asset), so ${f.linkedNoField === 1 ? 'it keeps' : 'they keep'} the name in GameGrid.`)
  }
  return lines
}
