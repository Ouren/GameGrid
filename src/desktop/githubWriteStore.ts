/**
 * Everything main's GitHub writer keeps between runs, for the Electron main process only: one file
 * in userData, encrypted as a whole with safeStorage (docs/integrations/github-two-way-sync.md
 * §7.6). It fails closed (A4): a file that can't be read, decrypted, parsed or written is an error,
 * and is never treated as empty or overwritten. Only a missing file is a first run, which has no
 * grants, so nothing can be sent from it.
 *
 * A revocation or a stop that can't be saved leaves a marker file beside it, so a restart before it
 * is saved fails closed.
 *
 * Every operation is synchronous and reads the file afresh, so an update is atomic within the one
 * main process: nothing can run between its read and its write. Nothing here logs.
 */
import path from 'node:path'
import { z } from 'zod'

import { GitHubError } from '../github/types'
import { FIELD_VALUE } from '../github/writeOps'
import type { Cipher, StoreFs } from './githubAccountStore'

export const WRITE_STORE_FILE = 'github-writes.bin'

export interface WriteFs extends StoreFs {
  /** Forces a written file to disk (open, fsync, close). Main provides it; node:fs has none by path. */
  flushFileSync?(file: string): void
}

const visibility = z.enum(['public', 'private', 'internal'])
const id = z.number().int()

/**
 * One change, whatever key or `expected` carries it (§7.2): `change` is the hash of the account, the
 * repo id, the op and the canonical arguments.
 */
const changeRef = { accountId: z.string(), repoId: id, op: z.string(), change: z.string() }

const grantSchema = z.object({
  /** A new one for every grant made, so a window opened under an earlier grant can't confirm. */
  grantId: z.string(),
  accountId: z.string(),
  apiBase: z.string(),
  accountUserId: id,
  /** The App the account was signed in with: a change made while GameGrid was closed shows here. */
  clientId: z.string().optional(),
  repoId: id,
  fullName: z.string(),
  ownerType: z.string(),
  visibility,
  grantedAt: z.string(),
  /** The account's revocation counter when granted. */
  generation: id,
  /** Main read another visibility than the one granted: all writes are held until granted again. */
  suspended: z.boolean().optional(),
})

const approvalSchema = z.object({
  ...changeRef,
  approvalId: z.string(),
  key: z.string(),
  envelopeHash: z.string(),
  /** The value the window showed: for a label or assignee op, that one element's presence. */
  currentHash: z.string(),
  accountUserId: id,
  visibility,
  /** When the person approved, on main's clock. An approval without it has expired. */
  approvedAt: z.number().optional(),
  /** The broker's account generation when the window was opened. */
  accountGeneration: id,
  /** Keys of the matching create intents the person was shown and confirmed. */
  acknowledgedDuplicates: z.array(z.string()),
})

const appliedSchema = z.object({
  number: id.optional(),
  commentId: id.optional(),
  itemId: z.string().optional(),
  state: z.enum(['open', 'closed']).optional(),
  milestone: id.nullable().optional(),
  labels: z.array(z.string()).optional(),
  assignees: z.array(z.string()).optional(),
  unverified: z.boolean().optional(),
})

/** Every key main has answered. It is spent for good, whatever the answer, and never pruned. */
const keySchema = z.object({
  ...changeRef,
  envelopeHash: z.string(),
  /** 'queued': claimed, and no fetch has started. 'in_flight': an intent with no result yet. */
  status: z.enum(['queued', 'in_flight', 'sent', 'not_sent', 'unknown']),
  /** The writer instance that claimed it. A 'queued' claim of an earlier one never reached its fetch. */
  run: z.string(),
  approval: approvalSchema.optional(),
  /** The title, which is text, is never kept. */
  applied: appliedSchema.optional(),
})

const repoRef = { accountId: z.string(), repoId: id }

const stateSchema = z.object({
  v: z.literal(1),
  stopped: z.boolean(),
  /** Revocation counters, by account. */
  revocations: z.record(z.string(), id),
  grants: z.array(grantSchema),
  linked: z.array(z.object({ ...repoRef, number: id })),
  standing: z.array(z.object({ ...repoRef, op: z.string() })),
  /** Single-use approvals not yet claimed. */
  approvals: z.array(approvalSchema),
  keys: z.record(z.string(), keySchema),
  /** Create (and later comment) intents, for the duplicate warning (§7.6 B6). */
  intents: z.array(
    z.object({
      key: z.string(),
      accountUserId: id,
      repoId: id,
      issue: z.union([id, z.literal('new')]),
      hash: z.string(),
      outcome: z.enum(['pending', 'sent', 'unknown']),
      at: z.string(),
      createdNumber: id.optional(),
    }),
  ),
  /** Send times by account, for pacing; the last hour. */
  sends: z.record(z.string(), z.array(z.number())),
  /** GitHub asked for a wait until this time, by account. */
  blockedUntil: z.record(z.string(), z.number()),
  /** Standing-approval cap slots by account; the last hour. */
  standingUses: z.record(z.string(), z.array(z.object({ at: z.number(), key: z.string() }))),
  /**
   * Changes main Held or the person cancelled, by repo: a standing approval never sends one (§7.2).
   * `full`: one did not fit, so no standing approval sends anything to that repo. Nothing is pushed
   * out. Revoking a standing approval clears that op's changes (and a full list, once the repo has
   * no standing approval left); revoking the grant clears all of it.
   */
  barred: z.array(z.object({ accountId: z.string(), repoId: id, full: z.boolean(), changes: z.array(z.object({ op: z.string(), change: z.string() })) })),
  /** Accounts whose grants wait for GitHub to say who replaced the sign-in (§7.6 B10). */
  unproven: z.array(z.string()),
  /** Rows Held by main: each is exempt from the window rate limit once (§7.2), then `used`. */
  held: z.array(z.object({ ...changeRef, key: z.string(), envelopeHash: z.string(), reason: z.enum(['cap', 'changed-since-approval']), at: z.string(), used: z.boolean() })),
  /** Main's own pre-write values: kept 7 days after the engine's ack, 30 days without one (§7.6 B2). */
  /** `appliedTitle`: the title a sent setTitle left on GitHub, for status(); kept no longer than the copy. */
  recovery: z.record(z.string(), z.object({ op: z.string(), repoId: id, number: id, before: FIELD_VALUE, appliedTitle: z.string().optional(), at: z.string(), ackedAt: z.string().optional() })),
})

export type WriteState = z.infer<typeof stateSchema>
export type Grant = z.infer<typeof grantSchema>
export type Approval = z.infer<typeof approvalSchema>
export type KeyRecord = z.infer<typeof keySchema>

const emptyState = (): WriteState => ({
  v: 1,
  stopped: false,
  revocations: {},
  grants: [],
  linked: [],
  standing: [],
  approvals: [],
  keys: {},
  intents: [],
  sends: {},
  blockedUntil: {},
  standingUses: {},
  barred: [],
  unproven: [],
  held: [],
  recovery: {},
})

const RENAME_TRIES = 5

export function createWriteStore(dir: string, cipher: Cipher, io: WriteFs) {
  const file = path.join(dir, WRITE_STORE_FILE)
  const temp = `${file}.tmp`
  const unavailable = () => new GitHubError('store_unavailable')

  function read(): WriteState {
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
  function update<T>(change: (state: WriteState) => T): T {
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
