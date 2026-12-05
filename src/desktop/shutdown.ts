/**
 * The server's half of quitting. Without it the app kills the server, and a write still waiting for
 * the writer, or sent to it and not yet committed, is lost.
 *
 * Asked once: no new write is accepted, those already accepted finish, the database is closed and
 * the process exits 0. It exits 1 if that takes longer than the limit: what had not committed is
 * then not saved, and nothing is left half written.
 */
import { stopWrites, writerClosed } from '../lib/singleWriter'
import type { ParentPort } from './ipcBroker'
import { isShutdownMessage, SERVER_DRAIN_MS } from './lifecycle'

type Closable = { close: () => void }

async function closeDatabase(client: Closable, cleanup?: () => Promise<void>): Promise<boolean> {
  if (cleanup) {
    try {
      await cleanup()
    } catch {
      // Best-effort worker/runtime cleanup must never block flushing and closing the database.
    }
  }
  await stopWrites(client)
  client.close()
  await writerClosed(client)
  return true
}

function within(ms: number, work: Promise<boolean>): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      console.error(`[db] closing for quit took more than ${ms} ms: giving up`)
      resolve(false)
    }, ms)
    work
      .catch((e: unknown) => {
        console.error('[db] closing for quit failed:', e)
        return false
      })
      .then((ok) => {
        clearTimeout(timer)
        resolve(ok)
      })
  })
}

export function listenForShutdown(
  port: ParentPort,
  client: Closable,
  opts: { capMs?: number; exit?: (code: number) => void; cleanup?: () => Promise<void> } = {},
): void {
  const exit = opts.exit ?? ((code: number) => process.exit(code))
  let asked = false
  port.on('message', (e) => {
    if (asked || !isShutdownMessage(e.data)) return
    asked = true
    void within(opts.capMs ?? SERVER_DRAIN_MS, closeDatabase(client, opts.cleanup)).then((ok) => exit(ok ? 0 : 1))
  })
}
