/**
 * Checks one file's name against a schema (docs/contracts/naming-and-audits.md §3). It reads the
 * path and the class only; no file is opened. Browser-safe.
 */
import { buildIgnoreMatcher } from '../storage/ignore'
import type { RelPath } from '../storage/types'
import { classesOf, extensionOf } from './classes'
import { compilePattern, type CompiledPattern, type Relax } from './compile'
import type { NamingRule, NamingSchema, Severity } from './schema'
import { rebuildName } from './suggest'

export type ProblemCode = 'pattern' | 'chars' | 'length' | 'case' | 'separator' | 'padding' | 'choice'
export interface NamingProblem {
  code: ProblemCode
  message: string
}
export interface NamingResult {
  ruleId?: string
  /** The rule's severity; set when a rule covers the file. */
  severity?: Severity
  status: 'pass' | 'fail' | 'not-covered'
  problems: NamingProblem[]
  /** What each token of the pattern captured. Empty unless the pattern matched. */
  parsed: Record<string, string>
  /** A file name (not a path) that would pass, when the fix is mechanical. */
  suggestion?: string
}

export interface PreparedRule {
  rule: NamingRule
  compiled: CompiledPattern
  covers(path: string, fileClass: string | null | undefined): boolean
}

export function prepareRule(rule: NamingRule): PreparedRule {
  const folders = rule.scope.folders.length ? buildIgnoreMatcher([rule.scope.folders], true) : null
  const { classes, extensions } = rule.scope
  return {
    rule,
    compiled: compilePattern(rule.pattern),
    covers(path, fileClass) {
      if (folders && !folders(path as RelPath, 'file')) return false
      if (!classes.length && !extensions.length) return true
      if (extensions.length && extensions.includes(extensionOf(path))) return true
      if (!classes.length) return false
      const mine = classesOf(path, fileClass)
      return classes.some((c) => mine.has(c))
    },
  }
}

const prepared = new WeakMap<NamingSchema, PreparedRule[]>()
export function prepareSchema(schema: NamingSchema): PreparedRule[] {
  let rules = prepared.get(schema)
  if (!rules) prepared.set(schema, (rules = schema.rules.map(prepareRule)))
  return rules
}

const CHARS: Record<NamingRule['chars'], { allowed: RegExp; says: string } | null> = {
  'ascii-safe': { allowed: /^[A-Za-z0-9_.-]$/, says: 'only A-Z, a-z, 0-9, _ - and . are allowed' },
  ascii: { allowed: /^[\x20-\x7e]$/, says: 'only plain ASCII characters are allowed' },
  any: null,
}

function constraintProblems(name: string, rule: NamingRule): NamingProblem[] {
  const out: NamingProblem[] = []
  const chars = [...name]
  const set = CHARS[rule.chars]
  if (set) {
    const bad = [...new Set(chars.filter((c) => !set.allowed.test(c)))]
    if (bad.length) out.push({ code: 'chars', message: `${set.says} (found ${bad.slice(0, 5).map((c) => JSON.stringify(c)).join(', ')})` })
  }
  if (rule.maxLength && chars.length > rule.maxLength) {
    out.push({ code: 'length', message: `the name is ${chars.length} characters long; the limit is ${rule.maxLength}` })
  }
  return out
}

const KINDS: { relax: Relax; code: ProblemCode; says: string }[] = [
  { relax: { case: true }, code: 'case', says: 'the letter case does not match' },
  { relax: { separators: true }, code: 'separator', says: 'a separator is wrong, missing or extra' },
  { relax: { padding: true }, code: 'padding', says: 'a number needs more leading zeros' },
  { relax: { choice: true }, code: 'choice', says: 'a part is not one of the allowed choices' },
]

/** Why the pattern did not match: the single loosening that would fix it, else each one it needs. */
function patternProblems(compiled: CompiledPattern, name: string): NamingProblem[] {
  const say = (k: (typeof KINDS)[number]): NamingProblem => ({ code: k.code, message: `${k.says}; expected ${compiled.pattern}` })
  const single = KINDS.find((k) => compiled.matchRelaxed(name, k.relax))
  if (single) return [say(single)]
  const mechanical = KINDS.slice(0, 3)
  const without = (skip: number) => Object.assign({}, ...mechanical.filter((_, i) => i !== skip).map((k) => k.relax)) as Relax
  if (compiled.matchRelaxed(name, without(-1))) return mechanical.filter((_, i) => !compiled.matchRelaxed(name, without(i))).map(say)
  return [{ code: 'pattern', message: `the name does not follow ${compiled.pattern}` }]
}

/** Just pass or fail, without working out why: for counting many names quickly. */
export function passes(prep: PreparedRule, fileName: string): boolean {
  const name = fileName.normalize('NFC')
  return prep.compiled.match(name) !== null && constraintProblems(name, prep.rule).length === 0
}

/** The verdict of one rule on one file name. */
export function checkName(prep: PreparedRule, fileName: string): NamingResult {
  const name = fileName.normalize('NFC')
  const { rule, compiled } = prep
  const parsed = compiled.match(name)
  const problems = [...(parsed ? [] : patternProblems(compiled, name)), ...constraintProblems(name, rule)]
  const result: NamingResult = { ruleId: rule.id, severity: rule.severity, status: problems.length ? 'fail' : 'pass', problems, parsed: parsed ?? (Object.create(null) as Record<string, string>) }
  if (problems.length) {
    const fixed = rebuildName(compiled, name)
    if (fixed && fixed !== name && compiled.match(fixed) && !constraintProblems(fixed, rule).length) result.suggestion = fixed
  }
  return result
}

/** `path` is relative to the source root. The first rule whose scope covers the file decides. */
export function evaluateName(path: string, fileClass: string | null | undefined, schema: NamingSchema): NamingResult {
  const nfc = path.normalize('NFC')
  const rule = prepareSchema(schema).find((r) => r.covers(nfc, fileClass))
  if (!rule) return { status: 'not-covered', problems: [], parsed: {} }
  return checkName(rule, nfc.slice(nfc.lastIndexOf('/') + 1))
}
