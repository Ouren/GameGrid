/**
 * The one image address GameGrid fetches for a GitHub person: the avatar host GitHub itself returns in
 * `avatar_url` (users under /u/<id>, apps under /in/<id>), with GitHub's version number. Shared by the server,
 * which keeps what GitHub returned, and main's fixed avatar operation (src/desktop/githubAvatar.ts), which
 * fetches only what this accepts, with no token. Anything else (another host, a path, a port, a login, a
 * fragment) is refused. Pure, so both halves use the same rule.
 */
export const AVATAR_HOST = 'avatars.githubusercontent.com'
/** The size GameGrid asks for, in pixels: enough for a 22 px circle on a 2x screen, and small to fetch. */
export const AVATAR_FETCH_PX = 64

/**
 * The address main fetches for an `avatar_url`, or null when it isn't one of GitHub's avatar addresses.
 * Always the same form: https, the avatar host, /u/<id> or /in/<id>, `v` kept, `s` set to AVATAR_FETCH_PX.
 */
export function githubAvatarFetchUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 200) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.hostname !== AVATAR_HOST || url.port || url.username || url.password || url.hash) return null
  const m = /^\/(u|in)\/(\d{1,12})$/.exec(url.pathname)
  if (!m) return null
  for (const key of url.searchParams.keys()) if (key !== 'v' && key !== 's') return null
  const v = url.searchParams.get('v') ?? '4'
  if (!/^\d{1,4}$/.test(v)) return null
  return `https://${AVATAR_HOST}/${m[1]}/${m[2]}?v=${v}&s=${AVATAR_FETCH_PX}`
}
