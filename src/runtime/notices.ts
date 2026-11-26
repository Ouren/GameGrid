/**
 * GET /runtime/third-party-notices: the license notices the build wrote (scripts/third-party-notices.mjs),
 * as plain text. One fixed file next to the packaged server, no parameters. Not generated (a dev server):
 * 404. No response ever names a path.
 */
import { readAppNotices } from '@/storage/appNotices'

const headers = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }

export async function handleThirdPartyNotices(dir: string): Promise<Response> {
  try {
    return new Response(await readAppNotices(dir), { headers })
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') console.error('[third-party-notices] could not read the file:', code ?? 'unknown') // the code only, never a path
    return new Response('not available', { status: code === 'ENOENT' ? 404 : 500, headers })
  }
}
