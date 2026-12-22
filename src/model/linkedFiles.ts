/** Server only: the "Made from" and "Exports" lists of one file, from File IO's export links. */
import type { Payload } from 'payload'

import type { LinkedFile } from '@/components/app/LinkedFiles'
import { AUTHORING_EXTS, STALE_TAG, exportsMadeFrom } from '@/indexer/exportLinks'
import type { ExportLinksData } from '@/indexer/exportLinks'
import { effectiveTagsMany } from '@/model'

const MAX_SHOWN = 100

export async function loadLinkedFiles(payload: Payload, fileId: number, relPath: string, exportData: unknown): Promise<{ madeFrom: LinkedFile[]; exports: LinkedFile[]; exportsTotal: number }> {
  const from = ((exportData as ExportLinksData | null | undefined)?.authoring ?? []).slice(0, MAX_SHOWN)
  // The reverse lookup reads every link in the library, so only authoring files ask for it.
  const authoring = AUTHORING_EXTS.has(relPath.slice(relPath.lastIndexOf('.') + 1).toLowerCase())
  const made = authoring ? await exportsMadeFrom(payload, fileId) : []
  const ids = [...new Set([...from, ...made].map((l) => Number(l.fileId)))]
  if (!ids.length) return { madeFrom: [], exports: [], exportsTotal: 0 }
  const found: { id: number | string; name?: string | null; relPath?: string | null }[] = []
  for (let i = 0; i < ids.length; i += 400) found.push(...(await payload.find({ collection: 'files', where: { id: { in: ids.slice(i, i + 400) } }, limit: 0, pagination: false, depth: 0, select: { name: true, relPath: true } })).docs)
  const byId = new Map(found.map((f) => [Number(f.id), f]))
  // Effective tags, so a stale tag the user removed stays removed here too.
  const targets = made.map((l) => ({ relationTo: 'files' as const, value: Number(l.fileId) }))
  const tags = targets.length ? await effectiveTagsMany(payload, targets) : new Map()
  const stale = (id: number) => (tags.get(`files:${id}`) ?? []).some((t: { name: string }) => t.name === STALE_TAG)
  const rows = (links: { fileId: number | string; rule: string }[], mark: boolean): LinkedFile[] =>
    links.flatMap((l) => {
      const f = byId.get(Number(l.fileId))
      return f ? [{ id: Number(f.id), name: String(f.name), relPath: String(f.relPath), rule: l.rule, stale: mark && stale(Number(f.id)) }] : []
    })
  const all = rows(made, true).sort((a, b) => Number(b.stale) - Number(a.stale) || a.relPath.localeCompare(b.relPath))
  return { madeFrom: rows(from, false), exports: all.slice(0, MAX_SHOWN), exportsTotal: all.length }
}
