/**
 * TokenStore for the desktop app: GitHub tokens live only in the Electron main process, encrypted
 * with safeStorage (OS keychain-backed). This server runs in an Electron utilityProcess and asks
 * the main process over `process.parentPort`. Nothing here writes a token to SQLite, a log or a
 * file, and errors never include token values.
 *
 * Outside Electron (tests, `next dev` in a browser) there is no parentPort: use MemoryTokenStore.
 */
import type { StoredTokens, TokenStore } from '../github/types'

type Op = 'tokens.get' | 'tokens.set' | 'tokens.clear'
type Reply = { channel: 'gamegrid'; id: number; ok: boolean; result?: StoredTokens | null; error?: string }

interface ParentPort {
  postMessage(message: unknown): void
  on(event: 'message', listener: (e: { data: unknown }) => void): void
}

const TIMEOUT_MS = 10_000

export function hasDesktopParent(): boolean {
  return Boolean((process as unknown as { parentPort?: ParentPort }).parentPort)
}

export function createIpcTokenStore(): TokenStore {
  const port = (process as unknown as { parentPort?: ParentPort }).parentPort
  if (!port) throw new Error('IPC token store needs the Electron main process')
  let next = 1
  const waiting = new Map<number, { resolve: (r: Reply) => void; timer: NodeJS.Timeout }>()

  port.on('message', (e) => {
    const r = e.data as Reply
    if (!r || r.channel !== 'gamegrid' || typeof r.id !== 'number') return
    const w = waiting.get(r.id)
    if (!w) return
    clearTimeout(w.timer)
    waiting.delete(r.id)
    w.resolve(r)
  })

  const call = (op: Op, tokens?: StoredTokens): Promise<Reply> =>
    new Promise((resolve, reject) => {
      const id = next++
      const timer = setTimeout(() => {
        waiting.delete(id)
        reject(new Error(`token store: ${op} timed out`))
      }, TIMEOUT_MS)
      waiting.set(id, { resolve, timer })
      port.postMessage({ channel: 'gamegrid', id, op, tokens })
    })

  const check = (r: Reply, op: Op) => {
    if (!r.ok) throw new Error(`token store: ${op} failed (${r.error ?? 'unknown'})`)
  }

  return {
    async get() {
      const r = await call('tokens.get')
      check(r, 'tokens.get')
      return r.result ?? null
    },
    async set(tokens) {
      check(await call('tokens.set', tokens), 'tokens.set')
    },
    async clear() {
      check(await call('tokens.clear'), 'tokens.clear')
    },
  }
}
