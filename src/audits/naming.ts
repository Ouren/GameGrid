/** A1: which files break the project's naming schema? Names and paths only. */
import { z } from 'zod'

import { getActiveSchema } from '../naming/active'
import { evaluateName } from '../naming/evaluate'
import { REPO_NAMING_DIR } from '../storage/projectConfig'
import type { Audit } from './types'
import { folderOf, yieldNow } from './util'

export const namingAudit: Audit<Record<string, never>> = {
  id: 'naming',
  title: 'Naming',
  question: "Which files break the project's naming schema?",
  cheap: true,
  params: z.strictObject({}),
  async *run(ctx) {
    const { active } = await getActiveSchema(ctx.payload, ctx.projectId)
    if (!active.rules.length) {
      yield { path: '.', severity: 'info', code: 'naming-no-schema', message: 'This project has no naming rules yet.' }
      return
    }
    const uncovered = new Map<string, { sourceId: string; folder: string; count: number }>()
    let i = 0
    for (const file of await ctx.files()) {
      if (++i % 500 === 0) await yieldNow(ctx.signal)
      if (file.relPath.startsWith(`${REPO_NAMING_DIR}/`)) continue // the schema itself
      const result = evaluateName(file.relPath, file.class, active)
      if (result.status === 'not-covered') {
        const folder = folderOf(file.relPath)
        const key = `${file.sourceId}\0${folder}`
        const entry = uncovered.get(key)
        if (entry) entry.count++
        else uncovered.set(key, { sourceId: file.sourceId, folder, count: 1 })
      } else if (result.status === 'fail') {
        yield {
          fileId: file.id,
          sourceId: file.sourceId,
          path: file.relPath,
          severity: result.severity!,
          code: 'naming-fail',
          message: `${result.problems.map((p) => p.message).join('; ')} (rule "${result.ruleId}")`,
          ...(result.suggestion ? { suggestion: result.suggestion } : {}),
          data: { rule: result.ruleId, problems: result.problems.map((p) => p.code) },
        }
      }
    }
    for (const u of uncovered.values()) {
      yield {
        sourceId: u.sourceId,
        path: u.folder,
        severity: 'info',
        code: 'naming-not-covered',
        message: `${u.count} ${u.count === 1 ? 'file is' : 'files are'} not covered by any naming rule`,
        data: { count: u.count },
      }
    }
  },
}
