/**
 * Pure binary lock & enterprise VCS metadata types and CLI output parsers.
 * Supports Git LFS (`git lfs locks`), Perforce Helix Core (`p4 -ztag opened`), and
 * Unity VCS / Plastic SCM (`cm lock list`). Zero Node builtins — safe in browser bundles.
 */

export type VcsLockProvider = 'git-lfs' | 'perforce' | 'plastic'

export const VCS_PROVIDER_LABELS: Readonly<Record<VcsLockProvider, string>> = {
  'git-lfs': 'Git LFS',
  perforce: 'Perforce',
  plastic: 'Unity VCS',
}

export interface VcsLockEntry {
  provider: VcsLockProvider
  sourceId: string
  /** Forward-slash root-relative path inside the folder source (never absolute). */
  relPath: string
  /** Resolved `files` collection ID when indexed, else null. */
  fileId: number | null
  owner: string
  detail?: string
  exclusive: boolean
  isMine?: boolean
  lockedAt?: string
}

export interface VcsProviderStatus {
  provider: VcsLockProvider
  sourceId: string
  sourceName: string
  detected: boolean
  available: boolean
  lockCount: number
  error?: string
}

export interface VcsLocksSnapshot {
  checkedAt: string
  locks: VcsLockEntry[]
  providers: VcsProviderStatus[]
}

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g
const BIDI_CHARS_RE = /[\u202a-\u202e\u2066-\u2069\u200e\u200f]/g

/** Strips control and Unicode bidi characters, collapses whitespace, and caps length. */
export function cleanVcsText(raw: unknown, maxLen = 120): string {
  const cleaned = String(raw ?? '')
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(BIDI_CHARS_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length <= maxLen) return cleaned
  return cleaned.slice(0, Math.max(0, maxLen - 1)).trimEnd() + '…'
}

/**
 * Normalizes a VCS-reported path to a safe forward-slash root-relative path.
 * Rejects NUL bytes, drive letters, UNC paths, and `..` traversal segments.
 */
export function normalizeLockRelPath(raw: unknown, subRootRel = ''): string | null {
  if (typeof raw !== 'string') return null
  if (raw.includes('\u0000')) return null
  let norm = raw.replace(BIDI_CHARS_RE, '').trim().replace(/\\/g, '/')
  if (!norm) return null
  // Reject UNC paths (`//server/share`) and Windows drive letters (`C:/...`).
  if (norm.startsWith('//') || /^[a-zA-Z]:/.test(norm)) return null
  // Strip leading `./` or single `/` (Git LFS / Plastic often emit leading `/`).
  norm = norm.replace(/^(?:\.\/)+/, '').replace(/^\/+/, '')
  if (!norm) return null
  const parts = norm.split('/')
  const safeParts: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') return null
    if (part.includes('\u0000')) return null
    safeParts.push(part)
  }
  if (!safeParts.length) return null

  const cleanSub = subRootRel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (cleanSub) {
    const subParts = cleanSub.split('/').filter(Boolean)
    if (subParts.some((p) => p === '..' || p === '.' || p.includes('\u0000') || /^[a-zA-Z]:/.test(p))) {
      return null
    }
    return [...subParts, ...safeParts].join('/')
  }
  return safeParts.join('/')
}

function dedupeLocks(entries: VcsLockEntry[]): VcsLockEntry[] {
  const seen = new Map<string, VcsLockEntry>()
  for (const entry of entries) {
    const key = `${entry.provider}:${entry.sourceId}:${entry.relPath.toLowerCase()}:${entry.owner.toLowerCase()}`
    const prev = seen.get(key)
    if (!prev) {
      seen.set(key, entry)
      continue
    }
    // Prefer entry with more concrete ownership or exclusivity.
    if (
      (prev.isMine === undefined && entry.isMine !== undefined) ||
      (prev.isMine === true && entry.isMine === false) ||
      (!prev.exclusive && entry.exclusive)
    ) {
      seen.set(key, entry)
    }
  }
  return [...seen.values()].sort(
    (a, b) => a.relPath.localeCompare(b.relPath) || a.provider.localeCompare(b.provider) || a.owner.localeCompare(b.owner),
  )
}

interface RawLfsLock {
  id?: unknown
  path?: unknown
  owner?: { name?: unknown } | unknown
  locked_at?: unknown
}

