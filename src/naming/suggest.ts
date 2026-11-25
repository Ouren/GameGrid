/**
 * Suggests a corrected name only when the fix is mechanical: letter case, spaces or the wrong
 * separator, or zero-padding. A suggestion is text for the user to copy; nothing is renamed.
 * Browser-safe.
 */
import { SEPARATORS, type CompiledPattern, type Part, type WordStyle } from './compile'

/** "heroRock", "Hero rock" and "hero-rock" are all the words hero + rock. */
function words(value: string): string[] {
  return value
    .split(/[_\-. ]+/)
    .flatMap((w) => w.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/))
    .filter(Boolean)
}

const capital = (w: string) => {
  const rest = w.slice(1)
  // "HERO" becomes "Hero"; the inner capitals of a mixed word are left alone.
  return w[0].toUpperCase() + (w === w.toUpperCase() ? rest.toLowerCase() : rest)
}

export function toStyle(value: string, style: WordStyle, separator: string): string {
  if (style === 'any') return value.replace(/\s+/g, separator)
  const w = words(value)
  if (!w.length) return ''
  switch (style) {
    case 'snake':
      return w.map((x) => x.toLowerCase()).join('_')
    case 'kebab':
      return w.map((x) => x.toLowerCase()).join('-')
    case 'lower':
      return w.join('').toLowerCase()
    case 'upper':
      return w.join('').toUpperCase()
    case 'pascal':
      return w.map(capital).join('')
    case 'camel':
      return w.map((x, i) => (i ? capital(x) : x.toLowerCase())).join('')
  }
}

/** The first separator the pattern itself writes, or '_'. */
export function ruleSeparator(parts: readonly Part[]): string {
  for (const p of parts) {
    const found = p.type === 'literal' ? [...p.text.slice(0, p.text.length - p.extFrom)].find((c) => c !== '.' && SEPARATORS.includes(c)) : p.sep !== '.' ? p.sep : ''
    if (found && found !== ' ') return found
  }
  return '_'
}

/**
 * A name built from the pattern and the pieces of `name`, or null when the name cannot be read
 * that way. The caller must still check the result against the whole rule.
 */
export function rebuildName(compiled: CompiledPattern, name: string): string | null {
  const relax = { case: true, separators: true, padding: true }
  const found = compiled.matchRelaxed(name, relax)
  if (!found) return null
  const separator = ruleSeparator(compiled.parts)
  const dot = name.lastIndexOf('.')
  let out = ''
  for (const p of compiled.parts) {
    if (p.type === 'literal') {
      out += p.text
      continue
    }
    const value = Object.hasOwn(found, p.name) ? found[p.name] : undefined
    if (value === undefined) {
      if (p.optional) continue
      return null
    }
    let piece: string
    if (p.ext) piece = value // matches in any case already; the user's own spelling stays
    else if (p.kind === 'word') piece = toStyle(value, p.style, separator)
    else if (p.kind === 'number') {
      const digits = /\d+/.exec(value)?.[0]
      if (!digits) return null
      piece = p.prefix + digits.padStart(p.pad, '0') + p.suffix
    } else {
      const choice = p.choices.find((c) => c.toLowerCase() === value.toLowerCase())
      if (!choice) return null
      piece = choice
    }
    if (!piece) return null
    out += p.sep + piece
  }
  // The pattern's extension literal is written as the pattern spells it; keep the user's.
  const outDot = out.lastIndexOf('.')
  if (dot > 0 && outDot > 0 && out.slice(outDot).toLowerCase() === name.slice(dot).toLowerCase()) out = out.slice(0, outDot) + name.slice(dot)
  return out
}
