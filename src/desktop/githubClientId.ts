/**
 * The GitHub App's client id: public, not a secret. Kept in userData/github-config.json;
 * GG_GITHUB_CLIENT_ID overrides it. GameGrid ships none and registers nothing.
 */
import path from 'node:path'

import type { StoreFs } from './githubAccountStore'

export const CONFIG_FILE = 'github-config.json'

export const isClientId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._-]{8,80}$/.test(v)

export interface ClientIdSetting {
  /** undefined until one is set. */
  get(): string | undefined
  /** Saves the setting. The environment variable still wins. */
  set(id: string): void
  /** What get() would return after set(id). */
  preview(id: string): string | undefined
}

export function createClientIdSetting(dir: string, io: StoreFs, env: Record<string, string | undefined> = process.env): ClientIdSetting {
  const file = path.join(dir, CONFIG_FILE)
  const forcedId = () => env.GG_GITHUB_CLIENT_ID?.trim()
  const usable = (v: string) => (isClientId(v) ? v : undefined)
  return {
    preview: (id) => usable(forcedId() || id),
    get() {
      const forced = forcedId()
      if (forced) return usable(forced)
      try {
        const stored = (JSON.parse(io.readFileSync(file).toString('utf8')) as { clientId?: unknown }).clientId
        return isClientId(stored) ? stored : undefined
      } catch {
        return undefined
      }
    },
    set(id) {
      if (!isClientId(id)) throw new Error('not a client id')
      io.writeFileSync(file, JSON.stringify({ clientId: id }, null, 2))
    },
  }
}
