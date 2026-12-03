/**
 * What the version page says about its linked tasks once the project syncs (GET /runtime/versions/:id/tasks,
 * src/tasks/sync/versionTasks.ts). Plain functions, so they are tested without a browser.
 */
import { FIELD_LABEL } from '@/components/tasks/sync/syncView'
import type { FieldOnGithub, VersionTask, VersionTasks } from '@/tasks/sync/versionTasks'

export type { VersionTask, VersionTasks }

/** A task's Send state in words: what the task page's Send would do now. Empty when it isn't linked. */
export function sendStateText(t: VersionTask): { text: string; attention: boolean } {
  if (!t.issue || !t.send) return { text: '', attention: false }
  if (t.issue.missing) return { text: 'Missing on GitHub', attention: true }
  const { pending, held, conflicts } = t.send
  if (conflicts.length) return { text: `Changed on both sides: ${names(conflicts)}. Choose on the task.`, attention: true }
  const parts: string[] = []
  if (pending.length) parts.push(`${pending.length} ${pending.length === 1 ? 'change' : 'changes'} not sent (${names(pending)})`)
  if (held.length) parts.push(`held: ${names(held)}`)
  return parts.length ? { text: `${cap(parts.join('; '))}. Send from the task.`, attention: false } : { text: 'Up to date', attention: false }
}

/** The issue in words: "studio/game#3, open". */
export const issueText = (t: VersionTask) => (t.issue ? `${t.issue.label}, ${t.issue.state === 'closed' ? 'closed' : 'open'}` : 'Not on GitHub')

/** What GitHub holds for this version, said plainly, and which of its two fields it lacks. null: not connected. */
export function githubHoldsText(g: VersionTasks['github']): { text: string; problems: string[] } | null {
  if (!g) return null
  const field = (f: FieldOnGithub) => `“${f.name}”`
  const problems = [g.fields.version, g.fields.artReview].flatMap((f) =>
    f.state === 'no-field'
      ? [`GitHub has no ${field(f)} issue field, so it stays in GameGrid.`]
      : f.state === 'wrong-type'
        ? [`GitHub’s ${field(f)} field has a type GameGrid can’t use, so it stays in GameGrid.`]
        : f.state === 'fields-not-read'
          ? [`GameGrid couldn’t read your GitHub fields yet, so ${field(f)} isn’t sent. See Settings > Connections > GitHub.`]
          : [],
  )
  return {
    text: `On each linked issue, GitHub holds this version’s name (the ${field(g.fields.version)} field) and its review (the ${field(g.fields.artReview)} field). They go with each task’s own Send. This page sends nothing, and GitHub never changes this review.`,
    problems,
  }
}

const names = (fields: readonly string[]) => fields.map((f) => FIELD_LABEL[f as keyof typeof FIELD_LABEL] ?? f).join(', ')
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
