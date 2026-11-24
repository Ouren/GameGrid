/**
 * Conditional highlights (contract §8): rules that put an icon, a word and a colour on files that
 * match a filter. One evaluator for the conditions: every rule's `when` is a filter group and goes
 * through matchesFilter, so a highlight can never disagree with the same filter in the toolbar.
 * Rules are evaluated in order and the first match wins. At most 20 rules per profile.
 */
import type { Payload } from 'payload'

import type { FilterGroup } from './filterSchema'
import { HighlightLimitError, MAX_HIGHLIGHT_RULES } from './highlightSchema'
import type { Highlight, HighlightRule } from './highlightSchema'
import { loadFilterFacts, matchesFilter } from './filters'
import type { FilterableFile, FilterFacts, FilterFactsOptions } from './filters'

export * from './highlightSchema'

const toHighlight = (r: HighlightRule): Highlight => ({ ruleId: r.id, name: r.name, icon: r.style.icon, word: r.style.word, color: r.style.color })

/**
 * The highlight for each file (null when no rule matches), in the same order as `files`. Pure and
 * fast: the files carry their facts (tags, review, published) the way matchesFilter expects.
 * Rules with an empty `when` match everything, like an empty filter, so they win for every file
 * not claimed by an earlier rule.
 */
export function evaluateHighlights(files: readonly (FilterableFile & Partial<FilterFacts>)[], rules: readonly HighlightRule[]): (Highlight | null)[] {
  if (rules.length > MAX_HIGHLIGHT_RULES) throw new HighlightLimitError(rules.length)
  const cached = rules.map(toHighlight)
  return files.map((file) => {
    for (let i = 0; i < rules.length; i++) if (matchesFilter(file, rules[i].when)) return cached[i]
    return null
  })
}

/** The facts all the rules need, as one filter group (so they are loaded once, in one batch). */
function allClauses(rules: readonly HighlightRule[]): FilterGroup {
  const seen = new Set<string>()
  const clauses = []
  for (const r of rules) {
    for (const c of r.when.clauses) {
      const key = `${c.field}|${c.op}|${c.value}`
      if (!seen.has(key)) {
        seen.add(key)
        clauses.push(c)
      }
    }
  }
  return { mode: 'any', clauses } as FilterGroup
}

/**
 * Highlights for a list of files straight from the database: loads each fact the rules use once
 * (the same batched or whole-library loading the filters use), then evaluates. Keyed by
 * String(file.id); files with no highlight are absent.
 */
export async function highlightFiles(
  payload: Payload,
  files: readonly FilterableFile[],
  rules: readonly HighlightRule[],
  opts: FilterFactsOptions = {},
): Promise<Map<string, Highlight>> {
  const out = new Map<string, Highlight>()
  if (!files.length || !rules.length) return out
  const facts = await loadFilterFacts(payload, files, allClauses(rules), opts)
  const withFacts = files.map((f) => ({ ...f, ...facts.get(String(f.id)) }))
  evaluateHighlights(withFacts, rules).forEach((h, i) => {
    if (h) out.set(String(files[i].id), h)
  })
  return out
}
