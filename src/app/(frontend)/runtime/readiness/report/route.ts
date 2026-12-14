import { type NextRequest } from 'next/server'

import { getRequestProject } from '@/components/app/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'
import { evaluateProjectBuildGate, formatBuildGateMarkdown } from '@/model/buildGate'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const payload = await getAppPayload()
  const rawProject = request.nextUrl.searchParams.get('project')
  const format = request.nextUrl.searchParams.get('format') === 'json' ? 'json' : 'md'
  const download = request.nextUrl.searchParams.get('download') === '1'

  let projectId: number
  let projectName: string

  if (rawProject && /^\d+$/.test(rawProject)) {
    projectId = Number(rawProject)
    const found = await payload.findByID({ collection: 'projects', id: projectId, depth: 0 }).catch(() => null)
    if (!found) return Response.json({ error: 'Project not found' }, { status: 404, headers: { 'cache-control': 'no-store' } })
    projectName = String(found.name)
  } else {
    const active = await getRequestProject(payload)
    projectId = active.id
    projectName = active.name
  }

  const gate = await evaluateProjectBuildGate(payload, projectId)
  if (format === 'json') {
    const headers: Record<string, string> = { 'cache-control': 'no-store' }
    if (download) headers['content-disposition'] = 'attachment; filename="ship-report.json"'
    return Response.json({ project: { id: projectId, name: projectName }, gate }, { headers })
  }

  const md = formatBuildGateMarkdown(gate, projectName)
  const headers: Record<string, string> = {
    'content-type': 'text/markdown; charset=utf-8',
    'cache-control': 'no-store',
  }
  if (download) headers['content-disposition'] = 'attachment; filename="ship-report.md"'
  return new Response(md, { status: 200, headers })
}
