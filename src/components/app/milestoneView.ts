/**
 * Where a milestone comes from, in words: GameGrid only, read from a GitHub repository, deleted there and kept here, or
 * in a clash with another of the same title; and what to say of a field that differs. Pure. The text of a milestone
 * on GitHub is GitHub's: it is only ever drawn as text, and the link is built only from a repository name that is
 * plainly owner/name.
 */
export type MilestoneFieldKey = 'title' | 'description' | 'dueOn' | 'state'

export interface MilestoneSource {
  source: { repo: string; number: number; counts: { open: number; closed: number } | null; readAt: string } | null
  repos: string[]
  gone: boolean
  clashes: string[]
  fields: Partial<Record<MilestoneFieldKey, { state: 'local' | 'conflict'; local: string | null; remote: string | null }>>
}

export const FIELD_WORD: Record<MilestoneFieldKey, string> = { title: 'Title', description: 'Description', dueOn: 'Due date', state: 'State' }

const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/

/** The milestone's page on GitHub, or null when the repository name is not a plain owner/name. */
export function remoteMilestoneUrl(repo: string, number: number): string | null {
  if (!REPO.test(repo) || !Number.isSafeInteger(number) || number < 1) return null
  const [owner, name] = repo.split('/')
  return `https://github.com/${encodeURIComponent(owner!)}/${encodeURIComponent(name!)}/milestone/${number}`
}

export type Origin = { kind: 'local' } | { kind: 'github'; repo: string; number: number } | { kind: 'gone' }

/** Where it comes from: nowhere (only here), a repository's milestone, or a deleted one that stays. */
export function originOf(v: MilestoneSource | undefined): Origin {
  if (!v) return { kind: 'local' }
  if (v.source) return { kind: 'github', repo: v.source.repo, number: v.source.number }
  return v.gone ? { kind: 'gone' } : { kind: 'local' }
}

type Entry = [MilestoneFieldKey, NonNullable<MilestoneSource['fields'][MilestoneFieldKey]>]
const entries = (v: MilestoneSource | undefined) => Object.entries(v?.fields ?? {}) as Entry[]
/** The fields where GameGrid and GitHub both changed: the person chooses. */
export const conflictFields = (v: MilestoneSource | undefined): Entry[] => entries(v).filter(([, f]) => f.state === 'conflict')
/** The fields that differ but stay in GameGrid: nothing is sent. */
export const stayingFields = (v: MilestoneSource | undefined): Entry[] => entries(v).filter(([, f]) => f.state === 'local')

/** The words under a milestone about where it comes from. */
export function originText(v: MilestoneSource | undefined, repoCount: number): string {
  const o = originOf(v)
  if (o.kind === 'gone') return 'Deleted on GitHub, kept here.'
  if (o.kind === 'local') return 'Only in GameGrid.'
  return repoCount > 1 ? `From ${o.repo}, milestone ${o.number}.` : `From GitHub, milestone ${o.number}.`
}

/** "3 issues open, 5 closed on GitHub", or null when GitHub gave no counts. */
export function countsText(c: { open: number; closed: number } | null | undefined): string | null {
  if (!c) return null
  return `${c.open} ${c.open === 1 ? 'issue' : 'issues'} open, ${c.closed} closed on GitHub`
}

/** What a clash says: another milestone of the same title on GitHub that is not merged. */
export const clashText = (clashes: readonly string[]): string | null => (clashes.length ? `GitHub also has ${clashes.join(', ')} with this title. It is not merged.` : null)

/** What the route's refusals mean. */
export function choiceError(status: number): string {
  if (status === 409) return 'Another milestone here already has GitHub’s title, so it can’t be used. Rename one of them first.'
  if (status === 404) return 'This milestone is not on GitHub any more.'
  return 'Could not save your choice.'
}
