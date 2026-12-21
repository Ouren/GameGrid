/**
 * Clean-room, zero-dependency syntax tokenizer and format registry for non-code structured text,
 * configuration, markup, and document files. Pure module: no filesystem, no DOM, no code parsers.
 */

import { TEXT_EXT_TO_LANGUAGE, textLanguageForExt, type TextLanguage } from '@/lib/fileFormats'

export const TEXT_PREVIEW_SLICE_BYTES = 256 * 1024
export const TEXT_PREVIEW_MAX_LINES = 4000
export const TEXT_PREVIEW_MAX_LINE_CHARS = 4000
export const TEXT_PREVIEW_MAX_TOKENS_PER_LINE = 250

export { TEXT_EXT_TO_LANGUAGE, textLanguageForExt, type TextLanguage }

export type SyntaxTokenKind =
  | 'plain'
  | 'key'
  | 'keyword'
  | 'type'
  | 'string'
  | 'number'
  | 'boolean'
  | 'null'
  | 'tag'
  | 'attr'
  | 'comment'
  | 'punctuation'
  | 'section'
  | 'heading'

export interface SyntaxToken {
  kind: SyntaxTokenKind
  text: string
}

export interface TokenizedLine {
  lineNumber: number
  tokens: SyntaxToken[]
  /** Original normalized line text, retained so search avoids re-joining tokens on every keystroke. */
  raw?: string
}

export const TEXT_LANGUAGES: readonly TextLanguage[] = [
  'json',
  'xml',
  'yaml',
  'toml',
  'ini',
  'csv',
  'markdown',
  'gdscript',
  'csharp',
  'lua',
  'gml',
  'python',
  'javascript',
  'c',
  'shader',
  'css',
  'sql',
  'plain',
]

export const TEXT_LANGUAGE_LABELS: Record<TextLanguage, string> = {
  json: 'JSON',
  xml: 'XML',
  yaml: 'YAML',
  toml: 'TOML',
  ini: 'INI / Config',
  csv: 'CSV / TSV',
  markdown: 'Markdown',
  gdscript: 'GDScript',
  csharp: 'C#',
  lua: 'Lua',
  gml: 'GML',
  python: 'Python',
  javascript: 'JavaScript / TS',
  c: 'C / C++',
  shader: 'Shader',
  css: 'CSS / USS',
  sql: 'SQL',
  plain: 'Plain text',
}

/** Removes the duplicated extension map — derived from the unified File Format Catalog. */

/**
 * Samples the leading bytes of a fetched slice to reject binary payloads (NUL bytes or excessive
 * non-whitespace ASCII control bytes) before decoding as UTF-8 text.
 */
export function looksBinary(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 8192)
  if (limit === 0) return false
  let control = 0
  for (let i = 0; i < limit; i++) {
    const b = bytes[i]
    if (b === 0) return true
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c) {
      control++
    }
  }
  return control / limit > 0.15
}

/** Formats valid JSON text using `indent` spaces, or returns `null` if parsing fails. */
export function tryFormatJson(text: string, indent: number): string | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return JSON.stringify(parsed, null, indent)
  } catch {
    return null
  }
}

function pushToken(tokens: SyntaxToken[], kind: SyntaxTokenKind, text: string): void {
  if (!text) return
  const prev = tokens[tokens.length - 1]
  if (prev && prev.kind === kind) {
    prev.text += text
  } else {
    tokens.push({ kind, text })
  }
}

