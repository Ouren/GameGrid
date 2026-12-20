import { NextResponse } from 'next/server'

import { rememberProject } from '@/components/app/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'
import { loadOrCreateDemoProject } from '@/model/demoProject'
import { assertSameOrigin } from '@/runtime/http'
import { markSetupCompleted } from '@/storage/setupState'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

/**
 * POST /runtime/demo-project { completeSetup?: boolean }
 * Creates/loads the built-in Starforge Arena (Demo) project. When `completeSetup` is true,
 * marks first-run setup complete only *after* demo loading succeeds.
 */
export async function POST(req: Request) {
  const refused = assertSameOrigin(req)
  if (refused) return refused

  let completeSetup = false
  const raw = await req.text().catch(() => '')
  if (raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as { completeSetup?: unknown }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return NextResponse.json({ ok: false, error: 'expected JSON object' }, { status: 400, headers })
      }
      completeSetup = parsed.completeSetup === true
    } catch {
      return NextResponse.json({ ok: false, error: 'expected valid JSON' }, { status: 400, headers })
    }
  }

  try {
    const payload = await getAppPayload()
    const result = await loadOrCreateDemoProject(payload)
    await rememberProject(payload, result.projectId)
    if (completeSetup) {
      markSetupCompleted({ reason: 'wizard' })
    }
    return NextResponse.json(result, { headers })
  } catch (err) {
    console.error('[demo-project] failed:', err instanceof Error ? err.name : 'unknown error')
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Could not load the demo project.' },
      { status: 500, headers },
    )
  }
}
