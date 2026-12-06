/**
 * Lightweight zero-dependency replacement for `pino` in packaged/Next SSR builds.
 * Payload's logger imports `pino`; replacing it eliminates pino, pino-std-serializers,
 * thread-stream, sonic-boom, and @pinojs/redact (~30 files) while preserving plain,
 * ANSI-free `[LEVEL] msg` lines in server.log (including `Migrated:` startup lines).
 */
import { format } from 'node:util'

const LEVEL_VALUES: Record<string, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  silent: Infinity,
}

const LEVEL_LABELS: Record<number, string> = {
  10: 'trace',
  20: 'debug',
  30: 'info',
  40: 'warn',
  50: 'error',
  60: 'fatal',
}

export const levels = {
  values: LEVEL_VALUES,
  labels: LEVEL_LABELS,
}

export const stdSerializers = {
  err: (err: unknown) => err,
  req: (req: unknown) => req,
  res: (res: unknown) => res,
}

export const stdTimeFunctions = {
  epochTime: () => `,"time":${Date.now()}`,
  nullTime: () => '',
  isoTime: () => `,"time":"${new Date().toISOString()}"`,
}

export interface WritableLike {
  write: (chunk: string) => void
}

export function destination(): WritableLike {
  return {
    write(chunk: string) {
      process.stdout.write(chunk)
    },
  }
}

export interface NoopLogger {
  level: string
  levels: typeof levels
  isLevelEnabled: (lvl: string) => boolean
  child: () => NoopLogger
  flush: () => void
  silent: (...args: unknown[]) => void
  trace: (...args: unknown[]) => void
  debug: (...args: unknown[]) => void
  info: (...args: unknown[]) => void
  warn: (...args: unknown[]) => void
  error: (...args: unknown[]) => void
  fatal: (...args: unknown[]) => void
}

function formatArgs(args: unknown[]): string {
  if (args.length === 0) return ''
  const [first, ...rest] = args
  if (typeof first === 'string') return rest.length > 0 ? format(first, ...rest) : first
  if (first && typeof first === 'object') {
    if (rest.length > 0 && typeof rest[0] === 'string') {
      const msg = rest.length > 1 ? format(rest[0], ...rest.slice(1)) : rest[0]
      if (first instanceof Error && first.message && !msg.includes(first.message)) {
        return `${msg}: ${first.message}`
      }
      return msg
    }
    if (first instanceof Error) return first.stack || first.message
    const obj = first as { msg?: unknown; err?: { message?: unknown } }
    if (obj.msg !== undefined) return String(obj.msg)
    if (obj.err?.message !== undefined) return String(obj.err.message)
    try {
      return JSON.stringify(first)
    } catch {
      return String(first)
    }
  }
  return format(first, ...rest)
}

export function pino(optsOrDest?: unknown, destArg?: unknown): NoopLogger {
  const isDestFirst = Boolean(optsOrDest && typeof (optsOrDest as WritableLike).write === 'function')
  const opts = !isDestFirst && optsOrDest && typeof optsOrDest === 'object' ? (optsOrDest as { level?: string; enabled?: boolean }) : {}
  const dest: WritableLike = isDestFirst
    ? (optsOrDest as WritableLike)
    : destArg && typeof (destArg as WritableLike).write === 'function'
      ? (destArg as WritableLike)
      : process.stdout

  const enabled = opts.enabled !== false && process.env.DISABLE_LOGGING !== 'true'
  let currentLevel = typeof opts.level === 'string' ? opts.level : 'info'

  const isLevelEnabled = (lvl: string): boolean => {
    if (!enabled) return false
    const want = LEVEL_VALUES[lvl] ?? 30
    const cur = LEVEL_VALUES[currentLevel] ?? 30
    return want >= cur && cur < Infinity
  }

  const writeLevel = (lvl: string, label: string, args: unknown[]) => {
    if (!isLevelEnabled(lvl)) return
    const text = formatArgs(args)
    if (!text) return
    dest.write(`[${label}] ${text}\n`)
  }

  const logger: NoopLogger = {
    get level() {
      return currentLevel
    },
    set level(v: string) {
      currentLevel = v
    },
    levels,
    isLevelEnabled,
    child: () => logger,
    flush: () => undefined,
    silent: () => undefined,
    trace: (...args) => writeLevel('trace', 'TRACE', args),
    debug: (...args) => writeLevel('debug', 'DEBUG', args),
    info: (...args) => writeLevel('info', 'INFO', args),
    warn: (...args) => writeLevel('warn', 'WARN', args),
    error: (...args) => writeLevel('error', 'ERROR', args),
    fatal: (...args) => writeLevel('fatal', 'FATAL', args),
  }
  return logger
}

export default pino
