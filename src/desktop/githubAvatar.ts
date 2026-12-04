/**
 * Main's one fixed avatar operation ('github.avatar' in ./ipcBroker.ts). It fetches the image GitHub named in
 * `avatar_url`, and only that: the address must pass githubAvatarFetchUrl (src/github/avatarUrl.ts), which
 * allows GitHub's avatar host alone. The request carries no token, no cookie and no credentials, follows no
 * redirect, and has time, size and type limits. Nothing is fetched unless the account is signed in. The bytes
 * are untrusted: the server decodes and re-encodes them with sharp before anything shows them.
 *
 * Every failure (offline, a refusal, a wrong type, too large) is null, so the page shows initials.
 */
import { githubAvatarFetchUrl } from '../github/avatarUrl'
import type { GitHubAccount } from '../github/broker'

/** The largest avatar main reads. GitHub's 64 px avatars are a few KB. */
export const AVATAR_MAX_BYTES = 256 * 1024
export const AVATAR_TIMEOUT_MS = 10_000
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

export interface AvatarDeps {
  fetch: typeof fetch
  accounts: () => Promise<GitHubAccount[]>
  timeoutMs?: number
  maxBytes?: number
}

/** The argument as the server sends it: which account, and the `avatar_url` GitHub returned. */
export function parseAvatarArg(arg: unknown): { accountId: string; url: string } | null {
  const a = arg as { accountId?: unknown; url?: unknown } | null
  if (!a || typeof a.accountId !== 'string' || a.accountId.length > 100) return null
  const url = githubAvatarFetchUrl(a.url)
  return url ? { accountId: a.accountId, url } : null
}

export async function fetchAvatar(deps: AvatarDeps, arg: unknown): Promise<Uint8Array | null> {
  const parsed = parseAvatarArg(arg)
  if (!parsed) return null
  const account = (await deps.accounts().catch(() => [])).find((a) => a.accountId === parsed.accountId)
  if (account?.state !== 'signed-in') return null
  const maxBytes = deps.maxBytes ?? AVATAR_MAX_BYTES
  try {
    const res = await deps.fetch(parsed.url, {
      method: 'GET',
      // No Authorization, no cookie: the avatar host is public, and a token never goes anywhere but GitHub's API.
      headers: { Accept: [...IMAGE_TYPES].join(', ') },
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(deps.timeoutMs ?? AVATAR_TIMEOUT_MS),
    })
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
    const said = Number(res.headers.get('content-length') ?? '0')
    if (res.status !== 200 || !IMAGE_TYPES.has(type) || said > maxBytes || !res.body) {
      await res.body?.cancel().catch(() => undefined)
      return null
    }
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(value)
    }
    return size ? new Uint8Array(Buffer.concat(chunks)) : null
  } catch {
    return null
  }
}
