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
}

export const TEXT_LANGUAGE_LABELS: Record<TextLanguage, string> = {
  json: 'JSON',
  xml: 'XML',
  yaml: 'YAML',
  toml: 'TOML',
  ini: 'INI / Config',
  csv: 'CSV / TSV',
  markdown: 'Markdown',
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

function scanQuoted(line: string, start: number, quote: string, allowBackslashEscape: boolean): number {
  let i = start + 1
  while (i < line.length) {
    const ch = line[i]
    if (allowBackslashEscape && ch === '\\') {
      i += 2
      continue
    }
    if (ch === quote) return i + 1
    i++
  }
  return line.length
}

function scanNumber(line: string, start: number): number {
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
  if (line[i] === '-' && isDigit(line[i + 1] ?? '')) {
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
      const end = scanNumber(segment, i)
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

  const lines: TokenizedLine[] = slice.map((raw, idx) => {
    const lineNumber = idx + 1
    if (raw.length > maxLineChars && language !== 'plain') {
      const headRaw = raw.slice(0, maxLineChars)
      const tailRaw = raw.slice(maxLineChars)
      const headRes = tokenizeSingleLine(headRaw, language, csvDelimiter, idx === 0, jsonInBlock, xmlState, mdInFence)
      jsonInBlock = headRes.jsonInBlock
      xmlState = headRes.xmlState
      mdInFence = headRes.mdInFence
      const capped = capLineTokens(headRes.tokens, maxTokensPerLine)
      pushToken(capped, 'plain', tailRaw)
      return { lineNumber, tokens: capped }
    }
    const res = tokenizeSingleLine(raw, language, csvDelimiter, idx === 0, jsonInBlock, xmlState, mdInFence)
    jsonInBlock = res.jsonInBlock
    xmlState = res.xmlState
    mdInFence = res.mdInFence
    return { lineNumber, tokens: capLineTokens(res.tokens, maxTokensPerLine) }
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
): { tokens: SyntaxToken[]; jsonInBlock: boolean; xmlState: XmlState; mdInFence: boolean } {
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
    case 'plain':
    default:
      tokens = raw ? [{ kind: 'plain', text: raw }] : []
      break
  }
  return { tokens, jsonInBlock, xmlState, mdInFence }
}
