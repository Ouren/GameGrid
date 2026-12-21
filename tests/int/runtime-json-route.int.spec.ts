import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { DatabaseBusyError } from '@/lib/singleWriter'
import { assertSameOrigin } from '@/runtime/http'
import { HttpError, parseJsonBody, queryError, readTextBody, resolveRuntimeProjectId } from '@/runtime/jsonRoute'

describe('runtime HTTP guard & jsonRoute seam', () => {
  it('normalizes Origin/Host case and default ports and sets nosniff on refusal', () => {
    expect(
      assertSameOrigin(
        new Request('http://localhost/runtime/setup', {
          method: 'POST',
          headers: { origin: 'http://LOCALHOST:80', host: 'localhost' },
        }),
      ),
    ).toBeNull()

    const missingOrigin = assertSameOrigin(new Request('http://127.0.0.1:4321/runtime/setup', { method: 'POST' }))
    expect(missingOrigin?.status).toBe(403)
    expect(missingOrigin?.headers.get('x-content-type-options')).toBe('nosniff')
    expect(missingOrigin?.headers.get('cache-control')).toBe('no-store')

    const cross = assertSameOrigin(
      new Request('http://127.0.0.1:4321/runtime/setup', {
        method: 'POST',
        headers: { origin: 'http://evil.example', host: '127.0.0.1:4321' },
      }),
    )
    expect(cross?.status).toBe(403)
  })

  it('streams body byte cap (413), parses schemas, handles allowEmpty, and maps DatabaseBusyError to 503', async () => {
    const bigReq = new Request('http://localhost/test', { method: 'POST', body: 'x'.repeat(200) })
    await expect(readTextBody(bigReq, 100)).rejects.toMatchObject({ status: 413 })

    const schema = z.object({ ok: z.boolean().optional() })
    const emptyOk = await parseJsonBody(new Request('http://localhost/test', { method: 'POST', body: '' }), schema, {
      allowEmpty: true,
    })
    expect(emptyOk).toEqual({})

    await expect(
      parseJsonBody(new Request('http://localhost/test', { method: 'POST', body: '{bad' }), schema),
    ).rejects.toBeInstanceOf(HttpError)

    const busyRes = await queryError('unit-test', async () => {
      throw new DatabaseBusyError(5000)
    })
    expect(busyRes.status).toBe(503)
    expect(busyRes.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('resolves projectId from explicit ID, query param, or fallback and rejects invalid IDs with 400', async () => {
    const fakePayload = {} as never
    expect(await resolveRuntimeProjectId(new Request('http://localhost/x?projectId=42'), fakePayload)).toBe(42)
    expect(
      await resolveRuntimeProjectId(new Request('http://localhost/x?projectId=9'), fakePayload, { explicitId: 7 }),
    ).toBe(7)
    expect(
      await resolveRuntimeProjectId(new Request('http://localhost/x'), fakePayload, { fallback: async () => 5 }),
    ).toBe(5)
    await expect(resolveRuntimeProjectId(new Request('http://localhost/x?projectId=abc'), fakePayload)).rejects.toMatchObject(
      { status: 400 },
    )
  })
})
