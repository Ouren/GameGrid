/** A stand-in for `/files/:id/raw` that answers through the app's real `serveFileDoc`. */
import { serveFileDoc } from '@/runtime/fileResponse'
import type { FileAccess, FileDoc } from '@/storage/fileAccess'

export interface ServedFile {
  bytes: Uint8Array
  /** Null: the record has no checksum, so no ETag is sent. */
  checksum?: string | null
}

export interface Asked {
  url: string
  range: string | null
  cache: RequestCache | undefined
}

/**
 * `fetch` over a set of files, answering as `/files/:id/raw` does (the app's own serveFileDoc).
 * `tamper` may replace any answer.
 */
export function rawRoute(files: Record<string, ServedFile>, tamper?: (response: Response, url: string, nth: number) => Response | Promise<Response>) {
  const asked: Asked[] = []
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    init?.signal?.throwIfAborted()
    const headers = new Headers(init?.headers)
    asked.push({ url, range: headers.get('range'), cache: init?.cache })
    const file = files[url]
    if (!file) return new Response('{"error":"not found"}', { status: 404 })
    const doc = { id: 1, class: 'asset', ext: 'wad', size: file.bytes.length, checksum: file.checksum === undefined ? 'sha256:aa' : file.checksum } as unknown as FileDoc
    const access = {
      openRead: async (_id: unknown, range?: { start: number; end: number }) =>
        new Blob([file.bytes.slice(range?.start ?? 0, range ? range.end + 1 : undefined) as Uint8Array<ArrayBuffer>]).stream(),
    } as unknown as FileAccess
    const response = await serveFileDoc(access, doc, new Request(new URL(url, 'http://127.0.0.1'), { headers }))
    return tamper ? tamper(response, url, asked.length) : response
  }) as typeof fetch
  return { fetchImpl, asked }
}

/** The same answer with other headers or another status. */
export function reanswer(response: Response, change: { status?: number; headers?: Record<string, string | null>; body?: BodyInit }): Response {
  const headers = new Headers(response.headers)
  for (const [key, value] of Object.entries(change.headers ?? {})) {
    if (value === null) headers.delete(key)
    else headers.set(key, value)
  }
  return new Response(change.body ?? response.body, { status: change.status ?? response.status, headers })
}
