import { handleThirdPartyNotices } from '@/runtime/notices'

export const dynamic = 'force-dynamic'

/** GET /runtime/third-party-notices: the packaged server runs in the folder that holds the file. */
export async function GET() {
  return handleThirdPartyNotices(/*turbopackIgnore: true*/ process.cwd())
}
