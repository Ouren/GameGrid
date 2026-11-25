/**
 * The naming routes (docs/contracts/naming-and-audits.md §5). The files under
 * src/app/(frontend)/naming are thin wrappers around these. Server only.
 */
import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'

import { pagedRows, pause } from '../lib/pagedRows'
import { assertSameOrigin } from '../runtime/http'
import { json, queryError, readBody } from '../runtime/jsonRoute'
import { findProject, getActiveSchema, projectSources } from './active'
import { checkName, passes, prepareRule, type NamingProblem } from './evaluate'
import { requestNamingPass, schemaHash } from './pass'
import { MAX_PROPOSE_NAMES, proposeRule } from './propose'
import { namingRuleSchema, parseNamingSchema, schemaIssues } from './schema'

export const PREVIEW_SAMPLES = 20

export interface PreviewResult {
  matched: number
  passed: number
  failed: number
  samples: { path: string; problems: NamingProblem[]; suggestion?: string }[]
}

type Rows = { all<T>(q: unknown): Promise<T[]> }
/** Plain rows: building 50k documents through Payload would take most of the preview's two seconds. */
const db = (payload: Payload) => (payload.db as unknown as { drizzle: Rows }).drizzle

const projectOf = (req: Request) => new URL(req.url).searchParams.get('project') ?? ''

export function handleGetSchema(payload: Payload, req: Request): Promise<Response> {
  return queryError('naming', async () => json(await getActiveSchema(payload, projectOf(req))))
}

export function handlePutSchema(payload: Payload, req: Request): Promise<Response> {
  return queryError('naming', async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const id = projectOf(req)
    const current = await getActiveSchema(payload, id)
    if (current.source === 'repo') return json({ error: 'the schema comes from .gamegrid/naming.json in the repository; edit it there' }, 409)
    const parsed = parseNamingSchema(await readBody(req))
    if (!parsed.ok) return json({ error: 'the schema is not valid', issues: parsed.issues }, 400)
    const project = await findProject(payload, id)
    const settings = { ...((project.settings as Record<string, unknown> | null) ?? {}), naming: parsed.schema }
    await payload.update({ collection: 'projects', id: project.id, data: { settings }, depth: 0 })
    const next = await getActiveSchema(payload, id)
    // Every file is checked again, in the background.
    if (schemaHash(next.active) !== schemaHash(current.active)) await requestNamingPass(payload, id)
    return json(next)
  })
}

export async function previewRule(payload: Payload, projectId: string | number, input: unknown): Promise<PreviewResult | { issues: ReturnType<typeof schemaIssues> }> {
  const rule = namingRuleSchema.safeParse(input)
  if (!rule.success) return { issues: schemaIssues(rule.error) }
  await findProject(payload, projectId)
  const sources = (await projectSources(payload, projectId)).map((s) => String(s.id))
  const out: PreviewResult = { matched: 0, passed: 0, failed: 0, samples: [] }
  if (!sources.length) return out
  const wanted = sql.join(sources.map((s) => sql`${s}`), sql`, `)
  const pages = pagedRows<{ id: number; rel_path: string; class: string }>(
    payload,
    (after, limit) =>
      sql`SELECT id, rel_path, class FROM files WHERE id > ${after} AND +source_id IN (${wanted}) AND +status != 'missing' ORDER BY id LIMIT ${limit}`,
  )
  const prep = prepareRule(rule.data)
  /** The first failures in path order; only these are explained. */
  const worst: string[] = []
  for await (const rows of pages) {
    for (const row of rows) {
      const path = row.rel_path.normalize('NFC')
      if (path.startsWith('.gamegrid/') || !prep.covers(path, row.class)) continue
      out.matched++
      if (passes(prep, path.slice(path.lastIndexOf('/') + 1))) {
        out.passed++
        continue
      }
      out.failed++
      if (worst.length < PREVIEW_SAMPLES || row.rel_path < worst[worst.length - 1]) {
        worst.push(row.rel_path)
        worst.sort()
        if (worst.length > PREVIEW_SAMPLES) worst.pop()
      }
    }
    await pause()
  }
  out.samples = worst.map((path) => {
    const r = checkName(prep, path.slice(path.lastIndexOf('/') + 1))
    return { path, problems: r.problems, ...(r.suggestion ? { suggestion: r.suggestion } : {}) }
  })
  return out
}

export function handlePreview(payload: Payload, req: Request): Promise<Response> {
  return queryError('naming', async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const body = (await readBody(req)) as { project?: unknown; rule?: unknown } | null
    const result = await previewRule(payload, String(body?.project ?? ''), body?.rule)
    return 'issues' in result ? json({ error: 'the rule is not valid', issues: result.issues }, 400) : json(result)
  })
}

export function handlePropose(payload: Payload, req: Request): Promise<Response> {
  return queryError('naming', async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    const body = (await readBody(req)) as { sourceId?: unknown; folder?: unknown } | null
    const sourceId = String(body?.sourceId ?? '')
    const folder = typeof body?.folder === 'string' ? body.folder.replace(/^\/+|\/+$/g, '') : ''
    if (!/^\d{1,15}$/.test(sourceId) || folder.length > 1024) return json({ error: 'a folder source id and a folder are required' }, 400)
    // The folder is only compared with indexed paths; nothing on disk is opened.
    const prefix = folder ? `${folder}/` : ''
    const rows = await db(payload).all<{ name: string }>(
      sql`SELECT name FROM files WHERE source_id = ${sourceId} AND status != 'missing' AND class != 'code' AND substr(rel_path, 1, length(${prefix})) = ${prefix} ORDER BY rel_path LIMIT ${MAX_PROPOSE_NAMES}`,
    )
    return json({ proposal: proposeRule(rows.map((r) => r.name), folder) })
  })
}
