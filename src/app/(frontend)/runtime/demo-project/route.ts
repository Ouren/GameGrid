import { NextResponse } from 'next/server'

import { rememberProject } from '@/components/app/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'
import { loadOrCreateDemoProject } from '@/model/demoProject'
import { assertSameOrigin } from '@/runtime/http'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

/** POST /runtime/demo-project -> creates/loads the built-in Starforge Arena (Demo) project. */
export async function POST(req: Request) {
  const refused = assertSameOrigin(req)
  if (refused) return refused

  try {
    const payload = await getAppPayload()
    const result = await loadOrCreateDemoProject(payload)
    await rememberProject(payload, result.projectId)
    return NextResponse.json(result, { headers })
  } catch (err) {
    console.error('[demo-project] failed:', err instanceof Error ? err.name : 'unknown error')
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Could not load the demo project.' },
      { status: 500, headers },
    )
  }
}
