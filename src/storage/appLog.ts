/**
 * Reads the end of one of GameGrid's own log files (docs/contracts/integrations-top5.md §1).
 *
 * It takes a fixed NAME, never a path, so it cannot be turned into a general file reader. Each name maps to one file
 * in <GG_USER_DATA_DIR>/logs. A symbolic link or junction (the file, or the logs folder) is refused, only a regular
 * file is read, and at most 1 MiB from its end. Read-only.
 */
import fs from 'node:fs'
import path from 'node:path'

const FILES = { server: 'server.log' } as const
export type AppLogName = keyof typeof FILES

export const APP_LOG_MAX_BYTES = 1024 * 1024

export interface AppLogTail {
  /** '' when there is no log (or no app data folder). */
  text: string
  sizeBytes: number
  /** True when `text` does not start at the beginning of the file. */
  partial: boolean
}

const NOTHING: AppLogTail = { text: '', sizeBytes: 0, partial: false }

async function lstatOrNull(p: string): Promise<fs.BigIntStats | null> {
  try {
    return await fs.promises.lstat(/* turbopackIgnore: true */ p, { bigint: true })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

export async function readAppLogTail(name: AppLogName, maxBytes: number = APP_LOG_MAX_BYTES): Promise<AppLogTail> {
  if (!Object.hasOwn(FILES, name)) throw new Error('unknown log name')
  const userData = process.env.GG_USER_DATA_DIR
  if (!userData) return NOTHING
  const dir = path.join(/* turbopackIgnore: true */ userData, 'logs')
  const dirStat = await lstatOrNull(dir)
  if (!dirStat) return NOTHING
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) throw new Error('the logs folder is a link or not a folder')
  const file = path.join(/* turbopackIgnore: true */ dir, FILES[name])
  const seen = await lstatOrNull(file)
  if (!seen) return NOTHING
  if (seen.isSymbolicLink() || !seen.isFile()) throw new Error('the log is a link or not a regular file')

  const handle = await fs.promises.open(/* turbopackIgnore: true */ file, 'r')
  try {
    const open = await handle.stat({ bigint: true })
    // The file opened must be the one checked: it could have been swapped for a link in between.
    if (!open.isFile() || open.ino !== seen.ino || open.dev !== seen.dev) throw new Error('the log changed while it was being opened')
    const sizeBytes = Number(open.size)
    const cap = Math.max(0, Math.min(Math.floor(maxBytes) || 0, APP_LOG_MAX_BYTES))
    const length = Math.min(sizeBytes, cap)
    const buffer = Buffer.alloc(length)
    let got = 0
    while (got < length) {
      const { bytesRead } = await handle.read(buffer, got, length - got, sizeBytes - length + got)
      if (bytesRead === 0) break // the log was truncated under us
      got += bytesRead
    }
    return { text: buffer.toString('utf8', 0, got), sizeBytes, partial: length < sizeBytes }
  } finally {
    await handle.close()
  }
}
