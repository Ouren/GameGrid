/** A9: which exported files are older than their authoring files? Reads the stale-export derived tag. */
import { z } from 'zod'

import { STALE_TAG } from '../indexer/exportLinks'
import { effectiveTagNamesFor, targetKeyOf } from '../model/tags'
import type { Audit } from './types'
import { yieldNow } from './util'

export const staleExportsAudit: Audit<Record<string, never>> = {
  id: 'stale-exports',
  title: 'Stale or unpublished exports',
  question: 'Which exported files are older than their authoring files?',
  cheap: true,
  params: z.strictObject({}),
  async *run(ctx) {
    const tagged = await effectiveTagNamesFor(ctx.payload, [{ value: STALE_TAG, exact: true }])
    if (!tagged.size) return
    let seen = 0
    for (const file of await ctx.files()) {
      if (++seen % 1000 === 0) await yieldNow(ctx.signal)
      const names = tagged.get(targetKeyOf({ relationTo: 'files', value: file.id }))
      if (!names?.includes(STALE_TAG)) continue
      yield {
        fileId: file.id,
        sourceId: file.sourceId,
        path: file.relPath,
        severity: 'warning',
        code: 'stale-export',
        message: 'authoring file is newer than this export',
        suggestion: 'Re-export from the authoring file or check the link.',
      }
    }
  },
}
