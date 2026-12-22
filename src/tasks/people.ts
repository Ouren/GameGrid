/**
 * Who a task is assigned to, as the Tasks list shows it: the task's profiles and its linked item's assignees,
 * each with a name and, when the tracker gave one, an avatar. Tracker-neutral: the provider seam
 * (TaskProvider.people / me / avatar) says who the people are; nothing here knows GitHub.
 *
 * - A profile matched to a login in Settings (the connection's loginMap) shows its own name.
 * - The profile of the person using GameGrid shows as the signed-in tracker account (its name, or its login),
 *   only while that account is signed in and the project is connected.
 * - An assignee with no profile shows its login.
 * - Avatars are fetched after a sync pass (refreshPeople), at most every few hours, never while signed out:
 *   the provider's avatar() goes through main, with no token. The bytes are untrusted and re-encoded with sharp
 *   to a small WebP in the app-data cache, and served by GET /runtime/avatars/:provider/:login. No avatar: the
 *   page shows initials.
 */
import { createHash } from 'node:crypto'

import type { Payload } from 'payload'
import sharp from 'sharp'

import { sharedCache } from '../runtime/shared'
import type { CacheStore } from '../storage'
import type { BrokerAccount, TaskProvider } from './providers/types'

type Doc = Record<string, unknown> & { id: number }

/** One person in the Assignees column. `avatar` is a same-origin address, or null for initials. */
export interface PersonView {
  key: string
  name: string
  login: string | null
  avatar: string | null
  /** The person using GameGrid, shown as their tracker account. */
  me: boolean
}

/** Square pixels of a cached avatar: a 22 px circle on a 2x screen. */
export const AVATAR_PX = 44
export const PEOPLE_REFRESH_MS = 6 * 60 * 60 * 1000
export const AVATAR_STALE_MS = 7 * 24 * 60 * 60 * 1000
/** Avatars fetched in one refresh at most: the rest come with the next. */
export const AVATARS_PER_PASS = 40
/** People read from one repo at most. */
export const PEOPLE_PER_REPO = 300
/** The largest image sharp will decode for an avatar. */
const AVATAR_INPUT_PIXELS = 2048 * 2048

const PROVIDER = /^[a-z][a-z0-9-]{0,31}$/
/** A login as a cache file name: letters, digits, "-", "_" and ".", an optional "[bot]"; never a path. */
const LOGIN = /^[a-z0-9](?:[a-z0-9._-]{0,98})(?:\[bot\])?$/

export function avatarKey(provider: string, login: string): string | null {
  const l = login.toLowerCase()
  return PROVIDER.test(provider) && LOGIN.test(l) && !l.includes('..') ? `avatars/${provider}/${l}.webp` : null
}
export const avatarPath = (provider: string, login: string) => `/runtime/avatars/${provider}/${encodeURIComponent(login.toLowerCase())}`

interface PeopleIndex {
  /** The signed-in person on this tracker, as of the last refresh. */
  me: { accountId: string; login: string; name?: string } | null
  /** Per lower-case login: the avatar address it was fetched from, and when. */
  avatars: Record<string, { url: string; at: string }>
}

const indexKey = (provider: string) => (PROVIDER.test(provider) ? `people/${provider}.json` : null)

async function readIndex(cache: CacheStore, provider: string): Promise<PeopleIndex> {
  const key = indexKey(provider)
  const empty: PeopleIndex = { me: null, avatars: {} }
  if (!key) return empty
  try {
    const bytes = await cache.get(key)
    if (!bytes) return empty
    const v = JSON.parse(Buffer.from(bytes).toString('utf8')) as Partial<PeopleIndex>
    const me = v.me && typeof v.me.login === 'string' && typeof v.me.accountId === 'string' ? v.me : null
    return { me, avatars: v.avatars && typeof v.avatars === 'object' ? v.avatars : {} }
  } catch {
    return empty
  }
}

async function writeIndex(cache: CacheStore, provider: string, index: PeopleIndex): Promise<void> {
  const key = indexKey(provider)
  if (key) await cache.put(key, new Uint8Array(Buffer.from(JSON.stringify(index), 'utf8')))
}