const isWs = (ch: string): boolean => ch === ' ' || ch === '\t'
const isDigit = (ch: string): boolean => ch >= '0' && ch <= '9'
const isWordStart = (ch: string): boolean =>
  (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$'
const isWordCont = (ch: string): boolean => isWordStart(ch) || isDigit(ch) || ch === '-' || ch === '.'
const isXmlNameChar = (ch: string): boolean =>
  isWordCont(ch) || ch === ':' || ch.charCodeAt(0) >= 0x80

/** Linear O(n) split of trailing horizontal whitespace to avoid regex backtracking. */
function splitTrailingWs(s: string): [string, string] {
  let k = s.length
  while (k > 0 && isWs(s[k - 1])) k--
  return k === s.length ? [s, ''] : [s.slice(0, k), s.slice(k)]
}

function scanQuoted(
  line: string,
  start: number,
  quote: string,
  allowBackslashEscape: boolean,
  doubledQuoteEscape = false,
): number {
  let i = start + 1
  while (i < line.length) {
    const ch = line[i]
    if (allowBackslashEscape && ch === '\\') {
      i += 2
      continue
    }
    if (ch === quote) {
      if (doubledQuoteEscape && line[i + 1] === quote) {
        i += 2
        continue
      }
      return i + 1
    }
    i++
  }
  return line.length
}

function scanNumber(line: string, start: number, allowIsoDate = false): number {
  let i = start
  if (line[i] === '-' || line[i] === '+') i++
  if (i >= line.length) return start
  if (line[i] === '0' && (line[i + 1] === 'x' || line[i + 1] === 'X')) {
    i += 2
    const hexStart = i
    while (i < line.length && /[0-9a-fA-F_]/.test(line[i])) i++
    return i > hexStart ? i : start
  }
  if (!isDigit(line[i])) return start
  while (i < line.length && (isDigit(line[i]) || line[i] === '_')) i++
  if (line[i] === '.' && i + 1 < line.length && isDigit(line[i + 1])) {
    i++
    while (i < line.length && (isDigit(line[i]) || line[i] === '_')) i++
  }
  if (line[i] === 'e' || line[i] === 'E') {
    let e = i + 1
    if (line[e] === '+' || line[e] === '-') e++
    if (e < line.length && isDigit(line[e])) {
      i = e
      while (i < line.length && isDigit(line[i])) i++
    }
  }
  // Optional date/time continuation for TOML/YAML ISO timestamps
  if (allowIsoDate && line[i] === '-' && isDigit(line[i + 1] ?? '')) {
    while (i < line.length && /[0-9T:.\-+Zz]/.test(line[i])) i++
  }
  return i
}

function tokenizeJsonLine(line: string, inBlockComment: boolean): { tokens: SyntaxToken[]; inBlockComment: boolean } {
  const tokens: SyntaxToken[] = []
  let i = 0
  while (i < line.length) {
    if (inBlockComment) {
      const end = line.indexOf('*/', i)
      if (end === -1) {
        pushToken(tokens, 'comment', line.slice(i))
        return { tokens, inBlockComment: true }
      }
      pushToken(tokens, 'comment', line.slice(i, end + 2))
      i = end + 2
      inBlockComment = false
      continue
    }
    const ch = line[i]
    if (isWs(ch)) {
      let j = i + 1
      while (j < line.length && isWs(line[j])) j++
      pushToken(tokens, 'plain', line.slice(i, j))
      i = j
      continue
    }
    if (ch === '/' && line[i + 1] === '/') {
      pushToken(tokens, 'comment', line.slice(i))
      break
    }
    if (ch === '/' && line[i + 1] === '*') {
      const end = line.indexOf('*/', i + 2)
      if (end === -1) {
        pushToken(tokens, 'comment', line.slice(i))
        inBlockComment = true
        break
      }
      pushToken(tokens, 'comment', line.slice(i, end + 2))
      i = end + 2
      continue
    }
    if (ch === '"' || ch === "'") {
      const end = scanQuoted(line, i, ch, true)
      let look = end
      while (look < line.length && isWs(line[look])) look++
      const kind: SyntaxTokenKind = line[look] === ':' ? 'key' : 'string'
      pushToken(tokens, kind, line.slice(i, end))
      i = end
      continue
    }
    if ('{}[],:'.includes(ch)) {
      pushToken(tokens, 'punctuation', ch)
      i++
      continue
    }
    if (ch === '-' || isDigit(ch)) {
      const end = scanNumber(line, i)
      if (end > i) {
        pushToken(tokens, 'number', line.slice(i, end))
        i = end
        continue
      }
    }
    if (isWordStart(ch)) {
      let j = i + 1
      while (j < line.length && isWordCont(line[j])) j++
      const word = line.slice(i, j)
      let look = j
      while (look < line.length && isWs(line[look])) look++
      if (line[look] === ':') {
        pushToken(tokens, 'key', word)
      } else if (word === 'true' || word === 'false') {
        pushToken(tokens, 'boolean', word)
      } else if (word === 'null') {
        pushToken(tokens, 'null', word)
      } else if (word === 'Infinity' || word === 'NaN') {
        pushToken(tokens, 'number', word)
      } else {
        pushToken(tokens, 'plain', word)
      }
      i = j
      continue
    }
    pushToken(tokens, 'plain', ch)
    i++
  }
  return { tokens, inBlockComment }
}

interface XmlState {
  inComment: boolean
  inCdata: boolean
  inTag: boolean
}

function tokenizeXmlLine(line: string, state: XmlState): { tokens: SyntaxToken[]; state: XmlState } {
  const tokens: SyntaxToken[] = []
  let i = 0
  let { inComment, inCdata, inTag } = state

  while (i < line.length) {
    if (inComment) {
      const end = line.indexOf('-->', i)
      if (end === -1) {
        pushToken(tokens, 'comment', line.slice(i))
        return { tokens, state: { inComment: true, inCdata: false, inTag: false } }
      }
      pushToken(tokens, 'comment', line.slice(i, end + 3))
      i = end + 3
      inComment = false
      continue
    }
    if (inCdata) {
      const end = line.indexOf(']]>', i)
      if (end === -1) {
        pushToken(tokens, 'string', line.slice(i))
        return { tokens, state: { inComment: false, inCdata: true, inTag: false } }
      }
      pushToken(tokens, 'string', line.slice(i, end))
      pushToken(tokens, 'punctuation', ']]>')
      i = end + 3
      inCdata = false
      continue
    }
    if (inTag) {
      const ch = line[i]
      if (isWs(ch)) {
        let j = i + 1
        while (j < line.length && isWs(line[j])) j++
        pushToken(tokens, 'plain', line.slice(i, j))
        i = j
        continue
      }
      if (ch === '>' || (ch === '/' && line[i + 1] === '>') || (ch === '?' && line[i + 1] === '>')) {
        const len = ch === '>' ? 1 : 2
        pushToken(tokens, 'punctuation', line.slice(i, i + len))
        i += len
        inTag = false
        continue
      }
      if (ch === '=' || ch === '/') {
        pushToken(tokens, 'punctuation', ch)
        i++
        continue
      }
      if (ch === '"' || ch === "'") {
        // XML does not escape quotes with backslashes (Windows paths end with `\`).
        const end = scanQuoted(line, i, ch, false)
        pushToken(tokens, 'string', line.slice(i, end))
        i = end
        continue
      }
      if (isXmlNameChar(ch)) {
        let j = i + 1
        while (j < line.length && isXmlNameChar(line[j])) j++
        pushToken(tokens, 'attr', line.slice(i, j))
        i = j
        continue
      }
      pushToken(tokens, 'punctuation', ch)
      i++
      continue
    }

    const ch = line[i]
    if (line.startsWith('<!--', i)) {
      const end = line.indexOf('-->', i + 4)
      if (end === -1) {
        pushToken(tokens, 'comment', line.slice(i))
        inComment = true
        break
      }
      pushToken(tokens, 'comment', line.slice(i, end + 3))
      i = end + 3
      continue
    }
    if (line.startsWith('<![CDATA[', i)) {
      pushToken(tokens, 'punctuation', '<![CDATA[')
      i += 9
      const end = line.indexOf(']]>', i)
      if (end === -1) {
        pushToken(tokens, 'string', line.slice(i))
        inCdata = true
        break
      }
      pushToken(tokens, 'string', line.slice(i, end))
      pushToken(tokens, 'punctuation', ']]>')
      i = end + 3
      continue
    }
    if (ch === '<') {
      const prefix = line.startsWith('</', i) ? '</' : line.startsWith('<?', i) ? '<?' : line.startsWith('<!', i) ? '<!' : '<'
      pushToken(tokens, 'punctuation', prefix)
      i += prefix.length
      if (i < line.length && isXmlNameChar(line[i])) {
        let j = i + 1
        while (j < line.length && isXmlNameChar(line[j])) j++
        pushToken(tokens, prefix === '<!' ? 'section' : 'tag', line.slice(i, j))
        i = j
      }
      inTag = true
      continue
    }
    if (ch === '&') {
      const semi = line.indexOf(';', i + 1)
      if (semi !== -1 && semi - i <= 12 && /^&(?:#x[0-9a-fA-F]+|#\d+|[a-zA-Z][\w-]*);$/.test(line.slice(i, semi + 1))) {
        pushToken(tokens, 'attr', line.slice(i, semi + 1))
        i = semi + 1
        continue
      }
    }
    const nextSpecial = line.indexOf('<', i)
    const nextAmp = line.indexOf('&', i)
    let stop = line.length
    if (nextSpecial !== -1) stop = Math.min(stop, nextSpecial)
    if (nextAmp !== -1 && nextAmp > i) stop = Math.min(stop, nextAmp)
    if (stop === i) stop = i + 1
    pushToken(tokens, 'plain', line.slice(i, stop))
    i = stop
  }

  return { tokens, state: { inComment, inCdata, inTag } }
}

function tokenizeScalarText(tokens: SyntaxToken[], segment: string, commentChars: string): void {
  let i = 0
  while (i < segment.length) {
    const ch = segment[i]
    if (isWs(ch)) {
      let j = i + 1
      while (j < segment.length && isWs(segment[j])) j++
      pushToken(tokens, 'plain', segment.slice(i, j))
      i = j
      continue
    }
    if (commentChars.includes(ch) && (i === 0 || isWs(segment[i - 1]))) {
      pushToken(tokens, 'comment', segment.slice(i))
      break
    }
    if (ch === '"' || ch === "'") {
      const end = scanQuoted(segment, i, ch, ch !== "'")
      pushToken(tokens, 'string', segment.slice(i, end))
      i = end
      continue
    }
    if ('{}[](),'.includes(ch)) {
      pushToken(tokens, 'punctuation', ch)
      i++
      continue
    }
    if ((ch === '-' || ch === '+' || isDigit(ch)) && (i === 0 || isWs(segment[i - 1]) || '[:,='.includes(segment[i - 1]))) {
      const end = scanNumber(segment, i, true)
      if (end > i && (end === segment.length || isWs(segment[end]) || ',]}#;'.includes(segment[end]))) {
        pushToken(tokens, 'number', segment.slice(i, end))
        i = end
        continue
      }
    }
    if (ch === '&' || ch === '*') {
      let j = i + 1
      while (j < segment.length && !isWs(segment[j]) && !',]}'.includes(segment[j])) j++
      if (j > i + 1) {
        pushToken(tokens, 'attr', segment.slice(i, j))
        i = j
        continue
      }
    }
    if (ch === '!' && i + 1 < segment.length && !isWs(segment[i + 1])) {
      let j = i + 1
      while (j < segment.length && !isWs(segment[j])) j++
      pushToken(tokens, 'tag', segment.slice(i, j))
      i = j
      continue
    }
    if (isWordStart(ch)) {
      let j = i + 1
      while (j < segment.length && isWordCont(segment[j])) j++
      const word = segment.slice(i, j)
      const lower = word.toLowerCase()
      const next = segment[j]
      const atBound = j === segment.length || isWs(next) || ',]}'.includes(next)
      if (atBound && (lower === 'true' || lower === 'false' || lower === 'yes' || lower === 'no' || lower === 'on' || lower === 'off')) {
        pushToken(tokens, 'boolean', word)
      } else if (atBound && (lower === 'null' || word === 'nil')) {
        pushToken(tokens, 'null', word)
      } else {
        pushToken(tokens, 'plain', word)
      }
      i = j
      continue
    }
    pushToken(tokens, 'plain', ch)
    i++
  }
}

function findUnquotedSeparator(line: string, start: number, sep: string, requireSpaceAfter: boolean): number {
  let quote: string | null = null
  for (let i = start; i < line.length; i++) {
    const ch = line[i]
    if (quote) {
      if (ch === '\\' && quote !== "'") {
        i++
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '#' || ch === ';') {
      if (i === start || isWs(line[i - 1])) return -1
    }
    if (ch === sep) {
      if (!requireSpaceAfter || i + 1 === line.length || isWs(line[i + 1])) {
        return i
      }
    }
  }
  return -1
}

function tokenizeYamlLine(line: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = []
  let i = 0
  while (i < line.length && isWs(line[i])) i++
  if (i > 0) pushToken(tokens, 'plain', line.slice(0, i))
  if (i >= line.length) return tokens

  if (line[i] === '#') {
    pushToken(tokens, 'comment', line.slice(i))
    return tokens
  }
  if (line.startsWith('%', i) && i === 0) {
    pushToken(tokens, 'section', line.slice(i))
    return tokens
  }
  const trimmedRest = line.slice(i)
  if (/^(---|\.\.\.)(\s*(#.*)?)?$/.test(trimmedRest)) {
    const hash = trimmedRest.indexOf('#')
    if (hash === -1) {
      pushToken(tokens, 'section', trimmedRest)
    } else {
      pushToken(tokens, 'section', trimmedRest.slice(0, hash))
      pushToken(tokens, 'comment', trimmedRest.slice(hash))
    }
    return tokens
  }
  if (line[i] === '-' && (i + 1 === line.length || isWs(line[i + 1]))) {
    pushToken(tokens, 'punctuation', '-')
    i++
    let ws = i
    while (ws < line.length && isWs(line[ws])) ws++
    if (ws > i) pushToken(tokens, 'plain', line.slice(i, ws))
    i = ws
    if (i >= line.length) return tokens
  }

  const colon = findUnquotedSeparator(line, i, ':', true)
  if (colon > i && line[i] !== '[' && line[i] !== '{') {
    const keyPart = line.slice(i, colon)
    const [cleanKey, trailing] = splitTrailingWs(keyPart)
    if (cleanKey.startsWith('[')) {
      tokenizeScalarText(tokens, keyPart, '#')
    } else {
      pushToken(tokens, 'key', cleanKey)
      if (trailing) pushToken(tokens, 'plain', trailing)
      pushToken(tokens, 'punctuation', ':')
      const after = line.slice(colon + 1)
      if (after.trim() === '~') {
        const wsEnd = after.indexOf('~')
        pushToken(tokens, 'plain', after.slice(0, wsEnd))
        pushToken(tokens, 'null', '~')
        pushToken(tokens, 'plain', after.slice(wsEnd + 1))
      } else {
        tokenizeScalarText(tokens, after, '#')
      }
      return tokens
    }
  }

  tokenizeScalarText(tokens, line.slice(i), '#')
  return tokens
}

function tokenizeTomlLine(line: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = []
  let i = 0
  while (i < line.length && isWs(line[i])) i++
  if (i > 0) pushToken(tokens, 'plain', line.slice(0, i))
  if (i >= line.length) return tokens

  if (line[i] === '#') {
    pushToken(tokens, 'comment', line.slice(i))
    return tokens
  }
  if (line[i] === '[') {
    const hash = findUnquotedComment(line, i, '#')
    const head = hash === -1 ? line.slice(i) : line.slice(i, hash)
    const closeIdx = head.lastIndexOf(']')
    if (closeIdx > 0) {
      pushToken(tokens, 'section', head.slice(0, closeIdx + 1))
      if (closeIdx + 1 < head.length) pushToken(tokens, 'plain', head.slice(closeIdx + 1))
      if (hash !== -1) pushToken(tokens, 'comment', line.slice(hash))
      return tokens
    }
  }

  const eq = findUnquotedSeparator(line, i, '=', false)
  if (eq > i) {
    const [cleanKey, trailing] = splitTrailingWs(line.slice(i, eq))
    pushToken(tokens, 'key', cleanKey)
    if (trailing) pushToken(tokens, 'plain', trailing)
    pushToken(tokens, 'punctuation', '=')
    tokenizeScalarText(tokens, line.slice(eq + 1), '#')
    return tokens
  }

  tokenizeScalarText(tokens, line.slice(i), '#')
  return tokens
}

function findUnquotedComment(line: string, start: number, commentChars: string): number {
  let quote: string | null = null
  for (let i = start; i < line.length; i++) {
    const ch = line[i]
    if (quote) {
      if (ch === '\\' && quote !== "'") {
        i++
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (commentChars.includes(ch) && (i === start || isWs(line[i - 1]))) {
      return i
    }
  }
  return -1
}

function tokenizeIniLine(line: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = []
  let i = 0
  while (i < line.length && isWs(line[i])) i++
  if (i > 0) pushToken(tokens, 'plain', line.slice(0, i))
  if (i >= line.length) return tokens

  if (line[i] === ';' || line[i] === '#') {
    pushToken(tokens, 'comment', line.slice(i))
    return tokens
  }
  if (line[i] === '[') {
    const commentIdx = findUnquotedComment(line, i, ';#')
    const head = commentIdx === -1 ? line.slice(i) : line.slice(i, commentIdx)
    const closeIdx = head.lastIndexOf(']')
    if (closeIdx > 0) {
      pushToken(tokens, 'section', head.slice(0, closeIdx + 1))
      if (closeIdx + 1 < head.length) pushToken(tokens, 'plain', head.slice(closeIdx + 1))
      if (commentIdx !== -1) pushToken(tokens, 'comment', line.slice(commentIdx))
      return tokens
    }
  }

  const eq = findUnquotedSeparator(line, i, '=', false)
  const sep = eq > i ? eq : findUnquotedSeparator(line, i, ':', false)
  if (sep > i) {
    const [cleanKey, trailing] = splitTrailingWs(line.slice(i, sep))
    pushToken(tokens, 'key', cleanKey)
    if (trailing) pushToken(tokens, 'plain', trailing)
    pushToken(tokens, 'punctuation', line[sep])
    tokenizeScalarText(tokens, line.slice(sep + 1), ';#')
    return tokens
  }

  tokenizeScalarText(tokens, line.slice(i), ';#')
  return tokens
}

const CSV_CYCLE: readonly SyntaxTokenKind[] = ['key', 'string', 'number', 'attr']

function tokenizeCsvLine(line: string, delimiter: string, isHeader: boolean): SyntaxToken[] {
  const tokens: SyntaxToken[] = []
  let i = 0
  let col = 0
  while (i < line.length) {
    if (line[i] === delimiter) {
      pushToken(tokens, 'punctuation', delimiter)
      i++
      col++
      continue
    }
    const kind: SyntaxTokenKind = isHeader ? 'heading' : CSV_CYCLE[col % CSV_CYCLE.length]
    if (line[i] === '"') {
      let j = i + 1
      while (j < line.length) {
        if (line[j] === '"' && line[j + 1] === '"') {
          j += 2
          continue
        }
        if (line[j] === '"') {
          j++
          break
        }
        j++
      }
      pushToken(tokens, kind, line.slice(i, j))
      i = j
    } else {
      const next = line.indexOf(delimiter, i)
      const end = next === -1 ? line.length : next
      pushToken(tokens, kind, line.slice(i, end))
      i = end
    }
  }
  return tokens
}

function tokenizeMarkdownInline(line: string, tokens: SyntaxToken[]): void {
  let i = 0
  while (i < line.length) {
    if (line[i] === '`') {
      const close = line.indexOf('`', i + 1)
      if (close !== -1) {
        pushToken(tokens, 'string', line.slice(i, close + 1))
        i = close + 1
        continue
      }
    }
    if (line[i] === '[') {
      const closeBracket = line.indexOf(']', i + 1)
      if (closeBracket !== -1 && line[closeBracket + 1] === '(') {
        const closeParen = line.indexOf(')', closeBracket + 2)
        if (closeParen !== -1) {
          pushToken(tokens, 'key', line.slice(i, closeBracket + 1))
          pushToken(tokens, 'attr', line.slice(closeBracket + 1, closeParen + 1))
          i = closeParen + 1
          continue
        }
      }
    }
    const nextTick = line.indexOf('`', i)
    const nextLink = line.indexOf('[', i)
    let stop = line.length
    if (nextTick !== -1 && nextTick > i) stop = Math.min(stop, nextTick)
    if (nextLink !== -1 && nextLink > i) stop = Math.min(stop, nextLink)
    if (stop === i) stop = i + 1
    pushToken(tokens, 'plain', line.slice(i, stop))
    i = stop
  }
}

function tokenizeMarkdownLine(line: string, inFence: boolean): { tokens: SyntaxToken[]; inFence: boolean } {
  const tokens: SyntaxToken[] = []
  const trimmed = line.trimStart()
  if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
    pushToken(tokens, 'section', line)
    return { tokens, inFence: !inFence }
  }
  if (inFence) {
    pushToken(tokens, 'string', line)
    return { tokens, inFence: true }
  }
  if (/^#{1,6}(\s|$)/.test(trimmed)) {
    pushToken(tokens, 'heading', line)
    return { tokens, inFence: false }
  }
  if (trimmed.startsWith('>')) {
    pushToken(tokens, 'comment', line)
    return { tokens, inFence: false }
  }
  if (/^([-*_])\1{2,}\s*$/.test(trimmed)) {
    pushToken(tokens, 'section', line)
    return { tokens, inFence: false }
  }
  const bullet = line.match(/^(\s*(?:[-+*]|\d+\.)\s+)(.*)$/)
  if (bullet) {
    pushToken(tokens, 'punctuation', bullet[1])
    tokenizeMarkdownInline(bullet[2], tokens)
    return { tokens, inFence: false }
  }
  tokenizeMarkdownInline(line, tokens)
  return { tokens, inFence: false }
}

export interface TokenizeOptions {
  ext?: string
  maxLineChars?: number
  maxTokensPerLine?: number
}

interface ScriptConfig {
  lineComments: readonly string[]
  blockOpen?: string
  blockClose?: string
  luaLongComments?: boolean
  tripleQuotes?: boolean
  backtickStrings?: boolean
  csharpVerbatimStrings?: boolean
  noBackslashEscapeStrings?: boolean
  regexLiterals?: boolean
  hashDirective?: boolean
  atAnnotation?: boolean
  nodePath?: boolean
  bracketsAttr?: boolean
  caseInsensitive?: boolean
  cssMode?: boolean
  keywords: ReadonlySet<string>
  types: ReadonlySet<string>
  booleans: ReadonlySet<string>
  nulls: ReadonlySet<string>
}

interface ScriptState {
  blockClose: string | null
  tripleQuote: '"""' | "'''" | null
  inTemplate: boolean
  templateBraceDepths: number[]
  canStartRegex: boolean
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'typeof',
  'in',
  'of',
  'new',
  'yield',
  'await',
  'delete',
  'void',
  'instanceof',
  'else',
  'do',
])

const wordSet = (items: string): ReadonlySet<string> => new Set(items.trim().split(/\s+/))

const SCRIPT_CONFIGS: Readonly<Partial<Record<TextLanguage, ScriptConfig>>> = {
  gdscript: {
    lineComments: ['#'],
    tripleQuotes: true,
    atAnnotation: true,
    nodePath: true,
    keywords: wordSet(
      'func class class_name extends var const signal enum static if elif else for while match return pass break continue await yield and or not in is as super self preload load assert void export onready tool master puppet remote sync',
    ),
    types: wordSet(
      'Node Node2D Node3D Control CharacterBody2D CharacterBody3D RigidBody2D RigidBody3D Area2D Area3D StaticBody2D StaticBody3D Sprite2D Sprite3D MeshInstance3D Camera2D Camera3D Resource PackedScene Vector2 Vector3 Vector4 Vector2i Vector3i Transform2D Transform3D Basis Quaternion Color String StringName NodePath Array Dictionary Callable Signal int float bool Variant',
    ),
    booleans: wordSet('true false'),
    nulls: wordSet('null'),
  },
  csharp: {
    lineComments: ['//'],
    blockOpen: '/*',
    blockClose: '*/',
    csharpVerbatimStrings: true,
    hashDirective: true,
    bracketsAttr: true,
    keywords: wordSet(
      'using namespace class struct interface enum record public private protected internal static readonly const virtual override abstract sealed partial async await return if else switch case default for foreach while do break continue try catch finally throw new typeof sizeof nameof is as in out ref var void get set this base null event delegate operator explicit implicit',
    ),
    types: wordSet(
      'string int uint long ulong short ushort byte sbyte float double decimal bool char object dynamic Task List Dictionary HashSet Queue Stack Vector2 Vector3 Vector4 Quaternion Color Matrix4x4 GameObject Transform MonoBehaviour ScriptableObject Component Material Shader Mesh Texture2D Sprite Collider Rigidbody',
    ),
    booleans: wordSet('true false'),
    nulls: wordSet('null'),
  },
  lua: {
    lineComments: ['--'],
    blockOpen: '--[[',
    blockClose: ']]',
    luaLongComments: true,
    keywords: wordSet(
      'and break do else elseif end for function goto if in local not or repeat return then until while export type continue',
    ),
    types: wordSet('string number boolean table thread userdata any unknown never Vector2 Vector3 Color3 CFrame Instance'),
    booleans: wordSet('true false'),
    nulls: wordSet('nil'),
  },
  gml: {
    lineComments: ['//'],
    blockOpen: '/*',
    blockClose: '*/',
    hashDirective: true,
    keywords: wordSet(
      'function var globalvar if else switch case default for while do until repeat with return break continue exit new delete constructor enum try catch finally throw static self other all noone global mod div and or xor not',
    ),
    types: wordSet('real string bool array struct undefined pointer'),
    booleans: wordSet('true false'),
    nulls: wordSet('undefined noone'),
  },
  python: {
    lineComments: ['#'],
    tripleQuotes: true,
    atAnnotation: true,
    keywords: wordSet(
      'def class if elif else for while break continue return pass import from as with try except finally raise yield lambda global nonlocal assert del and or not in is async await match case',
    ),
    types: wordSet('int float str bool bytes list dict tuple set frozenset object Any Optional Union Sequence Mapping Callable'),
    booleans: wordSet('True False'),
    nulls: wordSet('None'),
  },
  javascript: {
    lineComments: ['//'],
    blockOpen: '/*',
    blockClose: '*/',
    backtickStrings: true,
    regexLiterals: true,
    atAnnotation: true,
    keywords: wordSet(
      'function const let var class extends implements interface type enum export import from default return if else switch case for while do break continue try catch finally throw async await new delete typeof keyof instanceof in of as this super static public private protected readonly abstract',
    ),
    types: wordSet('string number boolean bigint symbol object unknown any never void Promise Array Map Set Record Readonly Partial Date RegExp'),
    booleans: wordSet('true false'),
    nulls: wordSet('null undefined'),
  },
  c: {
    lineComments: ['//'],
    blockOpen: '/*',
    blockClose: '*/',
    hashDirective: true,
    keywords: wordSet(
      'if else switch case default for while do break continue return goto struct union enum typedef const volatile static extern register auto inline sizeof alignof class public private protected virtual override template typename namespace using new delete try catch throw constexpr noexcept nullptr explicit operator message service rpc option package syntax repeated optional required oneof',
    ),
    types: wordSet(
      'void char short int long float double signed unsigned bool size_t ssize_t ptrdiff_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t string bytes vector map entity',
    ),
    booleans: wordSet('true false'),
    nulls: wordSet('nullptr NULL'),
  },
  shader: {
    lineComments: ['//'],
    blockOpen: '/*',
    blockClose: '*/',
    hashDirective: true,
    keywords: wordSet(
      'uniform varying attribute in out inout layout struct cbuffer fn let var const return if else for while do break continue discard precision highp mediump lowp flat smooth noperspective Shader Properties SubShader Pass Tags Cull ZWrite ZTest Blend CGPROGRAM ENDCG HLSLPROGRAM ENDHLSL HLSLINCLUDE ENDHLSL',
    ),
    types: wordSet(
      'void bool int uint float double half fixed vec2 vec3 vec4 bvec2 bvec3 bvec4 ivec2 ivec3 ivec4 uvec2 uvec3 uvec4 mat2 mat3 mat4 float2 float3 float4 float2x2 float3x3 float4x4 half2 half3 half4 fixed2 fixed3 fixed4 sampler2D sampler3D samplerCube sampler2DShadow Texture2D Texture3D TextureCube SamplerState RWTexture2D f32 i32 u32',
    ),
    booleans: wordSet('true false'),
    nulls: wordSet(''),
  },
  css: {
    lineComments: [],
    blockOpen: '/*',
    blockClose: '*/',
    atAnnotation: true,
    cssMode: true,
    keywords: wordSet('important from to not and only'),
    types: wordSet('px em rem vh vw deg ms s fr rgb rgba hsl hsla var calc min max clamp url'),
    booleans: wordSet(''),
    nulls: wordSet('none inherit initial unset auto'),
  },
  sql: {
    lineComments: ['--'],
    blockOpen: '/*',
    blockClose: '*/',
    noBackslashEscapeStrings: true,
    caseInsensitive: true,
    keywords: wordSet(
      'select from where join left right inner outer full cross on group order by having insert into values update set delete create table index view trigger alter drop primary key foreign references unique check default constraint as and or not in is like between exists limit offset distinct union all case when then else end asc desc begin commit rollback transaction',
    ),
    types: wordSet('int integer bigint smallint tinyint text varchar char boolean bool real float double numeric decimal blob date time timestamp datetime json jsonb uuid'),
    booleans: wordSet('true false'),
    nulls: wordSet('null'),
  },
}

function isScriptWordCont(ch: string): boolean {
  return isWordStart(ch) || isDigit(ch)
}

function findTripleQuoteEnd(line: string, from: number, delim: '"""' | "'''"): number {
  let i = from
  while (i < line.length) {
    if (line[i] === '\\') {
      i += 2
      continue
    }
    if (line.startsWith(delim, i)) return i
    i++
  }
  return -1
}

function emitSlice(
  tokens: SyntaxToken[],
  kind: SyntaxTokenKind,
  line: string,
  start: number,
  end: number,
  maxEmitChars: number,
): void {
  if (start >= maxEmitChars) return
  const clampedEnd = Math.min(end, maxEmitChars)
  if (clampedEnd > start) pushToken(tokens, kind, line.slice(start, clampedEnd))
}

function scanTemplateLiteral(line: string, from: number): { end: number; reason: 'close' | 'interp' | 'eol' } {
  let i = from
  while (i < line.length) {
    const ch = line[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '`') {
      return { end: i + 1, reason: 'close' }
    }
    if (ch === '$' && line[i + 1] === '{') {
      return { end: i, reason: 'interp' }
    }
    i++
  }
  return { end: line.length, reason: 'eol' }
}

function scanRegexLiteral(line: string, start: number): number | null {
  let i = start + 1
  let inCharClass = false
  while (i < line.length) {
    const ch = line[i]
    if (ch === '\\') {
      if (i + 1 >= line.length) return null
      i += 2
      continue
    }
    if (ch === '[') {
      inCharClass = true
      i++
      continue
    }
    if (ch === ']' && inCharClass) {
      inCharClass = false
      i++
      continue
    }
    if (ch === '/' && !inCharClass) {
      let end = i + 1
      while (end < line.length && /[dgimsuvy]/.test(line[end]!)) end++
      return end
    }
    i++
  }
  return null
}

function matchLuaLongCommentOpen(line: string, start: number): string | null {
  if (!line.startsWith('--[', start)) return null
  let i = start + 3
  while (i < line.length && line[i] === '=') i++
  if (line[i] !== '[') return null
  return `]${'='.repeat(i - (start + 3))}]`
}

function tokenizeScriptLine(
  line: string,
  cfg: ScriptConfig,
  state: ScriptState,
  maxEmitChars = line.length,
): { tokens: SyntaxToken[]; state: ScriptState } {
  const tokens: SyntaxToken[] = []
  let i = 0
  let { blockClose, tripleQuote, inTemplate, canStartRegex } = state
  const templateBraceDepths = [...state.templateBraceDepths]
  let firstNonWs = 0
  while (firstNonWs < line.length && isWs(line[firstNonWs]!)) firstNonWs++

  while (i < line.length) {
    if (blockClose) {
      const end = line.indexOf(blockClose, i)
      if (end === -1) {
        emitSlice(tokens, 'comment', line, i, line.length, maxEmitChars)
        return { tokens, state: { blockClose, tripleQuote: null, inTemplate: false, templateBraceDepths, canStartRegex } }
      }
      emitSlice(tokens, 'comment', line, i, end + blockClose.length, maxEmitChars)
      i = end + blockClose.length
      blockClose = null
      continue
    }

    if (tripleQuote) {
      const end = findTripleQuoteEnd(line, i, tripleQuote)
      if (end === -1) {
        emitSlice(tokens, 'string', line, i, line.length, maxEmitChars)
        return { tokens, state: { blockClose: null, tripleQuote, inTemplate: false, templateBraceDepths, canStartRegex: false } }
      }
      emitSlice(tokens, 'string', line, i, end + 3, maxEmitChars)
      i = end + 3
      tripleQuote = null
      canStartRegex = false
      continue
    }

    if (inTemplate) {
      const { end, reason } = scanTemplateLiteral(line, i)
      emitSlice(tokens, 'string', line, i, end, maxEmitChars)
      if (reason === 'eol') {
        return { tokens, state: { blockClose: null, tripleQuote: null, inTemplate: true, templateBraceDepths, canStartRegex: false } }
      }
      if (reason === 'interp') {
        emitSlice(tokens, 'punctuation', line, end, end + 2, maxEmitChars)
        templateBraceDepths.push(0)
        inTemplate = false
        canStartRegex = true
        i = end + 2
        continue
      }
      i = end
      inTemplate = false
      canStartRegex = false
      continue
    }

    const ch = line[i]!
    if (isWs(ch)) {
      let j = i + 1
      while (j < line.length && isWs(line[j]!)) j++
      emitSlice(tokens, 'plain', line, i, j, maxEmitChars)
      i = j
      continue
    }

    if (cfg.luaLongComments) {
      const closeDelim = matchLuaLongCommentOpen(line, i)
      if (closeDelim) {
        const openLen = closeDelim.length + 2
        const end = line.indexOf(closeDelim, i + openLen)
        if (end === -1) {
          emitSlice(tokens, 'comment', line, i, line.length, maxEmitChars)
          blockClose = closeDelim
          break
        }
        emitSlice(tokens, 'comment', line, i, end + closeDelim.length, maxEmitChars)
        i = end + closeDelim.length
        continue
      }
    }

    if (cfg.blockOpen && cfg.blockClose && line.startsWith(cfg.blockOpen, i)) {
      const end = line.indexOf(cfg.blockClose, i + cfg.blockOpen.length)
      if (end === -1) {
        emitSlice(tokens, 'comment', line, i, line.length, maxEmitChars)
        blockClose = cfg.blockClose
        break
      }
      emitSlice(tokens, 'comment', line, i, end + cfg.blockClose.length, maxEmitChars)
      i = end + cfg.blockClose.length
      continue
    }

    let matchedLineComment = false
    for (const lc of cfg.lineComments) {
      if (line.startsWith(lc, i)) {
        emitSlice(tokens, 'comment', line, i, line.length, maxEmitChars)
        matchedLineComment = true
        break
      }
    }
    if (matchedLineComment) break

    if (cfg.hashDirective && ch === '#' && i === firstNonWs) {
      emitSlice(tokens, 'section', line, i, line.length, maxEmitChars)
      break
    }

    if (cfg.regexLiterals && ch === '/' && canStartRegex && line[i + 1] !== '/' && line[i + 1] !== '*') {
      const regexEnd = scanRegexLiteral(line, i)
      if (regexEnd !== null) {
        emitSlice(tokens, 'string', line, i, regexEnd, maxEmitChars)
        i = regexEnd
        canStartRegex = false
        continue
      }
    }

    if (cfg.tripleQuotes && (line.startsWith('"""', i) || line.startsWith("'''", i))) {
      const delim = line.slice(i, i + 3) as '"""' | "'''"
      const end = findTripleQuoteEnd(line, i + 3, delim)
      if (end === -1) {
        emitSlice(tokens, 'string', line, i, line.length, maxEmitChars)
        tripleQuote = delim
        break
      }
      emitSlice(tokens, 'string', line, i, end + 3, maxEmitChars)
      i = end + 3
      canStartRegex = false
      continue
    }

    if (cfg.csharpVerbatimStrings && ch === '@' && line[i + 1] === '"') {
      const end = scanQuoted(line, i + 1, '"', false, true)
      emitSlice(tokens, 'string', line, i, end, maxEmitChars)
      i = end
      canStartRegex = false
      continue
    }

    if (cfg.backtickStrings && ch === '`') {
      const { end, reason } = scanTemplateLiteral(line, i + 1)
      emitSlice(tokens, 'string', line, i, end, maxEmitChars)
      if (reason === 'eol') {
        inTemplate = true
        break
      }
      if (reason === 'interp') {
        emitSlice(tokens, 'punctuation', line, end, end + 2, maxEmitChars)
        templateBraceDepths.push(0)
        canStartRegex = true
        i = end + 2
        continue
      }
      i = end
      canStartRegex = false
      continue
    }

    if (ch === '"' || ch === "'") {
      const noBs = Boolean(cfg.noBackslashEscapeStrings)
      const end = scanQuoted(line, i, ch, !noBs, noBs)
      emitSlice(tokens, 'string', line, i, end, maxEmitChars)
      i = end
      canStartRegex = false
      continue
    }

    if (cfg.atAnnotation && ch === '@' && i + 1 < line.length && isWordStart(line[i + 1]!)) {
      let j = i + 2
      while (j < line.length && (isScriptWordCont(line[j]!) || line[j] === '-')) j++
      emitSlice(tokens, cfg.cssMode ? 'section' : 'attr', line, i, j, maxEmitChars)
      i = j
      canStartRegex = false
      continue
    }

    if (cfg.nodePath && (ch === '$' || ch === '%') && i + 1 < line.length && (isWordStart(line[i + 1]!) || line[i + 1] === '"' || line[i + 1] === "'")) {
      if (line[i + 1] === '"' || line[i + 1] === "'") {
        const end = scanQuoted(line, i + 1, line[i + 1]!, true)
        emitSlice(tokens, 'attr', line, i, end, maxEmitChars)
        i = end
      } else {
        let j = i + 2
        while (j < line.length && (isScriptWordCont(line[j]!) || line[j] === '/')) j++
        emitSlice(tokens, 'attr', line, i, j, maxEmitChars)
        i = j
      }
      canStartRegex = false
      continue
    }

    if (cfg.cssMode && ch === '#' && i + 1 < line.length && /[0-9a-fA-F]/.test(line[i + 1]!)) {
      let j = i + 2
      while (j < line.length && /[0-9a-fA-F]/.test(line[j]!)) j++
      emitSlice(tokens, 'number', line, i, j, maxEmitChars)
      i = j
      canStartRegex = false
      continue
    }

    if (cfg.bracketsAttr && ch === '[' && i === firstNonWs) {
      const close = line.indexOf(']', i + 1)
      if (close > i + 1 && close - i < 80) {
        emitSlice(tokens, 'attr', line, i, close + 1, maxEmitChars)
        i = close + 1
        canStartRegex = true
        continue
      }
    }

    if (isDigit(ch) || (ch === '-' && isDigit(line[i + 1] ?? '') && (i === 0 || '=(:,[{+-*/%<>&|! \t'.includes(line[i - 1]!)))) {
      const end = scanNumber(line, i, false)
      if (end > i) {
        emitSlice(tokens, 'number', line, i, end, maxEmitChars)
        i = end
        canStartRegex = false
        continue
      }
    }

    if (isWordStart(ch)) {
      let j = i + 1
      while (j < line.length && (isScriptWordCont(line[j]!) || (cfg.cssMode && line[j] === '-'))) j++
      const word = line.slice(i, j)
      const cmp = cfg.caseInsensitive ? word.toLowerCase() : word
      if (cfg.cssMode) {
        let look = j
        while (look < line.length && isWs(line[look]!)) look++
        if (line[look] === ':' && line[look + 1] !== ':') emitSlice(tokens, 'key', line, i, j, maxEmitChars)
        else if (cfg.types.has(cmp)) emitSlice(tokens, 'type', line, i, j, maxEmitChars)
        else if (cfg.keywords.has(cmp)) emitSlice(tokens, 'keyword', line, i, j, maxEmitChars)
        else if (cfg.nulls.has(cmp)) emitSlice(tokens, 'null', line, i, j, maxEmitChars)
        else emitSlice(tokens, 'plain', line, i, j, maxEmitChars)
        canStartRegex = false
      } else if (cfg.keywords.has(cmp)) {
        emitSlice(tokens, 'keyword', line, i, j, maxEmitChars)
        canStartRegex = REGEX_PRECEDING_KEYWORDS.has(cmp)
      } else if (cfg.types.has(cmp)) {
        emitSlice(tokens, 'type', line, i, j, maxEmitChars)
        canStartRegex = false
      } else if (cfg.booleans.has(cmp)) {
        emitSlice(tokens, 'boolean', line, i, j, maxEmitChars)
        canStartRegex = false
      } else if (cfg.nulls.has(cmp)) {
        emitSlice(tokens, 'null', line, i, j, maxEmitChars)
        canStartRegex = false
      } else {
        emitSlice(tokens, 'plain', line, i, j, maxEmitChars)
        canStartRegex = false
      }
      i = j
      continue
    }

    if (templateBraceDepths.length > 0 && ch === '{') {
      templateBraceDepths[templateBraceDepths.length - 1]! += 1
      emitSlice(tokens, 'punctuation', line, i, i + 1, maxEmitChars)
      canStartRegex = true
      i++
      continue
    }

    if (templateBraceDepths.length > 0 && ch === '}') {
      const top = templateBraceDepths.length - 1
      emitSlice(tokens, 'punctuation', line, i, i + 1, maxEmitChars)
      i++
      if (templateBraceDepths[top] === 0) {
        templateBraceDepths.pop()
        inTemplate = true
      } else {
        templateBraceDepths[top]! -= 1
        canStartRegex = true
      }
      continue
    }

    if ((ch === '+' || ch === '-') && line[i + 1] === ch) {
      emitSlice(tokens, 'punctuation', line, i, i + 2, maxEmitChars)
      // Preserve canStartRegex so postfix `a++ / b` remains division and prefix `++a` keeps regex context.
      i += 2
      continue
    }

    if ('{}[](),:;.=+-*/%<>!&|^~?'.includes(ch)) {
      emitSlice(tokens, 'punctuation', line, i, i + 1, maxEmitChars)
      canStartRegex = '=(:,[!&|?;{}+-*/%~^<>'.includes(ch)
      i++
      continue
    }

    emitSlice(tokens, 'plain', line, i, i + 1, maxEmitChars)
    canStartRegex = false
    i++
  }

  return { tokens, state: { blockClose, tripleQuote, inTemplate, templateBraceDepths, canStartRegex } }
}

export const TEXT_SEARCH_MAX_MATCHES = 5000

export interface TextSearchMatch {
  index: number
  lineIndex: number
  start: number
  end: number
}

export interface HighlightedSegment {
  kind: SyntaxTokenKind
  text: string
  matchIndex: number | null
  active: boolean
}

function lowerWithOffsetMap(raw: string): { lower: string; origStart: number[]; origEnd: number[] } {
  let lower = ''
  const origStart: number[] = []
  const origEnd: number[] = []
  for (let idx = 0; idx < raw.length; idx++) {
    const code = raw.charCodeAt(idx)
    const isSurrogatePair =
      code >= 0xd800 &&
      code <= 0xdbff &&
      idx + 1 < raw.length &&
      raw.charCodeAt(idx + 1) >= 0xdc00 &&
      raw.charCodeAt(idx + 1) <= 0xdfff
    const charEnd = isSurrogatePair ? idx + 2 : idx + 1
    const lc = raw.slice(idx, charEnd).toLowerCase()
    lower += lc
    for (let k = 0; k < lc.length; k++) {
      origStart.push(idx)
      origEnd.push(charEnd)
    }
    if (isSurrogatePair) idx++
  }
  return { lower, origStart, origEnd }
}

/** Cached lowercase line strings keyed by the `lines` array identity so typing in search avoids re-lowercasing. */
const lowerLineCache = new WeakMap<readonly TokenizedLine[], string[]>()

function getLineRaw(line: TokenizedLine): string {
  if (line.raw !== undefined) return line.raw
  let raw = ''
  for (let t = 0; t < line.tokens.length; t++) raw += line.tokens[t]!.text
  return raw
}

function getLowerLines(lines: readonly TokenizedLine[]): string[] {
  const cached = lowerLineCache.get(lines)
  if (cached) return cached
  const out = new Array<string>(lines.length)
  for (let i = 0; i < lines.length; i++) {
    const raw = getLineRaw(lines[i]!)
    out[i] = raw ? raw.toLowerCase() : ''
  }
  lowerLineCache.set(lines, out)
  return out
}

/** Finds non-overlapping substring matches across tokenized lines, capped at `maxMatches`. */
export function findTextMatches(
  lines: readonly TokenizedLine[],
  query: string,
  opts?: { caseSensitive?: boolean; maxMatches?: number },
): { matches: TextSearchMatch[]; totalMatches: number; truncated: boolean; byLine: Map<number, TextSearchMatch[]> } {
  const matches: TextSearchMatch[] = []
  const byLine = new Map<number, TextSearchMatch[]>()
  if (!query) return { matches, totalMatches: 0, truncated: false, byLine }
  const maxMatches = opts?.maxMatches ?? TEXT_SEARCH_MAX_MATCHES
  const caseSensitive = opts?.caseSensitive ?? false
  const needle = caseSensitive ? query : query.toLowerCase()
  const needleLenChanged = !caseSensitive && needle.length !== query.length
  const step = Math.max(1, needle.length)
  const lowerLines = caseSensitive ? null : getLowerLines(lines)
  let truncated = false

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex]!
    const hay = lowerLines ? lowerLines[lineIndex]! : getLineRaw(line)
    if (!hay) continue
    const raw = caseSensitive ? hay : getLineRaw(line)
    const needsMap = !caseSensitive && (hay.length !== raw.length || needleLenChanged)
    const map = needsMap ? lowerWithOffsetMap(raw) : null
    // Prefer `hay` (`raw.toLowerCase()`) so context-sensitive lowercasing (e.g., Greek final sigma Σ -> ς) matches accurately.
    const searchHay = map && map.origStart.length !== hay.length ? map.lower : hay
    let from = 0
    while (from <= searchHay.length - needle.length) {
      const hit = searchHay.indexOf(needle, from)
      if (hit === -1) break
      if (matches.length >= maxMatches) {
        truncated = true
        return { matches, totalMatches: matches.length, truncated, byLine }
      }
      const start = map ? (map.origStart[hit] ?? hit) : hit
      const end = map ? (map.origEnd[hit + needle.length - 1] ?? hit + needle.length) : hit + needle.length
      const m: TextSearchMatch = { index: matches.length, lineIndex, start, end }
      matches.push(m)
      let bucket = byLine.get(lineIndex)
      if (!bucket) {
        bucket = []
        byLine.set(lineIndex, bucket)
      }
      bucket.push(m)
      from = hit + step
    }
  }

  return { matches, totalMatches: matches.length, truncated, byLine }
}

/** Overlays search match ranges onto syntax tokens without losing token kinds. */
export function splitTokensWithMatches(
  tokens: readonly SyntaxToken[],
  lineMatches: readonly TextSearchMatch[],
  activeMatchIndex: number,
): HighlightedSegment[] {
  if (lineMatches.length === 0) {
    return tokens.map((tok) => ({ kind: tok.kind, text: tok.text, matchIndex: null, active: false }))
  }
  const out: HighlightedSegment[] = []
  let pos = 0
  let mIdx = 0
  for (const tok of tokens) {
    const tokStart = pos
    const tokEnd = pos + tok.text.length
    let cursor = tokStart
    while (mIdx < lineMatches.length && lineMatches[mIdx]!.end <= cursor) mIdx++
    let scan = mIdx
    while (scan < lineMatches.length && lineMatches[scan]!.start < tokEnd) {
      const m = lineMatches[scan]!
      if (m.start > cursor) {
        out.push({ kind: tok.kind, text: tok.text.slice(cursor - tokStart, m.start - tokStart), matchIndex: null, active: false })
      }
      const hitStart = Math.max(cursor, m.start)
      const hitEnd = Math.min(tokEnd, m.end)
      if (hitEnd > hitStart) {
        out.push({
          kind: tok.kind,
          text: tok.text.slice(hitStart - tokStart, hitEnd - tokStart),
          matchIndex: m.index,
          active: m.index === activeMatchIndex,
        })
        cursor = hitEnd
      }
      if (m.end <= tokEnd) scan++
      else break
    }
    if (cursor < tokEnd) {
      out.push({ kind: tok.kind, text: tok.text.slice(cursor - tokStart), matchIndex: null, active: false })
    }
    pos = tokEnd
  }
  return out
}

function capLineTokens(tokens: SyntaxToken[], maxTokens: number): SyntaxToken[] {
  if (tokens.length <= maxTokens) return tokens
  const head = tokens.slice(0, maxTokens)
  let tail = ''
  for (let i = maxTokens; i < tokens.length; i++) tail += tokens[i].text
  if (tail) pushToken(head, 'plain', tail)
  return head
}

/**
 * Splits `text` into bounded lines and emits typed syntax tokens for the given `language`.
 */
export function tokenizeText(
  text: string,
  language: TextLanguage,
  maxLines = TEXT_PREVIEW_MAX_LINES,
  opts?: TokenizeOptions,
): { lines: TokenizedLine[]; totalLines: number; linesTruncated: boolean } {
  const normalized = text.replace(/\r\n?/g, '\n')
  const rawLines = normalized.split('\n')
  const totalLines = rawLines.length
  const cap = Math.max(1, maxLines)
  const linesTruncated = totalLines > cap
  const slice = linesTruncated ? rawLines.slice(0, cap) : rawLines
  const maxLineChars = opts?.maxLineChars ?? TEXT_PREVIEW_MAX_LINE_CHARS
  const maxTokensPerLine = opts?.maxTokensPerLine ?? TEXT_PREVIEW_MAX_TOKENS_PER_LINE
  const extClean = opts?.ext?.trim().replace(/^\./, '').toLowerCase()

  const csvDelimiter =
    language === 'csv'
      ? extClean === 'tsv'
        ? '\t'
        : slice[0]?.includes('\t') && !slice[0].includes(',')
          ? '\t'
          : ','
      : ','

  let jsonInBlock = false
  let xmlState: XmlState = { inComment: false, inCdata: false, inTag: false }
  let mdInFence = false
  let scriptState: ScriptState = {
    blockClose: null,
    tripleQuote: null,
    inTemplate: false,
    templateBraceDepths: [],
    canStartRegex: true,
  }

  const lines: TokenizedLine[] = slice.map((raw, idx) => {
    const lineNumber = idx + 1
    if (raw.length > maxLineChars && language !== 'plain') {
      const tailRaw = raw.slice(maxLineChars)
      const scriptCfg = SCRIPT_CONFIGS[language]
      if (scriptCfg) {
        // Scan full line in one continuous pass so line comments, strings, and split delimiters keep accurate state.
        const fullRes = tokenizeScriptLine(raw, scriptCfg, scriptState, maxLineChars)
        scriptState = fullRes.state
        const capped = capLineTokens(fullRes.tokens, maxTokensPerLine)
        pushToken(capped, 'plain', tailRaw)
        return { lineNumber, tokens: capped, raw }
      }
      const headRaw = raw.slice(0, maxLineChars)
      const headRes = tokenizeSingleLine(headRaw, language, csvDelimiter, idx === 0, jsonInBlock, xmlState, mdInFence, scriptState)
      jsonInBlock = headRes.jsonInBlock
      xmlState = headRes.xmlState
      mdInFence = headRes.mdInFence
      scriptState = headRes.scriptState
      const capped = capLineTokens(headRes.tokens, maxTokensPerLine)
      pushToken(capped, 'plain', tailRaw)
      return { lineNumber, tokens: capped, raw }
    }
    const res = tokenizeSingleLine(raw, language, csvDelimiter, idx === 0, jsonInBlock, xmlState, mdInFence, scriptState)
    jsonInBlock = res.jsonInBlock
    xmlState = res.xmlState
    mdInFence = res.mdInFence
    scriptState = res.scriptState
    return { lineNumber, tokens: capLineTokens(res.tokens, maxTokensPerLine), raw }
  })

  return { lines, totalLines, linesTruncated }
}

function tokenizeSingleLine(
  raw: string,
  language: TextLanguage,
  csvDelimiter: string,
  isFirstLine: boolean,
  jsonInBlock: boolean,
  xmlState: XmlState,
  mdInFence: boolean,
  scriptState: ScriptState,
): { tokens: SyntaxToken[]; jsonInBlock: boolean; xmlState: XmlState; mdInFence: boolean; scriptState: ScriptState } {
  let tokens: SyntaxToken[]
  switch (language) {
    case 'json': {
      const res = tokenizeJsonLine(raw, jsonInBlock)
      jsonInBlock = res.inBlockComment
      tokens = res.tokens
      break
    }
    case 'xml': {
      const res = tokenizeXmlLine(raw, xmlState)
      xmlState = res.state
      tokens = res.tokens
      break
    }
    case 'yaml':
      tokens = tokenizeYamlLine(raw)
      break
    case 'toml':
      tokens = tokenizeTomlLine(raw)
      break
    case 'ini':
      tokens = tokenizeIniLine(raw)
      break
    case 'csv':
      tokens = tokenizeCsvLine(raw, csvDelimiter, isFirstLine)
      break
    case 'markdown': {
      const res = tokenizeMarkdownLine(raw, mdInFence)
      mdInFence = res.inFence
      tokens = res.tokens
      break
    }
    case 'gdscript':
    case 'csharp':
    case 'lua':
    case 'gml':
    case 'python':
    case 'javascript':
    case 'c':
    case 'shader':
    case 'css':
    case 'sql': {
      const cfg = SCRIPT_CONFIGS[language]!
      const res = tokenizeScriptLine(raw, cfg, scriptState)
      scriptState = res.state
      tokens = res.tokens
      break
    }
    case 'plain':
    default:
      tokens = raw ? [{ kind: 'plain', text: raw }] : []
      break
  }
  return { tokens, jsonInBlock, xmlState, mdInFence, scriptState }
}
