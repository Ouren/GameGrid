/**
 * Lightweight replacement for `pino-pretty` in Next.js/packaged server builds.
 * Avoids loading ~60 files / ~50-100 ms of pino-pretty and its dependencies at server startup,
 * while writing plain, ANSI-free lines (preserving `Migrated:` messages for server.log / diagnostics).
 */
export interface PlainDestination {
  write: (chunk: string) => void
}

const LEVELS: Record<number, string> = {
  10: 'TRACE',
  20: 'DEBUG',
  30: 'INFO',
  40: 'WARN',
  50: 'ERROR',
  60: 'FATAL',
}

export function build(): PlainDestination {
  return {
    write(chunk: string) {
      try {
        const parsed = JSON.parse(chunk) as { level?: number; msg?: unknown; err?: { message?: unknown } }
        const lvl = LEVELS[Number(parsed.level)] ?? 'INFO'
        const msg =
          parsed.msg !== undefined
            ? String(parsed.msg)
            : parsed.err?.message !== undefined
              ? String(parsed.err.message)
              : chunk.trim()
        process.stdout.write(`[${lvl}] ${msg}\n`)
      } catch {
        process.stdout.write(chunk)
      }
    },
  }
}

export default build