/** Untrusted image bytes to a small square WebP; null when they aren't an image sharp can decode. */
export async function reencodeAvatar(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const out = await sharp(Buffer.from(bytes), { limitInputPixels: AVATAR_INPUT_PIXELS, failOn: 'error', animated: false })
      .resize(AVATAR_PX, AVATAR_PX, { fit: 'cover' })
      .webp({ quality: 80 })
      .toBuffer()
    return new Uint8Array(out)
  } catch {
    return null
  }
}

const G = globalThis as unknown as { __ggPeopleRefreshed?: Map<number, number> }
const refreshed = () => (G.__ggPeopleRefreshed ??= new Map())

const isSignedIn = (accounts: readonly BrokerAccount[], accountId: string) => accounts.some((a) => a.accountId === accountId && a.state === 'signed-in')

const loginMapOf = (conn: Doc | undefined): { login: string; profile: number }[] =>
  Array.isArray(conn?.loginMap) ? (conn.loginMap as { login?: unknown; profile?: unknown }[]).filter((e) => typeof e.login === 'string' && Number.isInteger(e.profile)).map((e) => ({ login: e.login as string, profile: e.profile as number })) : []

export interface PeopleRefreshDeps {
  payload: Payload
  provider: TaskProvider
  accounts?: () => Promise<BrokerAccount[]>
  now?: () => Date
  cache?: CacheStore | null
}

/**
 * Who the connection's people are, and their avatars: the signed-in person, and everyone assigned on its items
 * or matched in Settings. At most every PEOPLE_REFRESH_MS per connection (unless `force`), and nothing at all
 * while the account is signed out. Never throws: a failure only leaves initials.
 */
export async function refreshPeople(deps: PeopleRefreshDeps, conn: Doc, opts: { force?: boolean } = {}): Promise<{ fetched: number }> {
  const none = { fetched: 0 }
  const { provider, payload } = deps
  const cache = deps.cache === undefined ? sharedCache() : deps.cache
  const name = String(conn.provider ?? '')
  if (!cache || !provider.avatar || !(provider.people || provider.me) || !indexKey(name)) return none
  const t = (deps.now ?? (() => new Date()))()
  const last = refreshed().get(conn.id)
  if (!opts.force && last !== undefined && t.getTime() - last < PEOPLE_REFRESH_MS) return none
  const accountId = String(conn.accountId ?? '')
  try {
    const index = await readIndex(cache, name)
    if (!isSignedIn((await deps.accounts?.().catch(() => [])) ?? [], accountId)) {
      // Signed out: nothing is fetched, and the person using GameGrid is no longer shown as that account.
      if (index.me?.accountId === accountId) await writeIndex(cache, name, { ...index, me: null })
      return none
    }
    refreshed().set(conn.id, t.getTime())
    const me = (await provider.me?.(accountId).catch(() => null)) ?? null
    index.me = me ? { accountId, login: me.login, ...(me.name ? { name: me.name } : {}) } : null

    const wanted = new Set<string>(loginMapOf(conn).map((e) => e.login.toLowerCase()))
    if (me) wanted.add(me.login.toLowerCase())
    const items = (await payload.find({ collection: 'remote-items' as never, where: { connection: { equals: conn.id } } as never, select: { assignees: true } as never, limit: 0, pagination: false, depth: 0 })).docs as unknown as Doc[]
    for (const item of items) for (const l of Array.isArray(item.assignees) ? item.assignees : []) if (typeof l === 'string') wanted.add(l.toLowerCase())

    const urls = new Map<string, string>()
    if (me?.avatarUrl) urls.set(me.login.toLowerCase(), me.avatarUrl)
    for (const repo of Array.isArray(conn.repos) ? (conn.repos as { fullName?: unknown }[]) : []) {
      if (typeof repo.fullName !== 'string' || !provider.people) continue
      for (const p of await provider.people(accountId, repo.fullName, PEOPLE_PER_REPO).catch(() => [])) if (p.avatarUrl && !urls.has(p.login.toLowerCase())) urls.set(p.login.toLowerCase(), p.avatarUrl)
    }

    let fetched = 0
    for (const login of wanted) {
      if (fetched >= AVATARS_PER_PASS) break
      const url = urls.get(login)
      const key = avatarKey(name, login)
      if (!url || !key) continue
      const had = index.avatars[login]
      if (had?.url === url && t.getTime() - Date.parse(had.at) < AVATAR_STALE_MS && (await cache.has(key))) continue
      const bytes = await provider.avatar(accountId, url).catch(() => null)
      const webp = bytes ? await reencodeAvatar(bytes) : null
      if (!webp) continue
      await cache.put(key, webp)
      index.avatars[login] = { url, at: t.toISOString() }
      fetched++
    }
    await writeIndex(cache, name, index)
    return { fetched }
  } catch {
    return none
  }
}

