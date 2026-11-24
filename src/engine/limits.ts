/** Hard limits for engine parsers. Contract: docs/contracts/step-6-engine.md §1. */
import { EngineParseError, type EngineFormat } from './errors'

export const LIMITS = {
  textBytes: 32 * 1024 * 1024, // .tscn/.tres/.yy/.yyp read cap
  lineChars: 1_000_000,
  depth: 64, // nesting of arrays/dicts/JSON
  sections: 200_000, // Godot sections, GM array items
  unrealHeaderBytes: 8 * 1024 * 1024,
  unrealNames: 200_000,
  unrealImports: 100_000,
  unrealExports: 100_000,
  /** Longest string copied from a file into stored metadata, and most distinct keys in a stored map. */
  storedString: 1024,
  storedKeys: 500,
} as const

/** Cuts an untrusted string to LIMITS.storedString. */
export function capText(s: string): string {
  return s.length > LIMITS.storedString ? s.slice(0, LIMITS.storedString) : s
}

/** Size and longest-line checks for text formats. Linear in the input. */
export function assertTextWithinLimits(format: EngineFormat, text: string, checkLines = true): void {
  if (text.length > LIMITS.textBytes) throw new EngineParseError(format, 'file is too large')
  if (!checkLines) return
  let start = 0
  while (start < text.length) {
    let end = text.indexOf('\n', start)
    if (end < 0) end = text.length
    if (end - start > LIMITS.lineChars) throw new EngineParseError(format, 'a line is too long', start)
    start = end + 1
  }
}
