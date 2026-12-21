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
  readVaultBlob,
  restorePublishToCopy,
  writePublishVaultConfig,
} from '@/model/publishVault'
import { assertSameOrigin } from '@/runtime/http'
import { json, NO_STORE_HEADERS, parseJsonBody, queryError } from '@/runtime/jsonRoute'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  return queryError('publish-vault', async () => {
    const { path = [] } = await ctx.params
    if (path.length === 0) {
      return json(
        {
          config: readPublishVaultConfig(),
          stats: getPublishVaultStats(),
          entries: listPublishVaultEntries(),
        },
        200,
      )
    }

    if (path.length === 2 && path[1] === 'raw') {
      const publishId = path[0] ?? ''
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(publishId)) {
        return json({ error: 'Invalid publishId.' }, 400)
      }
      const found = readVaultBlob(publishId)
      if (!found) {
        return json({ error: 'Snapshot not found.' }, 404)
      }
      if (isCodeFile(found.entry.fileName)) {
        return json({ error: 'Code files are never served.' }, 403)
      }
      const safeName = found.entry.fileName.replace(/["\\\r\n]/g, '_')
      return new Response(new Uint8Array(found.bytes), {
        status: 200,
        headers: {
          ...NO_STORE_HEADERS,
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${safeName}"`,
        },
      })
    }

    return json({ error: 'Not found.' }, 404)
  })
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

  return queryError('publish-vault', async () => {
    const body = await parseJsonBody(req, postSchema, {
      errorMessage: 'Invalid publish vault request.',
    })

    if (body.action === 'config') {
      const config = writePublishVaultConfig({ enabled: body.enabled, maxBytes: body.maxBytes })
      return json({ config, stats: getPublishVaultStats() }, 200)
    }

    if (body.action === 'prune') {
      const result = prunePublishVault({ clearAll: body.clearAll })
      return json(result, 200)
    }

    const payload = await getAppPayload()
    const restored = await restorePublishToCopy(payload, body.publishId)
    if (!restored.ok) {
      return json({ error: restored.error ?? 'Could not restore snapshot.' }, 400)
    }
    return json(restored, 200)
  })
}
