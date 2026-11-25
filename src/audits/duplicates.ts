/** A3: which files are identical copies? Checksums from the index; nothing is read. */
import { z } from 'zod'

import type { Audit, AuditFile } from './types'
import { formatBytes, yieldNow } from './util'

export const duplicatesAudit: Audit<Record<string, never>> = {
  id: 'duplicates',
  title: 'Duplicates',
  question: 'Which files are identical copies?',
  cheap: false,
  params: z.strictObject({}),
  async *run(ctx) {
    const groups = new Map<string, AuditFile[]>()
    let seen = 0
    for (const file of await ctx.files()) {
      if (++seen % 2000 === 0) await yieldNow(ctx.signal)
      if (!file.checksum || file.size <= 0) continue
      const key = `${file.checksum}\0${file.size}`
      const list = groups.get(key)
      if (list) list.push(file)
      else groups.set(key, [file])
    }
    const wasted = (g: AuditFile[]) => g[0].size * (g.length - 1)
    // The most wasteful groups first, so that a capped run keeps what matters.
    const found = [...groups.values()].filter((g) => g.length > 1).sort((a, b) => wasted(b) - wasted(a) || (a[0].relPath < b[0].relPath ? -1 : 1))
    let i = 0
    for (const group of found) {
      const sample = group.slice(0, 6)
      for (const file of group) {
        if (++i % 1000 === 0) await yieldNow(ctx.signal)
        yield {
          fileId: file.id,
          sourceId: file.sourceId,
          path: file.relPath,
          severity: 'info',
          code: 'duplicate',
          message: `one of ${group.length} identical files of ${formatBytes(file.size)}; the copies waste ${formatBytes(wasted(group))}`,
          data: {
            group: file.checksum,
            copies: group.length,
            size: file.size,
            wastedBytes: wasted(group),
            others: sample.filter((o) => o !== file).slice(0, 5).map((o) => o.relPath),
          },
        }
      }
    }
  },
}
