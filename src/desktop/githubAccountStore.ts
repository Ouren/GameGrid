/**
 * GitHub accounts and their tokens, for the Electron main process only: one file in userData,
 * encrypted as a whole with safeStorage. Nothing here logs, and errors carry no file contents.
 *
 * The step-8 file (github-token.bin, one bare token) is moved into this format on first use and
 * removed only after the new file has been written and read back.
 */
import path from 'node:path'
import { z } from 'zod'

import { DEFAULT_ACCOUNT_ID } from '../github/broker'
import { GitHubError } from '../github/types'

export const STORE_FILE = 'github-accounts.bin'
export const LEGACY_FILE = 'github-token.bin'

const tokensSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().optional(),
  expiresAt: z.string().optional(),
  refreshExpiresAt: z.string().optional(),
})
const accountSchema = z.object({
  kind: z.literal('github-app'),
  login: z.string().optional(),
  userId: z.number().optional(),
  /** The App the tokens belong to. Unset for a migrated token until its first refresh. */
  clientId: z.string().optional(),
  state: z.enum(['signed-in', 'needs-signin']),
  tokens: tokensSchema.optional(),
})
const fileSchema = z.object({ v: z.literal(1), accounts: z.record(z.string(), accountSchema) })

export type StoredAccount = z.infer<typeof accountSchema>
export type AccountTokens = z.infer<typeof tokensSchema>

/** Electron's safeStorage, or a test double. */
export interface Cipher {
  isEncryptionAvailable(): boolean
  encryptString(plain: string): Buffer
  decryptString(encrypted: Buffer): string
}

/**
 * The few file operations needed, on GameGrid's own userData only. The main process passes
 * node:fs in, so nothing under src/ reaches the file system outside src/storage.
 */
export interface StoreFs {
  existsSync(file: string): boolean
  readFileSync(file: string): Buffer
  writeFileSync(file: string, data: Buffer | string, options?: { mode?: number }): void
  renameSync(from: string, to: string): void
  rmSync(file: string, options?: { force?: boolean }): void
}

const RENAME_TRIES = 5

export function createAccountStore(dir: string, cipher: Cipher, io: StoreFs) {
  const file = path.join(dir, STORE_FILE)
  const legacy = path.join(dir, LEGACY_FILE)
  const temp = `${file}.tmp`
  let accounts: Map<string, StoredAccount> | null = null
  let loading: Promise<Map<string, StoredAccount>> | null = null
  /** The in-memory copy is newer than the file. */
  let dirty = false
  let queue: Promise<unknown> = Promise.resolve()
  /** Bumped by erase(), so a write that was under way can't bring anything back. */
  let erased = 0
  /** Files that should be gone but couldn't be deleted yet. */
  const owed = new Set<string>()
  const setAside = [`${file}.unreadable`, `${legacy}.unreadable`]

  const unavailable = () => new GitHubError('store_unavailable')
  const plain = (data: Map<string, StoredAccount>) => JSON.stringify({ v: 1, accounts: Object.fromEntries(data) })

  function readStore(from: string): Map<string, StoredAccount> {
    const parsed = fileSchema.parse(JSON.parse(cipher.decryptString(io.readFileSync(from))))
    return new Map(Object.entries(parsed.accounts))
  }

  /** Tries each file, even after one fails. A file that stays is remembered for flush(). */
  function remove(files: string[]): boolean {
    let all = true
    for (const f of files) {
      try {
        io.rmSync(f, { force: true })
        owed.delete(f)
      } catch {
        // On Windows a scanner can hold a file it is reading. Emptying it often still works, and
        // then no token is left in it, even after a restart.
        try {
          if (io.existsSync(f)) io.writeFileSync(f, '')
        } catch {
          // still held; flush() tries again
        }
        owed.add(f)
        all = false
      }
    }
    return all
  }

  async function write(content: string, began: number): Promise<void> {
    owed.delete(temp) // about to be replaced, so no longer ours to delete
    io.writeFileSync(temp, cipher.encryptString(content), { mode: 0o600 })
    // Read it back before it replaces anything.
    if (cipher.decryptString(io.readFileSync(temp)) !== content) throw unavailable()
    for (let attempt = 1; ; attempt++) {
      if (erased !== began) throw unavailable() // erased during a wait: never put the tokens back
      try {
        io.renameSync(temp, file)
        owed.delete(file) // replaced: deleting it now would remove this newer sign-in
        return
      } catch (e) {
        // On Windows a scanner or backup tool can hold the target for a moment.
        const code = (e as NodeJS.ErrnoException).code
        if (attempt >= RENAME_TRIES || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw e
        await new Promise((r) => setTimeout(r, 20 * attempt))
      }
    }
  }

  /** Writes the current accounts. false when it failed; flush() tries again. */
  function save(): Promise<boolean> {
    dirty = true
    const run = queue.then(async () => {
      if (!accounts || !dirty) return true
      dirty = false
      const began = erased
      try {
        await write(plain(accounts), began)
        io.rmSync(legacy, { force: true })
        return true
      } catch {
        if (erased === began) dirty = true
        remove([temp])
        return false
      }
    })
    queue = run
    return run
  }

  async function read(): Promise<Map<string, StoredAccount>> {
    if (!cipher.isEncryptionAvailable()) throw unavailable()
    // A file waiting to be deleted, or already emptied, holds nothing to load.
    const present = (f: string) => !owed.has(f) && io.existsSync(f) && io.readFileSync(f).length > 0
    try {
      if (present(file)) {
        accounts = readStore(file)
        remove([legacy])
        return accounts
      }
      if (present(legacy)) {
        const old = tokensSchema.parse(JSON.parse(cipher.decryptString(io.readFileSync(legacy))))
        accounts = new Map([[DEFAULT_ACCOUNT_ID, { kind: 'github-app', state: 'signed-in', tokens: old }]])
        await save() // removes the old file only if this worked
        return accounts
      }
    } catch {
      accounts = null
      throw unavailable()
    }
    accounts = new Map()
    return accounts
  }

  /** Loads once. A file that can't be read is an error, never an empty store. */
  function load(): Promise<Map<string, StoredAccount>> {
    if (accounts && !loading) return Promise.resolve(accounts)
    loading ??= read().finally(() => {
      loading = null
    })
    return loading
  }

  return {
    load,
    save,
    /** Retries a deletion or a write that failed earlier. */
    async flush(): Promise<boolean> {
      const removed = owed.size === 0 || remove([...owed])
      const written = !dirty || (await save())
      return removed && written
    },
    /** For sign-in and sign-out over a store that can't be read: keep it aside and start empty. */
    async recover(): Promise<Map<string, StoredAccount>> {
      try {
        return await load()
      } catch (e) {
        if (!cipher.isEncryptionAvailable()) throw e
        try {
          for (const f of [file, legacy]) if (io.existsSync(f)) io.renameSync(f, `${f}.unreadable`)
        } catch {
          throw unavailable()
        }
        accounts = new Map()
        return accounts
      }
    },
    /** Deletes the set-aside copies of unreadable files, which hold tokens too. Throws if one stays. */
    removeSetAside(): void {
      if (!remove(setAside)) throw unavailable()
    },
    /**
     * Deletes every stored token. Memory is emptied and a write under way is stopped first, and
     * every file is tried even if one is held. Throws if one stays; flush() tries it again.
     */
    erase(): void {
      erased++
      accounts?.clear()
      dirty = false
      if (!remove([legacy, temp, file, ...setAside])) throw unavailable()
    },
  }
}

export type AccountStore = ReturnType<typeof createAccountStore>
