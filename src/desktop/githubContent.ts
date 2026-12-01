/**
 * The checks on the exact text of a GitHub write (docs/integrations/github-two-way-sync.md,
 * revision 7, \u00A75). A write can publish local data, so main refuses text that could hide something
 * and warns about text that reaches other people. Pure: no files, no network. Main runs it in a
 * time-limited worker (./githubContentCheck.ts), as the Markdown parser can be slow on hostile text.
 *
 * Refused: invisible characters (as written or as entities), HTML, images, link and footnote
 * reference definitions, and links that aren't http, https or mailto.
 * Warned about: text that looks like a local path, links to hosts other than github.com, every
 * mention, and every issue or commit reference with where it points.
 */
import type { MdNode } from '../tasks/markdown'
import { parseMarkdown } from '../tasks/markdownParse'
import type { WriteRequest } from '../github/writeOps'

export type ContentResult = { ok: true; warnings: string[] } | { ok: false }

/** Warnings of one kind that are listed one by one. */
const MAX_PER_KIND = 100

// ------------------------------------------------------------------ invisible characters

/** The three subdivision flags in use: a black flag, five tag letters and a cancel tag. */
const FLAGS = /\u{1F3F4}\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}/gu
/** A variation selector where emoji use one: after a pictograph, or inside a keycap. */
const EMOJI_SELECTOR = /(?<=\p{Extended_Pictographic})[\uFE0E\uFE0F]|(?<=[#*0-9])\uFE0F(?=\u20E3)/gu
/** Controls (but tab and line ends), bidi controls, zero-width and other characters that show nothing. */
const INVISIBLE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFFB\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]|\p{Surrogate}/u

const hides = (s: string) => INVISIBLE.test(s.replace(FLAGS, '').replace(EMOJI_SELECTOR, ''))

// ------------------------------------------------------------------ warnings

type Kind = 'path' | 'mention' | 'reference' | 'link'
class Warnings {
  private kinds: Record<Kind, Set<string>> = { path: new Set(), mention: new Set(), reference: new Set(), link: new Set() }
  add(kind: Kind, text: string): void {
    this.kinds[kind].add(text)
  }
  list(): string[] {
    return Object.values(this.kinds).flatMap((set) => {
      const all = [...set]
      return all.length > MAX_PER_KIND ? [...all.slice(0, MAX_PER_KIND), `And ${all.length - MAX_PER_KIND} more warnings of this kind.`] : all
    })
  }
}

const LOCAL_PATHS = [
  /(?<![A-Za-z])[A-Za-z]:(?:\\|\/(?!\/))/, // a drive
  /\\\\[A-Za-z0-9._$-]+\\[^\s\\]/, // a network share
  /(?<![\w./-])\/(?:home|Users)\/[^\s/]/, // a home folder
  /(?<![\w/])~[\\/]\S/,
  /%(?:APPDATA|LOCALAPPDATA|USERPROFILE|HOMEPATH|TEMP|TMP)%/i,
]

function pathWarning(text: string, w: Warnings): void {
  if (LOCAL_PATHS.some((p) => p.test(text))) w.add('path', 'Some text looks like a path on your computer.')
}

const REPO = '[A-Za-z0-9][A-Za-z0-9-]*\\/[A-Za-z0-9._-]+'
const MENTION = /(?<![\w.+/-])@([A-Za-z0-9][A-Za-z0-9-]{0,38}(?:\/[A-Za-z0-9._-]*[A-Za-z0-9_-])?)/g
const OTHER_ISSUE = new RegExp(`(?<![\\w/.-])(${REPO})#(\\d+)(?!\\w)`, 'g')
const OTHER_COMMIT = new RegExp(`(?<![\\w/.-])(${REPO})@([0-9a-fA-F]{7,40})(?!\\w)`, 'g')
const ISSUE = /(?<![\w/#&.-])#(\d+)(?!\w)/g
const GH_ISSUE = /(?<![\w-])GH-(\d+)(?!\w)/gi
const COMMIT = /(?<![\w@/.#-])([0-9a-fA-F]{7,40})(?![\w-])/g

/** What GitHub turns into a mention or a link in running text (never in code). */
function textWarnings(text: string, w: Warnings): void {
  for (const m of text.matchAll(MENTION)) w.add('mention', `@${m[1]} will be mentioned and notified.`)
  for (const m of text.matchAll(OTHER_ISSUE)) w.add('reference', `${m[0]} will link to issue or pull request ${m[2]} in ${m[1]}, and may show there.`)
  for (const m of text.matchAll(OTHER_COMMIT)) w.add('reference', `${m[0]} may link to a commit in ${m[1]}.`)
  for (const re of [ISSUE, GH_ISSUE]) for (const m of text.matchAll(re)) w.add('reference', `${m[0]} will link to issue or pull request ${m[1]} in this repository.`)
  // A commit id has both letters and digits: plain numbers and words are neither.
  for (const m of text.matchAll(COMMIT)) if (/\d/.test(m[1]!) && /[a-f]/i.test(m[1]!)) w.add('reference', `${m[1]} may link to a commit in this repository.`)
}

/** false: not a link GameGrid sends. */
function linkWarnings(href: string, w: Warnings): boolean {
  let url: URL
  try {
    url = new URL(href) // a relative or protocol-relative address has no base: refused
  } catch {
    return false
  }
  if (url.protocol === 'mailto:') {
    w.add('link', `Links to the email address ${url.pathname}.`)
    return true
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') {
    w.add('link', `Links to ${url.hostname}.`)
    return true
  }
  const m = /^\/([^/]+\/[^/]+)\/(issues|pull|commit)\/([0-9a-fA-F]+)/.exec(url.pathname)
  if (m) w.add('reference', `A link will reference ${m[1]} ${m[2] === 'commit' ? 'commit' : 'issue or pull request'} ${m[3]}, and may show there.`)
  return true
}

// ------------------------------------------------------------------ the checks

const REFUSED_NODES = new Set(['html', 'image', 'imageReference', 'definition', 'footnoteDefinition'])
type Node = MdNode & { title?: string | null; label?: string | null }

function markdownAllowed(markdown: string, w: Warnings): boolean {
  if (hides(markdown)) return false
  pathWarning(markdown, w)
  // Iterative: a tree thousands of levels deep never overflows the stack.
  const stack: Node[] = [parseMarkdown(markdown) as Node]
  while (stack.length) {
    const node = stack.pop()!
    if (REFUSED_NODES.has(node.type)) return false
    // Entities are decoded here, so what GitHub would show as nothing is seen.
    for (const s of [node.value, node.url, node.alt, node.title, node.label, node.lang]) if (typeof s === 'string' && hides(s)) return false
    if (node.type === 'link' && !linkWarnings(node.url ?? '', w)) return false
    if (node.type === 'text') {
      textWarnings(node.value ?? '', w)
      pathWarning(node.value ?? '', w)
    }
    if (node.children) for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i] as Node)
  }
  return true
}

/** The check on one write's text. Anything it can't check is refused. */
export function checkContent(request: WriteRequest): ContentResult {
  try {
    const args = request.args as { title?: string; body?: string; label?: string; labels?: string[] }
    const w = new Warnings()
    for (const plain of [args.title, args.label, ...(args.labels ?? [])]) {
      if (plain === undefined) continue
      if (hides(plain)) return { ok: false }
      pathWarning(plain, w)
    }
    if (args.body !== undefined && !markdownAllowed(args.body, w)) return { ok: false }
    return { ok: true, warnings: w.list() }
  } catch {
    return { ok: false }
  }
}
