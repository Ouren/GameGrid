/**
 * A cheap, linear pre-check for GitHub Markdown before the real parser runs (contract §6). The
 * parser (micromark) is synchronous and grows much faster than linearly on deep container nesting,
 * on floods of emphasis delimiters or brackets, and on many lines: a 64 KB issue body could block
 * the app for minutes (lead S2 review, blockers 7 and 8). Text that fails this check is shown
 * through the plain fallback (remoteText.bodyToDoc), which is linear: remote text is never refused,
 * only not formatted.
 *
 * The limits sit far above real issue bodies. They were measured against the real parser so that
 * any body that passes parses in under 200 ms (tests/int/tasks-markdown-parse.int.spec.ts).
 */

export const GUARD_LIMITS = {
  /** UTF-16 units of Markdown OUTSIDE fenced code blocks (fences parse cheaply). */
  maxWeight: 20 * 1024,
  /** Lines outside fenced code blocks: the parser pays per line, whatever the line holds. */
  maxLines: 1500,
  /** Containers (">" and list markers) one line may open. */
  maxLineNesting: 6,
  /** Columns of indentation before a ">" or list marker. */
  maxMarkerIndent: 24,
  /** Lines that open a container, and lines that open 2 or more. */
  maxContainerLines: 600,
  maxDeepLines: 120,
  /** Emphasis delimiters (* _ ~) in one paragraph, and in all. */
  maxParagraphDelimiters: 500,
  maxDelimiters: 2500,
  /** Link and image brackets ([ and ]) in one paragraph, and in all. */
  maxParagraphBrackets: 250,
  maxBrackets: 1200,
  /** Raw HTML openers (<) and code spans (`) in all. */
  maxAngles: 1500,
  maxBackticks: 1500,
  /** Table cell separators (|) in all: big tables are the costliest common shape. */
  maxPipes: 2400,
} as const

const LIST_MARKER = /^(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)/

/** How many containers a line opens, and the indentation before the first one. */
function lineNesting(line: string): { depth: number; indent: number } {
  let i = 0
  let indent = 0
  let depth = 0
  let first = true
  while (i < line.length) {
    // Indentation (a tab counts as 4 columns).
    let cols = 0
    while (i < line.length && (line[i] === ' ' || line[i] === '\t')) {
      cols += line[i] === '\t' ? 4 : 1
      i++
    }
    if (line[i] === '>') {
      if (first) indent = cols
      first = false
      depth++
      i++
      continue
    }
    const m = LIST_MARKER.exec(line.slice(i, i + 12))
    if (!m) break
    if (first) indent = cols
    first = false
    depth++
    i += m[0].length
  }
  return { depth, indent }
}

/** Whether the real parser may run on `md` (already cut to the 64 KB maximum). */
export function markdownIsTame(md: string): boolean {
  const L = GUARD_LIMITS
  let weight = 0
  let lines = 0
  let containerLines = 0
  let deepLines = 0
  let angles = 0
  let backticks = 0
  let pipes = 0
  let delimiters = 0
  let brackets = 0
  let paraDelimiters = 0
  let paraBrackets = 0
  // What looks like a fenced code block counts at a quarter: fences parse cheaply, but this check does
  // not follow CommonMark's fence rules (closer length, info strings, HTML blocks), so a fake fence
  // must never hide text from it (lead S2 review round 3). The worker's time limit is the real bound.
  let fenced = false
  // micromark ends a line at \r\n, \n and a lone \r: so does this check.
  for (const line of md.split(/\r\n|\r|\n/)) {
    if (/^ {0,3}(```|~~~)/.test(line)) fenced = !fenced
    const w = fenced ? 0.25 : 1
    weight += (line.length + 1) * w
    lines += w
    if (weight > L.maxWeight || lines > L.maxLines) return false
    if (!line.trim()) {
      paraDelimiters = 0
      paraBrackets = 0
      continue
    }
    // Nesting counts in full everywhere: a deep line is costly whatever surrounds it.
    const { depth, indent } = lineNesting(line)
    if (depth > L.maxLineNesting) return false
    if (depth > 0 && indent > L.maxMarkerIndent) return false
    if (depth >= 1 && (containerLines += w) > L.maxContainerLines) return false
    if (depth >= 2 && (deepLines += w) > L.maxDeepLines) return false
    for (let i = 0; i < line.length; i++) {
      const c = line.charCodeAt(i)
      if (c === 42 || c === 95 || c === 126) {
        // * _ ~
        delimiters += w
        paraDelimiters += w
      } else if (c === 91 || c === 93) {
        // [ ]
        brackets += w
        paraBrackets += w
      } else if (c === 60) angles += w // <
      else if (c === 96) backticks += w // `
      else if (c === 124) pipes += w // |
    }
    if (paraDelimiters > L.maxParagraphDelimiters || delimiters > L.maxDelimiters) return false
    if (paraBrackets > L.maxParagraphBrackets || brackets > L.maxBrackets) return false
    if (angles > L.maxAngles || backticks > L.maxBackticks || pipes > L.maxPipes) return false
  }
  return true
}
