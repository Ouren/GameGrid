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

  const unavailable = () => new GitHubError('store_unavailable')
  const plain = (data: Map<string, StoredAccount>) => JSON.stringify({ v: 1, accounts: Object.fromEntries(data) })

  function readStore(from: string): Map<string, StoredAccount> {
    const parsed = fileSchema.parse(JSON.parse(cipher.decryptString(io.readFileSync(from))))
    return new Map(Object.entries(parsed.accounts))
  }

  async function write(content: string): Promise<void> {
    io.writeFileSync(temp, cipher.encryptString(content), { mode: 0o600 })
    // Read it back before it replaces anything.
    if (cipher.decryptString(io.readFileSync(temp)) !== content) throw unavailable()
    for (let attempt = 1; ; attempt++) {
      try {
        io.renameSync(temp, file)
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
        await write(plain(accounts))
        io.rmSync(legacy, { force: true })
        return true
      } catch {
        if (erased === began) dirty = true
        try {
          io.rmSync(temp, { force: true })
        } catch {
          // the next write replaces it
        }
        return false
      }
    })
    queue = run
    return run
  }

  async function read(): Promise<Map<string, StoredAccount>> {
    if (!cipher.isEncryptionAvailable()) throw unavailable()
    try {
      if (io.existsSync(file)) {
        accounts = readStore(file)
        io.rmSync(legacy, { force: true })
        return accounts
      }
      if (io.existsSync(legacy)) {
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
    /** Retries a write that failed earlier. */
    flush: (): Promise<boolean> => (dirty ? save() : Promise.resolve(true)),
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
      try {
        for (const f of [`${file}.unreadable`, `${legacy}.unreadable`]) io.rmSync(f, { force: true })
      } catch {
        throw unavailable()
      }
    },
    /** Deletes every stored token. Throws if a file can't be removed. */
    erase(): void {
      try {
        // The .unreadable copies hold tokens too.
        for (const f of [legacy, temp, file, `${file}.unreadable`, `${legacy}.unreadable`]) io.rmSync(f, { force: true })
        erased++
        accounts?.clear()
        dirty = false
      } catch {
        throw unavailable()
      }
    },
  }
}

export type AccountStore = ReturnType<typeof createAccountStore>
