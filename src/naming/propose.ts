/**
 * "Learn from my files" (docs/contracts/naming-and-audits.md §3): looks at the names in a folder
 * and proposes ONE rule. It is only ever a proposal; nothing is saved or applied. Browser-safe.
 */
import { extensionOf } from './classes'
import { checkName, prepareRule } from './evaluate'
import { namingRuleSchema, type NamingRule } from './schema'

export const MAX_PROPOSE_NAMES = 2000

export interface Proposal {
  rule: NamingRule
  /** How many names were looked at, and how many of those the proposed rule covers and passes. */
  sampled: number
  matching: number
}

function most<T>(items: T[]): T | undefined {
  const counts = new Map<T, number>()
  for (const i of items) counts.set(i, (counts.get(i) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0]
}

const globEscape = (folder: string) => folder.replace(/[\\*?[\]!#]/g, '\\$&')

export function proposeRule(fileNames: readonly string[], folder = ''): Proposal | null {
  const names = fileNames.slice(0, MAX_PROPOSE_NAMES).map((n) => n.normalize('NFC')).filter((n) => extensionOf(n))
  if (names.length < 2) return null
  // Extensions that make up a real share of the folder; stray files are left out.
  const counts = new Map<string, number>()
  for (const n of names) counts.set(extensionOf(n), (counts.get(extensionOf(n)) ?? 0) + 1)
  const extensions = [...counts]
    .filter(([e, c]) => /^[a-z0-9_-]{1,32}$/.test(e) && c >= Math.max(1, names.length * 0.05))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([e]) => e)
  if (!extensions.length) return null
  const covered = names.filter((n) => extensions.includes(extensionOf(n)))
  const stems = covered.map((n) => n.slice(0, n.lastIndexOf('.')))

  const separator = most(stems.map((s) => (s.includes('_') ? '_' : s.includes('-') ? '-' : ''))) ?? ''
  const numbered = stems.map((s) => /^(.*?)([_-]?)(\d+)$/.exec(s)).filter((m) => m !== null && m[1] !== '')
  const useNumber = numbered.length > stems.length * 0.6
  const numberSep = useNumber ? (most(numbered.map((m) => m![2])) ?? '') : ''
  const pad = useNumber ? Math.min(20, Math.max(1, Math.min(...numbered.map((m) => m![3].length)))) : 0

  const bases = useNumber ? numbered.map((m) => m![1]) : stems
  const styleOf = (s: string) =>
    /^[a-z0-9]+(_[a-z0-9]+)+$/.test(s) ? 'snake' : /^[a-z0-9]+(-[a-z0-9]+)+$/.test(s) ? 'kebab' : /^[A-Z][A-Za-z0-9]*$/.test(s) ? 'pascal' : /^[a-z]+[A-Z][A-Za-z0-9]*$/.test(s) ? 'camel' : /^[a-z0-9]+$/.test(s) ? 'lower' : 'any'
  const styles = bases.map(styleOf)
  let style = most(styles) ?? 'any'
  // Single lower-case words are also snake_case or kebab-case when the folder uses those.
  if (style === 'lower' && separator && styles.includes(separator === '_' ? 'snake' : 'kebab')) style = separator === '_' ? 'snake' : 'kebab'

  const ext = `.{ext:${extensions.join('|')}}`
  const candidates = [
    ...(useNumber && numberSep ? [`{name:${style}}${numberSep}{number:${'#'.repeat(pad)}}${ext}`] : []),
    `{name:${style}}${ext}`,
    `{name:any}${ext}`,
  ]
  let best: Proposal | null = null
  for (const pattern of candidates) {
    const parsed = namingRuleSchema.safeParse({
      id: 'proposed',
      description: 'Proposed from the names already in this folder',
      scope: { folders: folder ? [`${globEscape(folder)}/**`] : [], extensions },
      pattern,
      chars: covered.every((n) => /^[A-Za-z0-9_.-]+$/.test(n)) ? 'ascii-safe' : 'any',
    })
    if (!parsed.success) continue
    const prep = prepareRule(parsed.data)
    const matching = covered.filter((n) => checkName(prep, n).status === 'pass').length
    const proposal = { rule: parsed.data, sampled: names.length, matching }
    // The first, most specific candidate that most files already follow wins.
    if (matching >= covered.length * 0.6) return proposal
    if (!best || matching > best.matching) best = proposal
  }
  return best
}
