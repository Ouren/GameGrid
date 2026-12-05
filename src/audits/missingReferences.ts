/** A4: which indexed files reference a missing target? Uses UseState 'missing' from src/model/references.ts. */
import { z } from 'zod'

import { usesOf } from '../model/references'
import type { Audit } from './types'
import { yieldNow } from './util'

export const missingReferencesAudit: Audit<Record<string, never>> = {
  id: 'missing-references',
  title: 'Missing references',
  question: 'Which files point to something that is missing?',
  cheap: false,
  params: z.strictObject({}),
  async *run(ctx) {
    let seen = 0
    for (const file of await ctx.files()) {
      if (++seen % 200 === 0) await yieldNow(ctx.signal)
      const rows = await usesOf(ctx.payload, String(file.id))
      for (const row of rows) {
        if (row.state !== 'missing') continue
        const target = row.targetPath ?? row.targetKey ?? 'unknown target'
        yield {
          fileId: file.id,
          sourceId: file.sourceId,
          path: file.relPath,
          severity: 'warning',
          code: 'missing-reference',
          message: `missing ${row.kind} reference: ${target}`,
          suggestion: 'Restore the missing file or update the reference in the source asset.',
          data: {
            kind: row.kind,
            targetPath: row.targetPath,
            targetKey: row.targetKey,
          },
        }
      }
    }
  },
}
