import { describe, expect, it } from 'vitest'

import { checkRequestGuard, extractHostname } from '@/lib/requestGuard'

describe('requestGuard', () => {
  it('extracts hostnames for IPv4, names, and IPv6 brackets', () => {
    expect(extractHostname('127.0.0.1:3000')).toBe('127.0.0.1')
    expect(extractHostname('LOCALHOST:49123')).toBe('localhost')
    expect(extractHostname('[::1]:3000')).toBe('[::1]')
  })

  it('allows loopback hosts and rejects non-loopback hosts', () => {
    expect(checkRequestGuard('GET', '/', '127.0.0.1:3000', null)).toBeNull()
    expect(checkRequestGuard('GET', '/', 'localhost:3000', null)).toBeNull()
    expect(checkRequestGuard('GET', '/', '[::1]:3000', null)).toBeNull()
    expect(checkRequestGuard('GET', '/', 'evil.example:3000', null)).toEqual({ status: 403, error: 'host not allowed' })
    expect(checkRequestGuard('GET', '/', '', null)).toEqual({ status: 403, error: 'host not allowed' })
  })

  it('enforces same-origin on unsafe /api requests while allowing safe /api GET and non-/api routes', () => {
    expect(checkRequestGuard('GET', '/api/projects', '127.0.0.1:3000', null)).toBeNull()
    expect(checkRequestGuard('POST', '/api/projects', '127.0.0.1:3000', null)).toEqual({
      status: 403,
      error: 'cross-origin request refused',
    })
    expect(checkRequestGuard('POST', '/api/projects', '127.0.0.1:3000', 'https://evil.example')).toEqual({
      status: 403,
      error: 'cross-origin request refused',
    })
    expect(checkRequestGuard('POST', '/api/projects', '127.0.0.1:3000', 'http://127.0.0.1:3000')).toBeNull()
    expect(checkRequestGuard('POST', '/runtime/sources/1/rescan', '127.0.0.1:3000', null)).toBeNull()
  })
})
