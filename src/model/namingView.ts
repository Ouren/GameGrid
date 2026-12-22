/** Server only: what the file page's Naming section shows. null when the file's project has no naming rules. */
import type { Payload } from 'payload'

import { namingResultOf } from '@/components/app/namingView'
import type { NamingView } from '@/components/app/namingView'
import { getActiveSchema } from '@/naming/active'

export async function loadNamingView(payload: Payload, sourceId: unknown, data: unknown): Promise<NamingView | null> {
  const result = namingResultOf(data)
  try {
    const source = /^\d{1,15}$/.test(String(sourceId)) ? await payload.findByID({ collection: 'folder-sources', id: Number(sourceId), depth: 0, disableErrors: true }) : null
    const project = source?.project && typeof source.project === 'object' ? source.project.id : source?.project
    if (!project) return result ? { result, rule: null } : null
    const { active } = await getActiveSchema(payload, Number(project))
    if (!result) return active.rules.length ? { result: null, rule: null } : null
    const rule = active.rules.find((r) => r.id === result.rule)
    return { result, rule: rule ? { pattern: rule.pattern, ...(rule.description ? { description: rule.description } : {}) } : null }
  } catch {
    // The section must never stop the file page from showing.
    return result ? { result, rule: null } : null
  }
}
