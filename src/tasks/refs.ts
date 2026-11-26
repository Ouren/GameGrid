/**
 * References between commits, PRs and tasks (docs/contracts/tasks-t2.md §5). Pure parsing here;
 * the stored-data lookups (commitsForTask, pullsForTask) live in src/tasks/sync/links.ts.
 *
 *  - `GGT-<ref>`: a GameGrid task, by its lasting ref. `GG-<n>` stays a version (decision D5).
 *  - `#123`, `owner/repo#123`, GitHub issue and PR URLs: an item in a CONNECTED repo only.
 *  - Closing keywords (close, closes, closed, fix, fixes, fixed, resolve, resolves, resolved).
 */

/**
 * owner/name as GitHub allows it: an owner of letters, digits and hyphens (starting with a letter
 * or digit, up to 39), and a name of letters, digits, '.', '-' and '_' that is not '.' or '..'.
 * Anything else (a path like '../x') is never a repo, so it never reaches a broker path.
 */
export const REPO_PART = '[A-Za-z0-9][A-Za-z0-9-]{0,38}\\/(?!\\.\\.?(?![A-Za-z0-9_.-]))[A-Za-z0-9_.-]{1,100}'
const REPO_WHOLE = new RegExp(`^${REPO_PART}$`)
export const isRepoName = (s: string): boolean => REPO_WHOLE.test(s)

export interface IssueRef {
  repo: string
  number: number
}

/** `GGT-<n>` refs in a message, as numbers, de-duplicated, in order. */
export function taskRefsIn(message: string): number[] {
  const out: number[] = []
  for (const m of String(message ?? '').matchAll(/\bGGT-(\d{1,9})\b/g)) {
    const n = Number(m[1])
    if (n > 0 && !out.includes(n)) out.push(n)
  }
  return out
}

const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The connected repo matching a name, as the connection spells it. */
function connected(repo: string, repos: readonly string[]): string | null {
  return repos.find((r) => sameRepo(r, repo)) ?? null
}

/**
 * What a user typed to link an issue: `#12` (only when the connection has exactly one repo),
 * `owner/repo#12`, or `https://github.com/owner/repo/issues/12` (or /pull/12). Only connected repos.
 */
export function parseIssueRef(input: string, repos: readonly string[]): IssueRef | { error: string } {
  const s = String(input ?? '').trim()
  let m = /^#(\d{1,9})$/.exec(s)
  if (m) {
    if (repos.length !== 1) return { error: 'Say which repo: owner/repo#number.' }
    return { repo: repos[0], number: Number(m[1]) }
  }
  m = new RegExp(`^(${REPO_PART})#(\\d{1,9})$`).exec(s)
  if (!m) m = new RegExp(`^https://github\\.com/(${REPO_PART})/(?:issues|pull)/(\\d{1,9})/?$`).exec(s)
  if (!m) return { error: 'Use #number, owner/repo#number or a GitHub issue link.' }
  const repo = connected(m[1], repos)
  if (!repo) return { error: 'That repo is not connected to this project.' }
  const number = Number(m[2])
  if (number < 1) return { error: 'Use #number, owner/repo#number or a GitHub issue link.' }
  return { repo, number }
}

export interface MentionedRef extends IssueRef {
  /** Preceded by a closing keyword: "fixes #12". */
  closes: boolean
}

const MENTION = new RegExp(
  `(?:\\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\b:?\\s+)?(?:https://github\\.com/(${REPO_PART})/(?:issues|pull)/(\\d{1,9})|(${REPO_PART})?#(\\d{1,9}))\\b`,
  'gi',
)

/**
 * Issue and PR mentions in a commit message or PR body, resolved against the CONNECTED repos.
 * `#n` alone means `home` (the repo the text comes from), when that repo is connected.
 */
export function mentionsIn(text: string, home: string | null, repos: readonly string[]): MentionedRef[] {
  const out: MentionedRef[] = []
  const body = String(text ?? '').slice(0, 64 * 1024)
  for (const m of body.matchAll(MENTION)) {
    // Not part of a longer word or path, like "abc#1" or "x/y/z#1".
    const before = m.index === 0 ? '' : body[m.index - 1]
    if (before && /[\w/#-]/.test(before) && !m[1]) continue
    const rawRepo = m[2] ?? m[4] ?? home
    const number = Number(m[3] ?? m[5])
    if (!rawRepo || !(number > 0)) continue
    const repo = connected(rawRepo, repos)
    if (!repo) continue
    const closes = Boolean(m[1])
    const seen = out.find((r) => r.repo === repo && r.number === number)
    if (seen) seen.closes ||= closes
    else out.push({ repo, number, closes })
  }
  return out
}
