import { NextResponse } from 'next/server'

import { assertSameOrigin } from '@/runtime/http'
import { markSetupCompleted, readSetupState } from '@/storage/setupState'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

/** GET /runtime/setup -> current first-run setup state and host platform. */
export async function GET() {
  const state = readSetupState()
  return NextResponse.json(
    {
      completed: Boolean(state?.completed),
      state,
      os: process.platform,
    },
    { headers },
  )
}

/** POST /runtime/setup { skipped?: boolean } -> marks the first-run setup wizard complete. */
export async function POST(req: Request) {
  const refused = assertSameOrigin(req)
  if (refused) return refused

  let skipped = false
  const raw = await req.text().catch(() => '')
  if (raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as { skipped?: unknown }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return NextResponse.json({ error: 'expected JSON object' }, { status: 400, headers })
      }
      skipped = Boolean(parsed.skipped)
    } catch {
      return NextResponse.json({ error: 'expected valid JSON' }, { status: 400, headers })
    }
  }

  const { state } = markSetupCompleted({ skipped })
  return NextResponse.json({ ok: true, state }, { headers })
}
