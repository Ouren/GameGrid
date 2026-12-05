/**
 * The browser's writes to tasks, labels and milestones. They go through Payload's REST API (and the
 * move route) rather than server actions, so the request carries the profile cookie and the change
 * log can say who did it. The collections' own hooks validate everything.
 */
export type ApiResult<T = unknown> = { ok: true; doc: T } | { ok: false; error: string; fieldErrors: Record<string, string>; status: number }

interface ErrorBody {
  error?: unknown
  message?: unknown
  errors?: { message?: unknown; data?: { errors?: { path?: unknown; message?: unknown }[] } }[]
}

/** The server's own words where it sent any, per field where it named one. */
export function readError(body: unknown, fallback: string): { error: string; fieldErrors: Record<string, string> } {
  const b = (body ?? {}) as ErrorBody
  const fieldErrors: Record<string, string> = {}
  for (const e of b.errors ?? []) for (const f of e.data?.errors ?? []) if (typeof f.path === 'string' && typeof f.message === 'string') fieldErrors[f.path] ??= f.message
  const said = [Object.values(fieldErrors)[0], b.errors?.[0]?.message, typeof b.error === 'string' ? b.error : (b.error as { message?: unknown } | undefined)?.message, b.message].find((m): m is string => typeof m === 'string' && m.length > 0 && m.length < 300)
  return { error: said ?? fallback, fieldErrors }
}

export async function apiSend<T = unknown>(url: string, method: 'POST' | 'PATCH' | 'DELETE', body: unknown, fallback: string): Promise<ApiResult<T>> {
  try {
    const r = await fetch(url, { method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
    const data = (await r.json().catch(() => null)) as { doc?: T } | null
    if (r.ok) return { ok: true, doc: (data?.doc ?? data) as T }
    return { ok: false, status: r.status, ...readError(data, fallback) }
  } catch {
    return { ok: false, status: 0, error: fallback, fieldErrors: {} }
  }
}

export type MoveField = 'status' | 'assignee' | 'milestone' | 'priority'

export interface Move {
  field: MoveField
  /** For an assignee move: the column the card left. */
  from?: string | number | null
  value: string | number | null
  expectedUpdatedAt?: string
}

export const moveTask = (id: number, move: Move) => apiSend(`/runtime/tasks/${id}/move`, 'POST', move, 'Could not move the task.')

/** Marks each task done; returns the ids that could not be changed. */
export async function markTasksDone(ids: readonly number[]): Promise<number[]> {
  const left: number[] = []
  for (const id of ids) if (!(await moveTask(id, { field: 'status', value: 'done' })).ok) left.push(id)
  return left
}

function toNumericIds(values: unknown): number[] {
  if (!Array.isArray(values)) return []
  const out: number[] = []
  const seen = new Set<number>()
  for (const v of values) {
    const raw = typeof v === 'object' && v !== null && 'id' in v ? (v as { id?: unknown }).id : v
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN
    if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
      seen.add(n)
      out.push(n)
    }
  }
  return out
}

/** Links the given files to an existing task idempotently, without dropping files already on the task. */
export async function linkFilesToTask(
  taskId: string | number,
  fileIds: readonly (string | number)[],
): Promise<{ added: number; already: number }> {
  const want = toNumericIds(fileIds)
  if (want.length === 0) return { added: 0, already: 0 }

  const key = encodeURIComponent(String(taskId))
  let doc: { files?: unknown } | null = null
  const r = await fetch(`/api/tasks/${key}?depth=0`, { cache: 'no-store' })
  const body = (await r.json().catch(() => null)) as ({ doc?: { files?: unknown }; files?: unknown } & Record<string, unknown>) | null
  if (!r.ok) throw new Error(readError(body, 'Could not load the task.').error)
  doc = (body?.doc ?? body) as { files?: unknown } | null

  const existing = toNumericIds(doc?.files)
  const existingSet = new Set(existing)
  const toAdd = want.filter((id) => !existingSet.has(id))
  const already = want.length - toAdd.length
  if (toAdd.length === 0) return { added: 0, already }

  const res = await apiSend(`/api/tasks/${key}`, 'PATCH', { files: [...existing, ...toAdd] }, 'Could not link files to the task.')
  if (!res.ok) throw new Error(res.error)
  return { added: toAdd.length, already }
}
