/**
 * The permissions GitHub says an endpoint needs (src/github/broker.ts cleanAcceptedPermissions, and the broker's
 * toResponse in src/desktop/githubBroker.ts). On a 403 from one of the two Issue Field routes the broker passes
 * the x-accepted-github-permissions header as a cleaned, capped string of permission names, so the status
 * can say which permission is missing. Any other route, any other status, and any text that isn't a permission
 * name get nothing. Mock GitHub only: no network, no tokens.
 */
import { afterEach, describe, expect, it } from 'vitest'

import { ACCEPTED_PERMISSIONS_HEADER, cleanAcceptedPermissions } from '@/github/broker'

import { createWriteGithub, createWriteHarness, FULL, ID, type WriteHarness } from '../helpers/githubWriteMock'
import { json } from '../helpers/fixturesGit'

const made: { cleanup(): void }[] = []
afterEach(() => made.splice(0).forEach((m) => m.cleanup()))

describe('cleanAcceptedPermissions', () => {
  it.each([
    ['issue_fields=read', 'issue_fields=read'],
    ['issues=write; issue_fields=read', 'issues=write; issue_fields=read'],
    ['Issues=Write, Issue_Fields=Read', 'issues=write; issue_fields=read'],
    ['issue_fields', 'issue_fields'],
    ['issue_fields=read; issue_fields=read', 'issue_fields=read'],
  ])('keeps %j as %j', (given, kept) => {
    expect(cleanAcceptedPermissions(given)).toBe(kept)
  })

  it.each([
    ['text that is not a permission name', 'please sign in at https://example.test/login now', undefined],
    ['a level that does not exist', 'issues=superuser', undefined],
    ['markup', '<script>x</script>', undefined],
    ['an entry with a line break and other text in it', 'issues=read\r\nSet-Cookie: x=1', undefined],
    ['control characters', 'issues=\u0007read', undefined],
    ['an empty string', '', undefined],
    ['nothing', null, undefined],
  ])('drops %s', (_name, given, kept) => {
    expect(cleanAcceptedPermissions(given)).toBe(kept)
  })

  it('keeps at most ten names, and none longer than 64 characters', () => {
    const many = Array.from({ length: 30 }, (_, i) => `perm_${i}=read`).join('; ')
    expect(cleanAcceptedPermissions(many)!.split('; ')).toHaveLength(10)
    expect(cleanAcceptedPermissions(`${'a'.repeat(65)}=read; ok=read`)).toBe('ok=read')
  })

  it('reads only the start of a huge header', () => {
    const huge = `${' '.repeat(3000)}issues=read`
    expect(cleanAcceptedPermissions(huge)).toBeUndefined()
  })
})

describe('the broker passes the header only for a 403 of the two Issue Field routes', () => {
  async function ready(): Promise<WriteHarness> {
    const h = createWriteHarness(createWriteGithub())
    made.push(h)
    return h
  }
  const refuse = (h: WriteHarness, path: RegExp, status = 403, needed = 'issue_fields=read; issues=write') =>
    h.gh.intercepts.push((r) => (path.test(r.path) ? json({ message: 'Resource not accessible by integration' }, { status, headers: { [ACCEPTED_PERMISSIONS_HEADER]: needed } }) : undefined))
  const get = (h: WriteHarness, path: string) => h.broker.request({ accountId: ID, method: 'GET', path })

  it('the definitions route', async () => {
    const h = await ready()
    refuse(h, /^\/user\/issue-fields$/)
    const res = await get(h, '/user/issue-fields')
    expect(res.status).toBe(403)
    expect(res.headers[ACCEPTED_PERMISSIONS_HEADER]).toBe('issue_fields=read; issues=write')
  })

  it('the values route', async () => {
    const h = await ready()
    refuse(h, /issue-field-values$/)
    const res = await get(h, `/repos/${FULL}/issues/1/issue-field-values`)
    expect(res.status).toBe(403)
    expect(res.headers[ACCEPTED_PERMISSIONS_HEADER]).toBe('issue_fields=read; issues=write')
  })

  it('cleans what GitHub sent', async () => {
    const h = await ready()
    refuse(h, /^\/user\/issue-fields$/, 403, 'issue_fields=read, see https://example.test/')
    const res = await get(h, '/user/issue-fields')
    expect(res.headers[ACCEPTED_PERMISSIONS_HEADER]).toBe('issue_fields=read')
  })

  it.each([404, 500, 200])('not on a %i', async (status) => {
    const h = await ready()
    refuse(h, /^\/user\/issue-fields$/, status)
    const res = await get(h, '/user/issue-fields')
    expect(res.status).toBe(status)
    expect(res.headers[ACCEPTED_PERMISSIONS_HEADER]).toBeUndefined()
  })

  it('not on any other route, even on a 403', async () => {
    const h = await ready()
    refuse(h, /^\/user$/)
    const res = await get(h, '/user')
    expect(res.status).toBe(403)
    expect(res.headers[ACCEPTED_PERMISSIONS_HEADER]).toBeUndefined()
  })

  it('nothing when GitHub names no permission', async () => {
    const h = await ready()
    h.gh.intercepts.push((r) => (r.path === '/user/issue-fields' ? json({ message: 'no' }, { status: 403 }) : undefined))
    const res = await get(h, '/user/issue-fields')
    expect(res.status).toBe(403)
    expect(res.headers[ACCEPTED_PERMISSIONS_HEADER]).toBeUndefined()
  })
})
