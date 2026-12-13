/**
 * Bounded server.log: the file is kept at about `maxBytes`, with `keep` older generations beside it
 * (server.log.1 is the newest of them). Only GameGrid's own log file and its numbered siblings are touched.
 * Reading the log (src/storage/appLog.ts) only ever opens "server.log", so a rotation just makes it start short.
 */
import fs from 'node:fs'
import { Writable } from 'node:stream'

export const LOG_MAX_BYTES = 5 * 1024 * 1024
/** Older generations kept: server.log.1 and server.log.2. */
export const LOG_KEEP = 2

/** server.log -> .1 -> .2; whatever was in the last generation is dropped. Never throws: the log is for diagnosis only. */
export function rotateLog(file: string, keep: number = LOG_KEEP): void {
  try {
    fs.rmSync(`${file}.${keep}`, { force: true })
  } catch {
    // not removable: the rename below may still work, or the log just stays long
  }
  for (let i = keep - 1; i >= 1; i--) {
    try {
      fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`)
    } catch {
      // that generation does not exist yet
    }
  }
  try {
    fs.renameSync(file, `${file}.1`)
  } catch {
    // no log yet, or it is held open elsewhere
  }
}

/** Rotates when the file is already over the limit (run before the log is opened). Returns whether it did. */
export function rotateIfLarge(file: string, maxBytes: number = LOG_MAX_BYTES, keep: number = LOG_KEEP): boolean {
  try {
    const st = fs.lstatSync(file)
    if (!st.isFile() || st.size < maxBytes) return false
  } catch {
    return false
  }
  rotateLog(file, keep)
  return true
}

/**
 * An append-only log stream that rotates itself: when the next chunk would take the file past `maxBytes`, the
 * file is closed, rotated and a fresh one is opened. Chunks are written one at a time, in order.
 */
export function createRotatingLog(file: string, opts: { maxBytes?: number; keep?: number } = {}): Writable {
  const maxBytes = opts.maxBytes ?? LOG_MAX_BYTES
  const keep = opts.keep ?? LOG_KEEP
  let fd: number | null = null
  let size = 0

  const open = (): void => {
    fd = fs.openSync(file, 'a')
    try {
      size = fs.fstatSync(fd).size
    } catch {
      size = 0
    }
  }
  const close = (): void => {
    if (fd === null) return
    try {
      fs.closeSync(fd)
    } catch {
      // already gone
    }
    fd = null
  }

  return new Writable({
    write(chunk: Buffer | string, encoding, cb) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, encoding) : chunk
      try {
        if (fd === null) open()
        if (size > 0 && size + buf.length > maxBytes) {
          close()
          rotateLog(file, keep)
          open()
        }
        fs.writeSync(fd as number, buf)
        size += buf.length
        cb()
      } catch {
        // A log that cannot be written must not stop the server's output from being read: the chunk is dropped.
        close()
        cb()
      }
    },
    final(cb) {
      close()
      cb()
    },
    destroy(err, cb) {
      close()
      cb(err)
    },
  })
}