/** For tests: forget when each connection was last refreshed. */
export const resetPeopleRefresh = () => refreshed().clear()

export interface PeopleRow {
  id: number
  project?: number | null
  assignees: number[]
}

/**
 * The Assignees column for a page of tasks. `me`: the profile of the person using GameGrid. `accounts`: the
 * tracker accounts as main reports them (the person counts as signed in only if listed signed in).
 */
export async function peopleForRows(payload: Payload, rows: readonly PeopleRow[], me: number, accounts?: () => Promise<BrokerAccount[]>, cacheIn?: CacheStore | null): Promise<Map<number, PersonView[]>> {
  const out = new Map<number, PersonView[]>()
  if (!rows.length) return out
  const cache = cacheIn === undefined ? sharedCache() : cacheIn
  const find = async (collection: string, where: Record<string, unknown>, select?: Record<string, true>) =>
    (await payload.find({ collection: collection as never, where: where as never, ...(select ? { select: select as never } : {}), limit: 0, pagination: false, depth: 0 })).docs as unknown as Doc[]
  const idOf = (v: unknown) => Number(typeof v === 'object' && v ? (v as Doc).id : v)

  const profileIds = [...new Set(rows.flatMap((r) => r.assignees))]
  const projects = [...new Set(rows.map((r) => r.project).filter((p): p is number => typeof p === 'number'))]

  // Wave 1: independent lookups in parallel with narrow column selects.
  const [links, profiles, signed] = await Promise.all([
    find('task-links', { task: { in: rows.map((r) => r.id) } }, { task: true, connection: true, remoteItem: true }),
    profileIds.length ? find('profiles', { id: { in: profileIds } }, { name: true }) : Promise.resolve([]),
    accounts ? accounts().catch(() => [] as BrokerAccount[]) : Promise.resolve([] as BrokerAccount[]),
  ])
  const linkOf = new Map(links.map((l) => [idOf(l.task), l]))
  const profileName = new Map(profiles.map((p) => [p.id, String(p.name ?? '')]))

  // Wave 2: remote items and task connections in parallel (narrow selects; skip when empty).
  const connOr: Record<string, unknown>[] = []
  if (projects.length) connOr.push({ project: { in: projects } })
  if (links.length) connOr.push({ id: { in: links.map((l) => idOf(l.connection)) } })
  const [items, conns] = await Promise.all([
    links.length ? find('remote-items', { id: { in: links.map((l) => idOf(l.remoteItem)) } }, { assignees: true }) : Promise.resolve([]),
    connOr.length
      ? find('task-connections', connOr.length === 1 ? connOr[0]! : { or: connOr }, { project: true, provider: true, accountId: true, loginMap: true })
      : Promise.resolve([]),
  ])
  const itemOf = new Map(items.map((i) => [i.id, i]))
  const connById = new Map(conns.map((c) => [c.id, c]))
  const connByProject = new Map<number, Doc>()
  const connMaps = new Map<number, { loginByProfile: Map<number, string>; profileByLogin: Map<string, number> }>()
  for (const c of conns) {
    if (!connByProject.has(idOf(c.project))) connByProject.set(idOf(c.project), c)
    const map = loginMapOf(c)
    const loginByProfile = new Map<number, string>()
    const profileByLogin = new Map<string, number>()
    for (const e of map) {
      loginByProfile.set(e.profile, e.login)
      profileByLogin.set(e.login.toLowerCase(), e.profile)
    }
    connMaps.set(c.id, { loginByProfile, profileByLogin })
  }

  // Preload unique provider indexes in parallel.
  const providers = [...new Set(conns.map((c) => String(c.provider ?? '')).filter(Boolean))]
  const indexes = new Map<string, PeopleIndex>()
  await Promise.all(
    providers.map(async (provider) => {
      indexes.set(provider, cache ? await readIndex(cache, provider) : { me: null, avatars: {} })
    }),
  )

  // Gather unique (provider, login) avatar keys and check cache in parallel.
  const avatarKeyPairs = new Map<string, string>()
  const queueAvatarKey = (provider: string, login: string | null) => {
    if (!provider || !login || !cache) return
    const key = avatarKey(provider, login)
    if (key && !avatarKeyPairs.has(key)) avatarKeyPairs.set(key, avatarPath(provider, login))
  }
  const has = new Map<string, boolean>()
  const avatarFor = (provider: string, login: string | null): string | null => {
    if (!provider || !login || !cache) return null
    const key = avatarKey(provider, login)
    return key && has.get(key) ? avatarPath(provider, login) : null
  }

  const rowPlans: { row: PeopleRow; provider: string; entries: { key: string; name: string; login: string | null; me: boolean }[] }[] = []
  for (const row of rows) {
    const link = linkOf.get(row.id)
    const conn = (link ? connById.get(idOf(link.connection)) : undefined) ?? (typeof row.project === 'number' ? connByProject.get(row.project) : undefined)
    const provider = conn ? String(conn.provider ?? '') : ''
    const idx = provider ? indexes.get(provider) ?? null : null
    const meOn = idx?.me && isSignedIn(signed, idx.me.accountId) && signed.some((a) => a.accountId === idx.me!.accountId && a.login.toLowerCase() === idx.me!.login.toLowerCase()) ? idx.me : null
    const maps = conn ? connMaps.get(conn.id) : undefined
    const entries: { key: string; name: string; login: string | null; me: boolean }[] = []
    const seen = new Set<string>()
    const add = (p: { key: string; name: string; login: string | null; me: boolean }) => {
      if (p.login) {
        const lower = p.login.toLowerCase()
        if (seen.has(lower)) return
        seen.add(lower)
        queueAvatarKey(provider, p.login)
      }
      entries.push(p)
    }
    const asMe = () => ({ key: `me:${meOn!.login.toLowerCase()}`, name: meOn!.name || meOn!.login, login: meOn!.login, me: true })
    for (const profile of row.assignees) {
      if (profile === me && meOn) add(asMe())
      else add({ key: `profile:${profile}`, name: profileName.get(profile) || `#${profile}`, login: maps?.loginByProfile.get(profile) ?? null, me: false })
    }
    const item = link ? itemOf.get(idOf(link.remoteItem)) : undefined
    for (const login of Array.isArray(item?.assignees) ? (item.assignees as unknown[]) : []) {
      if (typeof login !== 'string' || !login) continue
      const profile = maps?.profileByLogin.get(login.toLowerCase()) ?? null
      if ((profile === me || login.toLowerCase() === meOn?.login.toLowerCase()) && meOn) add(asMe())
      else if (profile !== null && row.assignees.includes(profile)) continue
      else add({ key: `login:${login.toLowerCase()}`, name: profile !== null ? profileName.get(profile) || login : login, login, me: false })
    }
    rowPlans.push({ row, provider, entries })
  }

  if (cache && avatarKeyPairs.size > 0) {
    await Promise.all(
      [...avatarKeyPairs.keys()].map(async (key) => {
        has.set(key, await cache.has(key).catch(() => false))
      }),
    )
  }

  for (const plan of rowPlans) {
    out.set(
      plan.row.id,
      plan.entries.map((p) => ({ ...p, avatar: avatarFor(plan.provider, p.login) })),
    )
  }
  return out
}

/** GET /runtime/avatars/:provider/:login: the cached WebP, or 404 (the page then shows initials). Never fetches. */
export async function handleAvatar(provider: string, rawLogin: string, req: Request, cacheIn?: CacheStore | null): Promise<Response> {
  const notFound = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })
  let login: string
  try {
    login = decodeURIComponent(rawLogin)
  } catch {
    return notFound()
  }
  const key = avatarKey(provider, login)
  const cache = cacheIn === undefined ? sharedCache() : cacheIn
  if (!key || !cache) return notFound()
  const bytes = await cache.get(key).catch(() => null)
  if (!bytes) return notFound()
  const etag = `"${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}"`
  const headers: Record<string, string> = {
    'Content-Type': 'image/webp',
    'Content-Length': String(bytes.length),
    'Cache-Control': 'private, max-age=0, must-revalidate',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
  }
  if (req.headers.get('if-none-match')?.split(',').some((t) => t.trim() === etag)) return new Response(null, { status: 304, headers: { ...headers, 'Content-Length': '0' } })
  return new Response(bytes as BodyInit, { status: 200, headers })
}
