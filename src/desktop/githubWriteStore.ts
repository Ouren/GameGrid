/**
 * What main's GitHub writer keeps between runs: the repository grants, "Stop all writing" and the
 * issues it has written to. One file in userData, encrypted as a whole with safeStorage. It fails
 * closed: a file that can't be read, decrypted, parsed or written is an error, never treated as
 * empty or overwritten. Only a missing file is a first run, which has no grants.
 *
 * A revocation or a stop that can't be saved leaves a marker file beside it, so a restart before it
 * is saved fails closed.
 *
 * Every operation is synchronous and reads the file afresh, so an update is atomic within the one
 * main process. Nothing here logs.
 */
import path from 'node:path'
import { z } from 'zod'

import { GitHubError } from '../github/types'
import type { Cipher, StoreFs } from './githubAccountStore'

export const WRITE_STORE_FILE = 'github-writes.bin'

export interface WriteFs extends StoreFs {
  /** Forces a written file to disk (open, fsync, close). Main provides it; node:fs has none by path. */
  flushFileSync?(file: string): void
}

const visibility = z.enum(['public', 'private', 'internal'])
const id = z.number().int()

const grantSchema = z.object({
  accountId: z.string(),
  apiBase: z.string(),
  accountUserId: id,
  /** The App the account was signed in with: a change made while GameGrid was closed shows here. */
  clientId: z.string().optional(),
  repoId: id,
  fullName: z.string(),
  ownerType: z.string(),
  visibility,
})

const stateSchema = z.object({
  v: z.literal(2),
  /** "Stop all writing". */
  stopped: z.boolean(),
  grants: z.array(grantSchema),
  /** Issues GameGrid has written to or created, so main's window can mark any other as new to it. */
  seen: z.array(z.object({ accountId: z.string(), repoId: id, number: id })),
})

export type StoredState = z.infer<typeof stateSchema>
export type Grant = z.infer<typeof grantSchema>

const emptyState = (): StoredState => ({ v: 2, stopped: false, grants: [], seen: [] })

const RENAME_TRIES = 5

export function createWriteStore(dir: string, cipher: Cipher, io: WriteFs) {
  const file = path.join(dir, WRITE_STORE_FILE)
  const temp = `${file}.tmp`
  const unavailable = () => new GitHubError('store_unavailable')

  function read(): StoredState {
    try {
      if (!cipher.isEncryptionAvailable()) throw unavailable()
      let bytes: Buffer
      try {
        bytes = io.readFileSync(file)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return emptyState()
        throw e
      }
      return stateSchema.parse(JSON.parse(cipher.decryptString(bytes)))
    } catch {
      throw unavailable() // never the original: it may quote what was in the file
    }
  }

  function rename(): void {
    for (let attempt = 1; ; attempt++) {
      try {
        io.renameSync(temp, file)
        return
      } catch (e) {
        // On Windows a scanner or backup tool can hold the target for a moment.
        const code = (e as NodeJS.ErrnoException).code
        if (attempt >= RENAME_TRIES || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw e
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * attempt)
      }
    }
  }

  /**
   * Reads, changes and durably writes the state: written, flushed, read back, then renamed over the
   * old file. If `change` throws or any step fails, the file is as it was and this throws.
   */
  function update<T>(change: (state: StoredState) => T): T {
    const state = read()
    const result = change(state)
    try {
      const content = JSON.stringify(stateSchema.parse(state))
      io.writeFileSync(temp, cipher.encryptString(content), { mode: 0o600 })
      io.flushFileSync?.(temp)
      if (cipher.decryptString(io.readFileSync(temp)) !== content) throw unavailable()
      rename()
    } catch {
      try {
        io.rmSync(temp, { force: true })
      } catch {
        // the next write replaces it
      }
      throw unavailable()
    }
    return result
  }

  const marker = `${file}.stop`
  /** An empty file: it can often be made when the state can't be written. */
  function markStop(): void {
    io.writeFileSync(marker, Buffer.alloc(0), { mode: 0o600 })
    io.flushFileSync?.(marker)
  }

  return { read, update, markStop, hasStopMarker: () => io.existsSync(marker), clearStopMarker: () => io.rmSync(marker, { force: true }) }
}

export type WriteStore = ReturnType<typeof createWriteStore>
