/**
 * GET /runtime/third-party-notices: the license notices the build wrote (scripts/third-party-notices.mjs),
 * as plain text. One fixed file next to the packaged server, no parameters. Not generated (a dev server):
 * 404. No response ever names a path.
 */
import fs from 'node:fs/promises'
import path from 'node:path'

const headers = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }

export async function handleThirdPartyNotices(dir: string): Promise<Response> {
  try {
    const text = await fs.readFile(path.join(/*turbopackIgnore: true*/ dir, 'THIRD_PARTY_NOTICES.txt'), 'utf8')
    return new Response(text, { headers })
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') console.error('[third-party-notices] could not read the file:', code ?? 'unknown') // the code only, never a path
    return new Response('not available', { status: code === 'ENOENT' ? 404 : 500, headers })
  }
}
