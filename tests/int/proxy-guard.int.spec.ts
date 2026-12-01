import { NextRequest } from 'next/server'
import { describe, expect, it } from 'vitest'

import { proxy } from '../../src/proxy'

// Payload's /api REST (and GraphQL, since switched off) had no origin check; src/proxy.ts adds one, plus a loopback-only
// Host check against DNS rebinding.
const BASE = 'http://127.0.0.1:41234'
const req = (path: string, init: { method?: string; host?: string; origin?: string } = {}) => {
  const headers = new Headers({ host: init.host ?? '127.0.0.1:41234' })
  if (init.origin) headers.set('origin', init.origin)
  return new NextRequest(`${BASE}${path}`, { method: init.method ?? 'GET', headers })
}
const status = (r: Response) => (r.headers.get('x-middleware-next') === '1' ? 'next' : r.status)

describe('request guard (src/proxy.ts)', () => {
  it('lets same-origin reads and writes through', () => {
    expect(status(proxy(req('/api/projects')))).toBe('next')
    expect(status(proxy(req('/api/projects', { method: 'POST', origin: BASE })))).toBe('next')
    expect(status(proxy(req('/api/tags/1', { method: 'DELETE', origin: BASE })))).toBe('next')
    expect(status(proxy(req('/files', { host: 'localhost:41234' })))).toBe('next')
    expect(status(proxy(req('/', { host: '[::1]:41234' })))).toBe('next')
  })

  it.each(['POST', 'PATCH', 'PUT', 'DELETE'])('refuses %s to /api without a matching Origin', (method) => {
    expect(status(proxy(req('/api/projects', { method })))).toBe(403)
    expect(status(proxy(req('/api/projects', { method, origin: 'http://evil.example' })))).toBe(403)
    expect(status(proxy(req('/api/projects', { method, origin: 'http://127.0.0.1:9999' })))).toBe(403)
    expect(status(proxy(req('/api/projects', { method, origin: 'null' })))).toBe(403)
  })

  it('refuses posts to any other /api path from another origin', () => {
    expect(status(proxy(req('/api/tasks/1', { method: 'POST', origin: 'http://evil.example' })))).toBe(403)
  })

  it('refuses any request whose Host is not a loopback name (DNS rebinding)', () => {
    expect(status(proxy(req('/api/projects', { host: 'rebind.evil.example:41234' })))).toBe(403)
    expect(status(proxy(req('/', { host: '127.0.0.1.evil.example' })))).toBe(403)
    expect(status(proxy(req('/api/projects', { method: 'POST', host: 'evil.example', origin: 'http://evil.example' })))).toBe(403)
  })
})
