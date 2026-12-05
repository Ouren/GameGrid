/**
 * The app's own log, for Settings > Diagnostics (docs/contracts/integrations-top5.md §1).
 *
 * Only `<GG_USER_DATA_DIR>/logs/server.log` can be read: app data, never a user folder, and the caller picks a
 * part name, not a path. Every line is redacted here, before it can leave the server. There is no write route.
 * The bytes are read by src/storage/appLog.ts (check:fs-boundary), which takes a fixed name, never a path.
 */
import os from 'node:os'
import { stripVTControlCharacters } from 'node:util'

import { APP_LOG_MAX_BYTES, readAppLogTail, type AppLogTail } from '@/storage/appLog'

/** Just the environment variables read here, so tests can pass a small object. */
type Env = Record<string, string | undefined>

export const LOG_PARTS = ['server'] as const
export type LogPart = (typeof LOG_PARTS)[number]

export const LOG_LIMITS = {
  defaultLines: 300,
  maxLines: 2000,
  /** Most bytes read from the end of the log. */
  maxBytes: APP_LOG_MAX_BYTES,
  /** A longer line is cut, after it has been redacted. */
  maxLineChars: 4000,
} as const

/** Reads the end of a named log. The default is src/storage/appLog.ts; tests pass their own. */
export type TailReader = (name: LogPart, maxBytes: number) => Promise<AppLogTail>

export interface LogTail {
  lines: string[]
  /** True when older lines exist than the ones returned. */
  truncated: boolean
  sizeBytes: number
}

export interface RedactContext {
  /** Exact secret values to remove wherever they appear. */
  secrets: string[]
  /** The user's home folder; shown as `~`. */
  home: string
  /** Compare the home path without regard to case (Windows, macOS). */
  foldCase: boolean
}

const REDACTED = '[redacted]'

export function redactContext(env: Env = process.env, home: string = os.homedir(), platform: string = process.platform): RedactContext {
  // Very short values are not secrets, and replacing them would shred ordinary text.
  const secrets = [env.GG_MAIN_TOKEN, env.PAYLOAD_SECRET].filter((v): v is string => typeof v === 'string' && v.length >= 8)
  return { secrets, home, foldCase: platform !== 'linux' }
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const homePatternCache = new Map<string, RegExp | null>()

/**
 * Matches the home folder as logs write it: either slash, doubled backslashes (JSON), and %20 for spaces.
 * It must end at a path boundary, so home `/home/sam` does not eat `/home/samantha`.
 */
function homePattern(ctx: RedactContext): RegExp | null {
  const cacheKey = `${ctx.foldCase ? '1' : '0'}:${ctx.home}`
  if (homePatternCache.has(cacheKey)) return homePatternCache.get(cacheKey) ?? null
  const parts = ctx.home.split(/[\\/]+/).filter(Boolean)
  // A home of "/" or "C:\" would match every path.
  if (parts.length === 0 || (parts.length === 1 && /^[A-Za-z]:$/.test(parts[0]!))) {
    homePatternCache.set(cacheKey, null)
    return null
  }
  const body = parts.map((p) => escapeRegex(p).replace(/ /g, '(?: |%20)')).join('(?:\\\\{1,2}|/)')
  const lead = /^[\\/]/.test(ctx.home) ? '(?:\\\\{1,4}|/)' : ''
  const re = new RegExp(`${lead}${body}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`, ctx.foldCase ? 'gi' : 'g')
  if (homePatternCache.size > 32) homePatternCache.clear()
  homePatternCache.set(cacheKey, re)
  return re
}

export function redactLine(line: string, ctx: RedactContext = redactContext()): string {
  // Colour codes first (older versions wrote them): one inside a token or a path would hide it from what follows.
  let out = stripVTControlCharacters(line)
  for (const s of ctx.secrets) out = out.split(s).join(REDACTED)
  out = out
    .replace(/\bBearer(\s+|%20)[A-Za-z0-9._~+/=-]+/gi, (_m, gap: string) => `Bearer${gap}${REDACTED}`)
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{6,}|github_pat_[A-Za-z0-9_]{20,})/g, REDACTED)
    // token= and access_token=, in a query string or on their own (also refresh_token=, id_token= and the like).
    .replace(/((?:^|[?&#;,\s"'(]|%3F|%26)(?:[A-Za-z]+_)?token=)(?!\[redacted\])[^&#\s"',;)]+/gi, `$1${REDACTED}`)
    .replace(/(x-gg-main-token["']?\s*[:=]\s*["']?)(?!\[redacted\])[A-Za-z0-9._~+/=-]+/gi, `$1${REDACTED}`)
  const home = homePattern(ctx)
  return home ? out.replace(home, '~') : out
}

export function clampLines(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,9}$/.test(v.trim()) ? Number(v) : NaN
  if (!Number.isFinite(n) || n < 1) return LOG_LIMITS.defaultLines
  return Math.min(Math.floor(n), LOG_LIMITS.maxLines)
}

export async function readLogTail(opts: {
  part: LogPart
  lines?: number
  read?: TailReader
  env?: Env
  context?: RedactContext
}): Promise<LogTail> {
  if (!(LOG_PARTS as readonly string[]).includes(opts.part)) throw new Error('unknown log part')
  const env = opts.env ?? process.env
  const chunk = await (opts.read ?? readAppLogTail)(opts.part, LOG_LIMITS.maxBytes)
  if (!chunk.text) return { lines: [], truncated: chunk.partial, sizeBytes: chunk.sizeBytes }
  const all = chunk.text.split(/\r?\n/)
  if (all.at(-1) === '') all.pop()
  // A read that starts mid-file begins with half a line, which could be the back half of a secret.
  if (chunk.partial) all.shift()
  const want = clampLines(opts.lines)
  const context = opts.context ?? redactContext(env)
  const lines = all.slice(-want).map((l) => {
    const clean = redactLine(l, context) // redact the whole line first, so a cut can never leave part of a secret
    return clean.length > LOG_LIMITS.maxLineChars ? `${clean.slice(0, LOG_LIMITS.maxLineChars)}…` : clean
  })
  return { lines, truncated: chunk.partial || all.length > lines.length, sizeBytes: chunk.sizeBytes }
}

// ------------------------------------------------------------------ debug switch

/** On globalThis: the Next.js server can load more than one copy of this module. */
const G = globalThis as unknown as { __ggDebugLogging?: boolean }

export const debugForced = (env: Env = process.env): boolean => env.GG_DEBUG === '1'

/** Applies the current profile's `diagnostics.debugLogging` preference. */
export function setDebugLogging(on: boolean): void {
  G.__ggDebugLogging = on === true
}

export const debugEnabled = (env: Env = process.env): boolean => debugForced(env) || G.__ggDebugLogging === true

/** For the Diagnostics panel and the indicator in the app frame. */
export const debugState = (env: Env = process.env) => ({ on: debugEnabled(env), forced: debugForced(env) })

/** A debug line, written only while debug logging is on. Pass a function so nothing is built when it is off. */
export function debugLog(area: string, message: string | (() => string)): void {
  if (!debugEnabled()) return
  console.debug(`[debug] [${area}] ${redactLine(typeof message === 'function' ? message() : message)}`)
}
