/**
 * What the "linked" badge on the Sources table says: which of a source's git repositories are linked
 * to a remote, from the rows /api/git-repos already serves. Nothing here asks a remote anything. An
 * origin suggestion is not a link: only a value the user confirmed (git-repos.githubRepo) counts.
 */

/** The remotes a repository can be linked to. Another service adds a line here and a field on git-repos. */
export const LINK_SERVICES = [{ service: 'GitHub', field: 'githubRepo' }] as const

/** Id of the "Git repositories" heading on the Sources page, which a badge for several repositories points at. */
export const GIT_SECTION_ID = 'git-repositories'

/** Id of one repository's card in that list. */
export const repoCardId = (id: string | number): string => `git-repo-${id}`

/** Sent on window when the user links or unlinks a repository here, so a badge can follow without a reload. */
export const LINKS_CHANGED = 'gg:git-links-changed'

/** Sent on window when folder sources change (e.g. removed), so GitRepos can drop deleted repos without a reload. */
export const SOURCES_CHANGED = 'gg:sources-changed'

/** The same shape the server accepts for a link (src/git linkGithubRepo). */
const OWNER_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

export interface LinkRow {
  id: string | number
  rootRelPath?: string | null
  githubRepo?: string | null
}

export interface LinkedRepo {
  service: string
  name: string
  repoId: string
}

export interface LinkedSummary {
  count: number
  /** The badge's word: "linked", or "linked (2)". */
  text: string
  /** What a screen reader says and the hover shows: names the service and the repositories. */
  label: string
  /** A single repository's card, or the list when there are several. */
  href: string
  repos: LinkedRepo[]
}

/** How many names the label spells out. */
const NAMES_SHOWN = 5

/** The request for one source's linked repositories: only those, and only the field that names the remote. */
export const linksUrl = (sourceId: string): string =>
  `/api/git-repos?where[sourceId][equals]=${encodeURIComponent(sourceId)}&where[githubRepo][exists]=true&limit=100&depth=0&select[githubRepo]=true&select[rootRelPath]=true`

/** `total` is how many rows the server has when the list was cut short (the request asks for at most 100). */
export function summariseLinks(rows: readonly LinkRow[], total = 0): LinkedSummary | null {
  const repos: (LinkedRepo & { where: string })[] = []
  for (const r of rows) {
    for (const { service, field } of LINK_SERVICES) {
      const name = (r as unknown as Record<string, unknown>)[field]
      if (typeof name === 'string' && OWNER_NAME.test(name)) repos.push({ service, name, repoId: String(r.id), where: r.rootRelPath ?? '' })
    }
  }
  if (repos.length === 0) return null
  repos.sort((a, b) => a.where.localeCompare(b.where) || a.name.localeCompare(b.name))
  const shown = repos.slice(0, NAMES_SHOWN).map((r) => `${r.service}: ${r.name}`)
  const count = Math.max(repos.length, total)
  const more = count - shown.length
  // The visible word comes first, so what a speech-control user says to click is in the name.
  const label = count === 1 ? `Linked to ${shown[0]}` : `Linked (${count}): ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`
  return {
    count,
    text: count === 1 ? 'linked' : `linked (${count})`,
    label,
    href: repos.length === 1 ? `#${repoCardId(repos[0].repoId)}` : `#${GIT_SECTION_ID}`,
    repos: repos.map(({ service, name, repoId }) => ({ service, name, repoId })),
  }
}