function toLfsEntry(raw: RawLfsLock, sourceId: string, subRootRel: string, isMine?: boolean): VcsLockEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const relPath = normalizeLockRelPath(raw.path, subRootRel)
  if (!relPath) return null
  const rawOwner =
    raw.owner && typeof raw.owner === 'object' && 'name' in raw.owner
      ? (raw.owner as { name?: unknown }).name
      : raw.owner
  const owner = cleanVcsText(rawOwner || 'unknown', 80) || 'unknown'
  const idStr = raw.id != null ? cleanVcsText(raw.id, 40) : ''
  const lockedAt = typeof raw.locked_at === 'string' && raw.locked_at.trim() ? cleanVcsText(raw.locked_at, 40) : undefined
  return {
    provider: 'git-lfs',
    sourceId,
    relPath,
    fileId: null,
    owner,
    ...(idStr ? { detail: `ID:${idStr}` } : {}),
    exclusive: true,
    ...(isMine !== undefined ? { isMine } : {}),
    ...(lockedAt ? { lockedAt } : {}),
  }
}

/**
 * Parses `git lfs locks --verify --json`, `git lfs locks --json`, or legacy tab-delimited output.
 */
export function parseGitLfsLocks(stdout: string, sourceId: string, subRootRel = ''): VcsLockEntry[] {
  const trimmed = stdout.trim()
  if (!trimmed) return []

  const entries: VcsLockEntry[] = []
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const e = toLfsEntry(item as RawLfsLock, sourceId, subRootRel)
          if (e) entries.push(e)
        }
        return dedupeLocks(entries)
      }
      if (parsed && typeof parsed === 'object') {
        const obj = parsed as { ours?: unknown; theirs?: unknown; locks?: unknown }
        if (Array.isArray(obj.ours)) {
          for (const item of obj.ours) {
            const e = toLfsEntry(item as RawLfsLock, sourceId, subRootRel, true)
            if (e) entries.push(e)
          }
        }
        if (Array.isArray(obj.theirs)) {
          for (const item of obj.theirs) {
            const e = toLfsEntry(item as RawLfsLock, sourceId, subRootRel, false)
            if (e) entries.push(e)
          }
        }
        if (!Array.isArray(obj.ours) && !Array.isArray(obj.theirs) && Array.isArray(obj.locks)) {
          for (const item of obj.locks) {
            const e = toLfsEntry(item as RawLfsLock, sourceId, subRootRel)
            if (e) entries.push(e)
          }
        }
        return dedupeLocks(entries)
      }
    } catch {
      // Fall through to legacy line parser only if not valid JSON.
    }
  }

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    // Legacy format: "<path>\t<owner>\tID:<id>" (or multiple spaces separating columns).
    const parts = line.includes('\t') ? line.split('\t').map((p) => p.trim()) : line.split(/\s{2,}/).map((p) => p.trim())
    if (parts.length < 2) continue
    const relPath = normalizeLockRelPath(parts[0], subRootRel)
    if (!relPath) continue
    const owner = cleanVcsText(parts[1], 80) || 'unknown'
    const idPart = parts.slice(2).find((p) => /^ID:/i.test(p))
    entries.push({
      provider: 'git-lfs',
      sourceId,
      relPath,
      fileId: null,
      owner,
      ...(idPart ? { detail: cleanVcsText(idPart, 40) } : {}),
      exclusive: true,
    })
  }
  return dedupeLocks(entries)
}

function relativeToWorkspace(
  clientFile: string,
  workspaceRootAbs: string,
  os: 'win32' | 'darwin' | 'linux',
): string | null {
  if (!clientFile || clientFile.includes('\u0000') || !workspaceRootAbs) return null
  const isWin = os === 'win32'
  const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '')
  const root = norm(workspaceRootAbs)
  const file = norm(clientFile)
  if (!root || !file) return null
  if (isWin) {
    if (!/^[a-zA-Z]:\//.test(root + '/') || !/^[a-zA-Z]:\//.test(file)) return null
    const rootLow = root.toLowerCase()
    const fileLow = file.toLowerCase()
    if (!fileLow.startsWith(rootLow + '/')) return null
    return normalizeLockRelPath(file.slice(root.length + 1))
  }
  if (!root.startsWith('/') || !file.startsWith('/')) return null
  const prefix = root === '/' ? '/' : root + '/'
  if (!file.startsWith(prefix)) return null
  return normalizeLockRelPath(file.slice(prefix.length))
}

/**
 * Parses `p4 -ztag opened -a ...` output into root-relative lock/checkout entries.
 * Drops any entry whose `clientFile` falls outside `workspaceRootAbs`.
 */
