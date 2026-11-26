// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { loadNotices, NOTICES_URL } from '@/components/app/loadNotices'

const answering = (status: number, body: string) => (async () => new Response(body, { status })) as unknown as typeof fetch

describe('loadNotices', () => {
  it('asks the one fixed route and returns its text', async () => {
    const asked: string[] = []
    const get = (async (url: string) => {
      asked.push(url)
      return new Response('=== zod@1 MIT')
    }) as unknown as typeof fetch
    expect(await loadNotices(get)).toEqual({ kind: 'ok', text: '=== zod@1 MIT' })
    expect(asked).toEqual([NOTICES_URL])
    expect(NOTICES_URL).toBe('/runtime/third-party-notices')
  })

  it.each([
    [404, 'not available', 'missing'],
    [500, 'not available', 'failed'],
    [203, 'something else', 'failed'],
    [200, '   ', 'failed'],
  ])('reads %i %j as %s, never keeping the body', async (status, body, kind) => {
    expect(await loadNotices(answering(status, body))).toEqual({ kind })
  })

  it('reads a failed request as failed', async () => {
    const get = (async () => {
      throw new TypeError('network')
    }) as unknown as typeof fetch
    expect(await loadNotices(get)).toEqual({ kind: 'failed' })
  })
})
