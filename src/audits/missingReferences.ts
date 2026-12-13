/**
 * A4: which indexed files reference a missing target? A reference is missing (UseState 'missing' in
 * src/model/references.ts) when it has no target file, or its target record is not present. Files are
 * read in batches with one joined query each, never one query per file.
 */
import { sql } from 'drizzle-orm'
import { z } from 'zod'

import { rowReader } from '../lib/pagedRows'
import { unscopedKey } from '../model/references'
import type { Audit } from './types'
import { yieldNow } from './util'

/** Files per query. */
const BATCH = 200
/** What `usesOf` looks at per file by default: only the first rows in analyzer/ordinal order count. */
const ROWS_PER_FILE = 200

type MissingRow = {
  source_file_id: string
  kind: string
  target_path: string | null
  target_key: string | null
}

export const missingReferencesAudit: Audit<Record<string, never>> = {
  id: 'missing-references',
  title: 'Missing references',
  question: 'Which files point to something that is missing?',
  cheap: false,
  params: z.strictObject({}),
  async *run(ctx) {
    const db = rowReader(ctx.payload)
    const files = await ctx.files()
    for (let i = 0; i < files.length; i += BATCH) {
      await yieldNow(ctx.signal)
      const batch = files.slice(i, i + BATCH)
      const wanted = sql.join(batch.map((f) => sql`${String(f.id)}`), sql`, `)
      // The window numbers each file's rows in the order `usesOf` lists them; only the first
      // ROWS_PER_FILE are looked at, and of those the ones without a present target are the findings.
      const rows = await db.all<MissingRow>(sql`
        SELECT source_file_id, kind, target_path, target_key FROM (
          SELECT r.source_file_id AS source_file_id, r.kind AS kind, r.target_path AS target_path, r.target_key AS target_key,
                 r.target_file_id AS target_file_id, t.id AS target_row, t.status AS target_status,
                 ROW_NUMBER() OVER (PARTITION BY r.source_file_id ORDER BY r.analyzer, r.ordinal, r.id) AS rn,
                 r.analyzer AS analyzer, r.ordinal AS ordinal, r.id AS id
          FROM file_references r
          LEFT JOIN files t ON t.id = CAST(r.target_file_id AS INTEGER) AND r.target_file_id NOT GLOB '*[^0-9]*' AND r.target_file_id != ''
          WHERE r.source_file_id IN (${wanted})
        )
        WHERE rn <= ${ROWS_PER_FILE}
          AND (target_file_id IS NULL OR target_file_id = '' OR (target_row IS NOT NULL AND target_status != 'present'))
        ORDER BY source_file_id, analyzer, ordinal, id
      `)
      const bySource = new Map<string, MissingRow[]>()
      for (const row of rows) {
        const list = bySource.get(String(row.source_file_id))
        if (list) list.push(row)
        else bySource.set(String(row.source_file_id), [row])
      }
      for (const file of batch) {
        for (const row of bySource.get(String(file.id)) ?? []) {
          const targetKey = row.target_key ? unscopedKey(row.target_key) : null
          const target = row.target_path ?? targetKey ?? 'unknown target'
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
              targetPath: row.target_path ?? null,
              targetKey,
            },
          }
        }
      }
    }
  },
}
