/** What a link last agreed on, when a login stops being matched to a profile, or is matched to
 * another (a deleted profile, or the matches in Settings). Server only. */
import type { Payload, PayloadRequest } from 'payload'

type Doc = Record<string, unknown> & { id: number }

/**
 * Takes `logins` out of the assignees every link of the connection last agreed on. Without it, matching that
 * login to another profile later would look as if the task had taken the person off, and a Send would.
 */
export async function forgetLogins(payload: Payload, req: PayloadRequest, connectionId: number, logins: readonly string[]): Promise<void> {
  const gone = new Set(logins.map((l) => l.trim().toLowerCase()))
  const links = (await payload.find({ collection: 'task-links' as never, where: { connection: { equals: connectionId } } as never, limit: 0, pagination: false, depth: 0, req })).docs as unknown as Doc[]
  for (const link of links) {
    const base = link.base as { v?: unknown; local?: Record<string, string>; remote?: Record<string, string> } | null
    if (base?.v !== 2) continue
    const strip = (side: Record<string, string> | undefined) => {
      const key = side?.assignees
      // A list of logins, as hybrid.ts keeps it; a side not seen yet stays as it is.
      if (!key?.startsWith('[')) return side
      const list = (JSON.parse(key) as string[]).filter((l) => !gone.has(l))
      return { ...side, assignees: JSON.stringify(list) }
    }
    const next = { ...base, local: strip(base.local), remote: strip(base.remote) }
    if (JSON.stringify(next) !== JSON.stringify(base)) await payload.update({ collection: 'task-links' as never, id: link.id, data: { base: next } as never, depth: 0, req })
  }
}
