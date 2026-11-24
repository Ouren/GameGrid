import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { boot, mkAsset, mkFile, mkFiles, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-reviewroutes-')
let payload: Payload
type Handler = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>
let review: Handler
let publish: Handler

const call = (h: Handler, id: string | number, body: unknown, headers: Record<string, string> = {}) =>
  h(
    new Request(`http://localhost:3000/versions/${id}/x`, {
      method: 'POST',
      headers: { host: 'localhost:3000', origin: 'http://localhost:3000', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: String(id) }) },
  )

beforeAll(async () => {
  payload = await boot()
  review = (await import('@/app/(frontend)/versions/[id]/review/route')).POST as Handler
  publish = (await import('@/app/(frontend)/versions/[id]/publish/route')).POST as Handler
})
afterAll(async () => {
  await payload?.destroy?.()
})

async function setup() {
  const asset = await mkAsset(payload)
  const [a, b] = await mkFiles(payload, 2)
  const stranger = await mkFile(payload)
  const version = await mkVersion(payload, asset.id, [a.id, b.id])
  return { a, b, stranger, version }
}

describe('POST /versions/:id/review', () => {
  it('sets the status, records the current profile, and reports no-ops', async () => {
    const { version } = await setup()
    const r = await call(review, version.id, { status: 'needs-changes', note: 'Too many polys' })
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ changed: true, status: 'needs-changes' })
    expect((await payload.findByID({ collection: 'versions', id: version.id, depth: 0 })).reviewStatus).toBe('needs-changes')
    const [row] = (await payload.find({ collection: 'version-reviews', where: { version: { equals: version.id } }, depth: 0 })).docs
    expect(row.note).toBe('Too many polys')
    expect(row.profile).toBeTruthy() // the current profile (the first one is created on demand)
    const again = await call(review, version.id, { status: 'needs-changes' })
    expect(await again.json()).toMatchObject({ changed: false })
    expect((await payload.count({ collection: 'version-reviews', where: { version: { equals: version.id } } })).totalDocs).toBe(1)
  })

  it('400 for bad bodies, 404 for an unknown or malformed version', async () => {
    const { version } = await setup()
    for (const body of ['nope', '[]', {}, { status: 'rejected' }, { status: 5 }, { status: 'approved', note: 5 }, { status: 'approved', note: 'x'.repeat(4001) }]) {
      expect((await call(review, version.id, body)).status, JSON.stringify(body).slice(0, 40)).toBe(400)
    }
    expect((await call(review, 999999, { status: 'approved' })).status).toBe(404)
    for (const id of ['abc', '-1', '1e3', '']) expect((await call(review, id, { status: 'approved' })).status, id).toBe(404)
    expect((await payload.findByID({ collection: 'versions', id: version.id, depth: 0 })).reviewStatus).toBe('pending')
  })

  it('refuses another origin and a missing Origin, and changes nothing', async () => {
    const { version } = await setup()
    expect((await call(review, version.id, { status: 'approved' }, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await call(review, version.id, { status: 'approved' }, { origin: '' })).status).toBe(403)
    expect((await payload.findByID({ collection: 'versions', id: version.id, depth: 0 })).reviewStatus).toBe('pending')
    expect((await payload.count({ collection: 'version-reviews', where: { version: { equals: version.id } } })).totalDocs).toBe(0)
  })

  it('reveals nothing but its own message on an error', async () => {
    const r = await call(review, 999999, { status: 'approved' })
    const text = JSON.stringify(await r.json())
    expect(text).toBe('{"error":"no such version"}')
  })
})

describe('POST /versions/:id/publish', () => {
  it('publishes a file of the version (201) and supersedes on a second publish', async () => {
    const { a, version } = await setup()
    const r1 = await call(publish, version.id, { fileId: a.id, note: 'first' })
    expect(r1.status).toBe(201)
    const j1 = (await r1.json()) as { id: number; supersedes?: number }
    expect(j1.supersedes).toBeUndefined()
    const r2 = await call(publish, version.id, { fileId: String(a.id), note: 'second' })
    expect(r2.status).toBe(201)
    expect(((await r2.json()) as { supersedes?: number }).supersedes).toBe(j1.id)
    const rows = (await payload.find({ collection: 'publishes', where: { version: { equals: version.id } }, sort: '-id', depth: 0 })).docs
    expect(rows.map((x) => x.status)).toEqual(['current', 'superseded'])
    expect(rows[0].profile).toBeTruthy()
  })

  it('400 when the file is not in the version or the body is bad, 404 for unknown ids', async () => {
    const { stranger, version } = await setup()
    expect((await call(publish, version.id, { fileId: stranger.id })).status).toBe(400)
    for (const body of ['nope', '[]', {}, { fileId: 'abc' }, { fileId: -1 }, { fileId: 1.5 }, { fileId: 1, note: 7 }]) {
      expect((await call(publish, version.id, body)).status, JSON.stringify(body)).toBe(400)
    }
    expect((await call(publish, version.id, { fileId: 999999 })).status).toBe(404)
    expect((await call(publish, 999999, { fileId: 1 })).status).toBe(404)
    expect((await payload.count({ collection: 'publishes', where: { version: { equals: version.id } } })).totalDocs).toBe(0)
  })

  it('refuses another origin and a missing Origin, and publishes nothing', async () => {
    const { a, version } = await setup()
    expect((await call(publish, version.id, { fileId: a.id }, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await call(publish, version.id, { fileId: a.id }, { origin: '' })).status).toBe(403)
    expect((await payload.count({ collection: 'publishes', where: { version: { equals: version.id } } })).totalDocs).toBe(0)
  })
})
