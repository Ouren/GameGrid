'use server'

/**
 * Thin `'use server'` adapter exposing only the 3 UI-callable file-browser actions.
 * The cached file-browser index and synchronous filter live in `@/model/fileBrowser`.
 */
import { getAppPayload } from '@/lib/getAppPayload'
import {
  buildBrowserTree,
  invalidateBrowserCache,
  queryBrowserFiles,
  type BrowserGroup,
  type BrowserPage,
  type BrowserQuery,
  type BrowserRow,
  type BrowserTag,
  type TreeDir,
} from '@/model/fileBrowser'

export type { BrowserGroup, BrowserPage, BrowserQuery, BrowserRow, BrowserTag, TreeDir }

export async function browserQuery(query: BrowserQuery = {}): Promise<BrowserPage> {
  return queryBrowserFiles(await getAppPayload(), query)
}

export async function browserTree(opts: { showEngine?: boolean; gmIde?: boolean } = {}) {
  return buildBrowserTree(await getAppPayload(), opts)
}

export async function browserInvalidate(): Promise<void> {
  invalidateBrowserCache()
}
