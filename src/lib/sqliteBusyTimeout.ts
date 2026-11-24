/**
 * Keeps SQLite's busy_timeout set on every libSQL connection.
 *
 * Why: @libsql/client 0.14 (sqlite3 mode) gives its connection to each transaction and opens a
 * new one lazily on the next call. @payloadcms/db-sqlite sets `PRAGMA busy_timeout` only once,
 * at connect, so after the first transaction the timeout silently falls back to 0 and concurrent
 * writers (server + scanner) fail at once with SQLITE_BUSY. This wrapper re-applies the pragma
 * before the first statement on each new connection. WAL is a file-level setting and survives.
 */

type Client = {
  execute: (...args: unknown[]) => Promise<unknown>
  batch?: (...args: unknown[]) => Promise<unknown>
  executeMultiple?: (...args: unknown[]) => Promise<unknown>
  migrate?: (...args: unknown[]) => Promise<unknown>
  transaction: (...args: unknown[]) => Promise<unknown>
  __ggBusyTimeout?: number
}

export function keepBusyTimeout(client: Client, timeoutMs: number): void {
  if (client.__ggBusyTimeout !== undefined) return
  client.__ggBusyTimeout = timeoutMs

  const execute = client.execute.bind(client)
  let fresh = false
  const pragma = `PRAGMA busy_timeout = ${Math.floor(timeoutMs)}`

  const ensure = async () => {
    if (!fresh) return
    fresh = false
    await execute(pragma)
  }

  client.execute = async (...args) => {
    await ensure()
    return execute(...args)
  }
  for (const name of ['batch', 'executeMultiple', 'migrate'] as const) {
    const orig = client[name]?.bind(client)
    if (orig) {
      client[name] = async (...args: unknown[]) => {
        await ensure()
        return orig(...args)
      }
    }
  }
  const transaction = client.transaction.bind(client)
  client.transaction = async (...args) => {
    await ensure()
    const tx = await transaction(...args)
    fresh = true // the client now opens a new connection on its next call
    return tx
  }
}
