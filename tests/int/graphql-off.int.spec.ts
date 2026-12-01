/**
 * GraphQL is off: nothing in the app uses it, and it was a second way to read and write every
 * collection. `/api/graphql` is just an unknown path to the REST routes now.
 */
import fs from 'node:fs'
import path from 'node:path'

import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-graphql-off-')
let payload: Payload
beforeAll(async () => {
  payload = await boot()
}, 120_000)
afterAll(async () => {
  await payload?.destroy?.()
})

const ORIGIN = 'http://127.0.0.1:3000'

describe('GraphQL', () => {
  it('is switched off in the config', () => {
    expect(payload.config.graphQL.disable).toBe(true)
  })

  it('has no route files of its own', () => {
    const api = path.resolve('src', 'app', '(payload)', 'api')
    const routes = (fs.readdirSync(api, { recursive: true }) as string[]).filter((f) => f.endsWith('route.ts')).map((f) => f.split(path.sep).join('/'))
    expect(routes).toEqual(['[...slug]/route.ts'])
  })

  it.each([
    ['GET', 'graphql'],
    ['POST', 'graphql'],
    ['GET', 'graphql-playground'],
  ] as const)('%s /api/%s is not found', async (method, name) => {
    const rest = await import('@/app/(payload)/api/[...slug]/route')
    const response = await rest[method](
      new Request(`${ORIGIN}/api/${name}`, {
        method,
        headers: { 'content-type': 'application/json', origin: ORIGIN, host: '127.0.0.1:3000' },
        ...(method === 'POST' ? { body: JSON.stringify({ query: '{ Projects { totalDocs } }' }) } : {}),
      }),
      { params: Promise.resolve({ slug: [name] }) },
    )
    expect([404, 405]).toContain(response.status)
    expect(await response.text()).not.toMatch(/totalDocs|<html/i)
  })
})
