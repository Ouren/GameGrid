/**
 * Catch-all HTTP adapter for the opt-in Local Publish Vault (`src/model/publishVault.ts`).
 * - GET  /runtime/publish-vault                -> { config, stats, entries }
 * - GET  /runtime/publish-vault/:publishId/raw -> attachment download (refuses code files)
 * - POST /runtime/publish-vault                -> config update, prune, or safe copy-restore
 */
import { z } from 'zod'

import { isCodeFile } from '@/lib/codeFiles'
import { getAppPayload } from '@/lib/getAppPayload'
import {
  getPublishVaultStats,
  listPublishVaultEntries,
  prunePublishVault,
  readPublishVaultConfig,
  restorePublishToCopy,
  writePublishVaultConfig,
} from '@/model/publishVault'
import { assertSameOrigin } from '@/runtime/http'
import { readVaultBlob } from '@/storage/publishVault'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } as const

export async function GET(_req: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  const { path = [] } = await ctx.params
  if (path.length === 0) {
    return Response.json(
      {
        config: readPublishVaultConfig(),
        stats: getPublishVaultStats(),
        entries: listPublishVaultEntries(),
      },
      { status: 200, headers: NO_STORE },
    )
  }

  if (path.length === 2 && path[1] === 'raw') {
    const publishId = path[0] ?? ''
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(publishId)) {
      return Response.json({ error: 'Invalid publishId.' }, { status: 400, headers: NO_STORE })
    }
    const found = readVaultBlob(publishId)
    if (!found) {
      return Response.json({ error: 'Snapshot not found.' }, { status: 404, headers: NO_STORE })
    }
    if (isCodeFile(found.entry.fileName)) {
      return Response.json({ error: 'Code files are never served.' }, { status: 403, headers: NO_STORE })
    }
    const safeName = found.entry.fileName.replace(/["\\\r\n]/g, '_')
    return new Response(new Uint8Array(found.bytes), {
      status: 200,
      headers: {
        ...NO_STORE,
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${safeName}"`,
      },
    })
  }

  return Response.json({ error: 'Not found.' }, { status: 404, headers: NO_STORE })
}

const postSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('config'),
    enabled: z.boolean().optional(),
    maxBytes: z.number().int().positive().optional(),
  }),
  z.object({
    action: z.literal('prune'),
    clearAll: z.boolean().optional(),
  }),
  z.object({
    action: z.literal('restore'),
    publishId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  }),
])

export async function POST(req: Request) {
  const denied = assertSameOrigin(req)
  if (denied) return denied

  let body: z.infer<typeof postSchema>
  try {
    const parsed = postSchema.safeParse((await req.json()) as unknown)
    if (!parsed.success) {
      return Response.json({ error: 'Invalid publish vault request.' }, { status: 400, headers: NO_STORE })
    }
    body = parsed.data
  } catch {
    return Response.json({ error: 'Invalid JSON request body.' }, { status: 400, headers: NO_STORE })
  }

  if (body.action === 'config') {
    const config = writePublishVaultConfig({ enabled: body.enabled, maxBytes: body.maxBytes })
    return Response.json({ config, stats: getPublishVaultStats() }, { status: 200, headers: NO_STORE })
  }

  if (body.action === 'prune') {
    const result = prunePublishVault({ clearAll: body.clearAll })
    return Response.json(result, { status: 200, headers: NO_STORE })
  }

  const payload = await getAppPayload()
  const restored = await restorePublishToCopy(payload, body.publishId)
  if (!restored.ok) {
    return Response.json({ error: restored.error ?? 'Could not restore snapshot.' }, { status: 400, headers: NO_STORE })
  }
  return Response.json(restored, { status: 200, headers: NO_STORE })
}
