/**
 * What a list page was showing the last time, kept for this window only (sessionStorage), so that "Back to files"
 * returns to the same search, filters and place, and so does the sidebar's Files link. A list keeps its state in its
 * URL; this keeps the last such query per list and project. Nothing leaves the browser, and a bad or stale entry is
 * dropped, never trusted: the query is only used if it is a plain query string for the same list.
 */

export interface ListMemory {
  /** The list's query string, with its "?", or empty for the plain list. */
  search: string
  /** The scroll position of the list when a row was opened. */
  scroll?: number
  /** The row that was opened (a file or task id). */
  openedId?: number
  /** Set by the Back link: the list should scroll back and focus the opened row once, then clear this. */
  restore?: boolean
}

const MAX_SEARCH = 2000
const CHANGED = 'gg-list-memory'
const changed = () => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGED))
}

/** For useSyncExternalStore: told when the memory changes in this window (and in another one). */
export function subscribeListMemory(onChange: () => void): () => void {
  window.addEventListener(CHANGED, onChange)
  window.addEventListener('storage', onChange)
  return () => {
    window.removeEventListener(CHANGED, onChange)
    window.removeEventListener('storage', onChange)
  }
}
const keyOf = (list: string, scope: string | number) => `gg:list:${scope}:${list}`

const storage = (): Storage | null => {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

/** A query string that is safe to put after the list's path: "?" then name=value pairs, no fragment, bounded. */
export function validSearch(search: unknown): search is string {
  return typeof search === 'string' && (search === '' || (search.length > 1 && search.length <= MAX_SEARCH && search.startsWith('?'))) && !search.includes('#') && !/[\s\\<>"]/.test(search)
}

export function recallList(list: string, scope: string | number): ListMemory | null {
  const s = storage()
  if (!s) return null
  try {
    const raw = s.getItem(keyOf(list, scope))
    if (!raw) return null
    const m = JSON.parse(raw) as Partial<ListMemory>
    if (!validSearch(m.search)) return null
    return {
      search: m.search,
      ...(typeof m.scroll === 'number' && Number.isFinite(m.scroll) && m.scroll >= 0 ? { scroll: m.scroll } : {}),
      ...(typeof m.openedId === 'number' && Number.isSafeInteger(m.openedId) ? { openedId: m.openedId } : {}),
      ...(m.restore === true ? { restore: true } : {}),
    }
  } catch {
    return null
  }
}

export function rememberList(list: string, scope: string | number, patch: Partial<ListMemory>): void {
  const s = storage()
  if (!s) return
  const cur = recallList(list, scope)
  const next = { ...(cur ?? {}), ...patch }
  if (!validSearch(next.search)) return
  try {
    s.setItem(keyOf(list, scope), JSON.stringify(next))
    changed()
  } catch {
    // Storage full or blocked: nothing is remembered, nothing breaks.
  }
}

export function forgetList(list: string, scope: string | number): void {
  try {
    storage()?.removeItem(keyOf(list, scope))
    changed()
  } catch {
    // Nothing to forget.
  }
}

/** Where "Back to <list>" goes: the list with its remembered query, or the plain list. */
export function backHref(list: string, mem: ListMemory | null): string {
  return mem ? `${list}${mem.search}` : list
}

/** Takes the "scroll back and focus the opened row" request, once: it is cleared as it is read. */
export function consumeRestore(list: string, scope: string | number): ListMemory | null {
  const mem = recallList(list, scope)
  if (!mem?.restore) return null
  rememberList(list, scope, { restore: false })
  return mem
}
