/**
 * The check electron/main.ts uses before it lets a page stay in a GameGrid window or call the privileged
 * window.gamegrid actions. A string prefix is not enough: in `http://127.0.0.1:PORT@evil.host/` the host is evil.host.
 */
import { describe, expect, it } from 'vitest'

import { isAppOrigin, mayArmSend } from '../../electron/origin'

const BASE = 'http://127.0.0.1:5123'

describe('isAppOrigin', () => {
  it.each([
    BASE,
    `${BASE}/`,
    `${BASE}/files/12?tab=info#top`,
    `${BASE}/a@b/c?next=http://evil.host/`,
    'HTTP://127.0.0.1:5123/files', // the same origin: the scheme is not case sensitive
  ])('accepts the app server: %s', (url) => {
    expect(isAppOrigin(url, BASE)).toBe(true)
  })

  it.each([
    // userinfo: the real host is after the "@"
    'http://127.0.0.1:5123@evil.host/',
    'HTTP://127.0.0.1:5123@EVIL.HOST/',
    'http://127.0.0.1:5123@127.0.0.1:6000/',
    'http://user@127.0.0.1:5123/',
    'http://:secret@127.0.0.1:5123/',
    'http://user:secret@127.0.0.1:5123/',
    // look-alike hosts
    'http://127.0.0.1.evil.host:5123/',
    'http://127.0.0.1.evil.host/',
    'http://evil.host/http://127.0.0.1:5123/',
    'http://evil.host/?u=http://127.0.0.1:5123',
    // the port
    'http://127.0.0.1:51234/',
    'http://127.0.0.1:6000/',
    'http://127.0.0.1/',
    // other names for loopback are other origins
    'http://localhost:5123/',
    'HTTP://LOCALHOST:5123/',
    'http://[::1]:5123/',
    'http://[::ffff:127.0.0.1]:5123/',
    'http://0.0.0.0:5123/',
    // other schemes
    'https://127.0.0.1:5123/',
    'ws://127.0.0.1:5123/',
    'blob:http://127.0.0.1:5123/0b6f3c1e-0000-4000-8000-000000000000',
    'javascript:alert(1)',
    'javascript://127.0.0.1:5123/%0Aalert(1)',
    'file:///C:/Windows/win.ini',
    'file://127.0.0.1:5123/etc/passwd',
    'data:text/html,hi',
    'about:blank',
    // not URLs
    '',
    '/files',
    '//127.0.0.1:5123/',
    'http://',
    'not a url',
  ])('refuses %s', (url) => {
    expect(isAppOrigin(url, BASE)).toBe(false)
  })

  it('refuses everything while there is no server base', () => {
    expect(isAppOrigin(`${BASE}/`, '')).toBe(false)
    expect(isAppOrigin('', '')).toBe(false)
  })
})

describe('mayArmSend', () => {
  const page = { isAppWindow: true, isMainFrame: true, url: `${BASE}/tasks/3` }

  it('lets the GameGrid window’s own main frame arm', () => {
    expect(mayArmSend(page, BASE)).toBe(true)
  })

  it.each([
    ['another window', { ...page, isAppWindow: false }],
    ['an iframe in the page', { ...page, isMainFrame: false }],
    ['a page of another origin', { ...page, url: 'http://127.0.0.1:9999/tasks/3' }],
    ['a page of another host', { ...page, url: 'https://example.test/' }],
    ['a URL that only starts like ours', { ...page, url: `${BASE}@evil.host/` }],
    ['no page at all', { ...page, url: '' }],
  ])('refuses %s', (_name, sender) => {
    expect(mayArmSend(sender, BASE)).toBe(false)
  })

  it('refuses while there is no server base', () => {
    expect(mayArmSend(page, '')).toBe(false)
  })
})