export function parsePerforceZtagOpened(
  stdout: string,
  sourceId: string,
  workspaceRootAbs: string,
  os: 'win32' | 'darwin' | 'linux',
  currentUser?: string,
): VcsLockEntry[] {
  const stanzas: Record<string, string>[] = []
  let current: Record<string, string> = {}

  const flush = () => {
    if (Object.keys(current).length > 0) {
      stanzas.push(current)
      current = {}
    }
  }

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    if (!line.trim()) {
      flush()
      continue
    }
    const m = /^\.\.\.\s+(\S+)(?:\s+(.*))?$/.exec(line)
    if (!m) continue
    const key = m[1]!
    const value = (m[2] ?? '').trim()
    // Some p4 builds omit blank lines between stanzas; a repeated depotFile starts a new record.
    if (key === 'depotFile' && Object.hasOwn(current, 'depotFile')) {
      flush()
    }
    current[key] = value
  }
  flush()

  const me = currentUser ? currentUser.trim().toLowerCase() : ''
  const entries: VcsLockEntry[] = []

  for (const s of stanzas) {
    const clientFile = s.clientFile
    if (!clientFile) continue
    const relPath = relativeToWorkspace(clientFile, workspaceRootAbs, os)
    if (!relPath) continue

    const owner = cleanVcsText(s.user || s.client || 'unknown', 80) || 'unknown'
    const action = cleanVcsText(s.action || '', 32)
    const change = cleanVcsText(s.change || '', 32)
    const detailParts: string[] = []
    if (action) detailParts.push(action)
    if (change) detailParts.push(/^\d+$/.test(change) ? `CL ${change}` : change)
    const detail = detailParts.length ? detailParts.join(' · ') : undefined

    const fileType = (s.type ?? '').toLowerCase()
    const hasOurLock = Object.hasOwn(s, 'ourLock')
    const hasOtherLock = Object.hasOwn(s, 'otherLock')
    const hasPlusL = /\+[a-z]*l/i.test(fileType)
    const exclusive = hasOurLock || hasOtherLock || hasPlusL

    let isMine: boolean | undefined
    if (hasOurLock) isMine = true
    else if (hasOtherLock && me && owner.toLowerCase() !== me) isMine = false
    else if (me) isMine = owner.toLowerCase() === me

    entries.push({
      provider: 'perforce',
      sourceId,
      relPath,
      fileId: null,
      owner,
      ...(detail ? { detail } : {}),
      exclusive,
      ...(isMine !== undefined ? { isMine } : {}),
    })
  }
  return dedupeLocks(entries)
}

/**
 * Parses Unity VCS (Plastic SCM) `cm lock list --format={owner}\t{status}\t{item}` output
 * or default whitespace/column format (`<status> <owner> <path>`).
 */
export function parsePlasticLocks(
  stdout: string,
  sourceId: string,
  subRootRel = '',
  currentUser?: string,
): VcsLockEntry[] {
  const me = currentUser ? currentUser.trim().toLowerCase() : ''
  const entries: VcsLockEntry[] = []

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue

    let ownerRaw = ''
    let statusRaw = ''
    let itemRaw = ''

    if (line.includes('\t')) {
      const cols = line.split('\t').map((c) => c.trim())
      if (cols.length < 3) continue
      ownerRaw = cols[0]!
      statusRaw = cols[1]!
      itemRaw = cols[2]!
    } else {
      const m = /^(Locked|Retained|CheckedOut|Checked\s+Out)\s+(\S+)\s+(.+)$/i.exec(line)
      if (!m) continue
      statusRaw = m[1]!
      ownerRaw = m[2]!
      itemRaw = m[3]!
    }

    const relPath = normalizeLockRelPath(itemRaw, subRootRel)
    if (!relPath) continue
    const owner = cleanVcsText(ownerRaw || 'unknown', 80) || 'unknown'
    const status = cleanVcsText(statusRaw, 32)
    const exclusive = /lock|retain/i.test(status)
    const isMine = me ? owner.toLowerCase() === me : undefined

    entries.push({
      provider: 'plastic',
      sourceId,
      relPath,
      fileId: null,
      owner,
      ...(status ? { detail: status } : {}),
      exclusive,
      ...(isMine !== undefined ? { isMine } : {}),
    })
  }

  return dedupeLocks(entries)
}

/** Case-insensitive lookup key joining `sourceId` and root-relative path. */
export function lockLookupKey(sourceId: string, relPath: string): string {
  return `${sourceId}:${relPath.replace(/\\/g, '/').toLowerCase()}`
}

/**
 * Indexes lock entries by `lockLookupKey(sourceId, relPath)`.
 * When multiple locks exist on one file, prefers another teammate's lock (`isMine === false`)
 * over the user's own, and exclusive locks over shared checkouts.
 */
export function indexVcsLocks(locks: readonly VcsLockEntry[]): Map<string, VcsLockEntry> {
  const rank = (e: VcsLockEntry): number => {
    let score = 0
    if (e.isMine === false) score += 4
    else if (e.isMine === undefined) score += 2
    if (e.exclusive) score += 1
    return score
  }
  const map = new Map<string, VcsLockEntry>()
  for (const entry of locks) {
    const k = lockLookupKey(entry.sourceId, entry.relPath)
    const prev = map.get(k)
    if (!prev || rank(entry) > rank(prev)) {
      map.set(k, entry)
    }
  }
  return map
}
