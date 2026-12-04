/**
 * What the person is told when something stops a write before it is sent (src/desktop/githubWrites.ts):
 * "offline" only when GitHub could not be reached. A reply main can't use, or any other unexpected
 * error, says so (`invalid`) and is logged once, with a fixed cause only. Mock GitHub; nothing real.
 */
import { afterEach, describe, expect, it } from 'vitest'

import { writerPortOf } from '@/desktop/githubBroker'

import { createWriteGithub, createWriteHarness, type HarnessOptions, type WriteHarness } from '../helpers/githubWriteMock'
import { json } from '../helpers/fixturesGit'

const made: { cleanup(): void }[] = []
afterEach(() => made.splice(0).forEach((m) => m.cleanup()))

async function ready(opts: HarnessOptions = {}): Promise<{ h: WriteHarness; logged: string[] }> {
  const logged: string[] = []
  const h = createWriteHarness(createWriteGithub(), { ...opts, writer: { sleep: async () => undefined, log: (line: string) => void logged.push(line), ...opts.writer } })
  made.push(h)
  await h.setup()
  return { h, logged }
}
const no = (reason: string) => ({ kind: 'not_sent', reason })

describe('a reply main cannot use is not "offline"', () => {
  it('a milestone list without numbers: invalid, logged once, nothing sent', async () => {
    const { h, logged } = await ready()
    h.gh.intercepts.push((r) => (r.path.endsWith('/milestones') ? json([{ title: 'Alpha' }]) : undefined))
    expect(await h.writer.write(h.update(1, { milestone: 3 }))).toEqual(no('invalid'))
    expect(logged).toEqual(['github write not sent: a 200 reply main could not use'])
    expect(h.ui.writes).toHaveLength(0)
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('an unreadable repository reply: invalid', async () => {
    const { h, logged } = await ready()
    h.gh.intercepts.push((r) => (r.path === `/repositories/77` ? json({ unexpected: true }) : undefined))
    expect(await h.writer.write(h.update(1, { title: 'x' }))).toEqual(no('invalid'))
    expect(logged).toHaveLength(1)
  })

  it('a refusal GitHub gives to the write itself: invalid, logged with its status only', async () => {
    const { h, logged } = await ready()
    h.gh.intercepts.push((r) => (r.method === 'PATCH' ? json({ message: 'Validation Failed: Secret detail' }, { status: 422 }) : undefined))
    expect(await h.writer.write(h.update(1, { title: 'x' }))).toEqual(no('invalid'))
    expect(logged).toEqual(['github write not sent: a 422 refusal'])
  })

  it('a log line holds no token, name or GitHub text', async () => {
    const { h, logged } = await ready()
    h.gh.intercepts.push((r) => (r.path.endsWith('/milestones') ? json([{ title: 'Secret milestone title' }]) : undefined))
    await h.writer.write(h.update(1, { milestone: 3 }))
    expect(logged.join('\n')).not.toMatch(/Secret|test-token|test-user|Bearer/)
  })
})

describe('a failure to reach GitHub stays offline', () => {
  it('a refused connection on a read before the write', async () => {
    const { h, logged } = await ready()
    h.gh.intercepts.push((r) => {
      if (r.path === `/repositories/77`) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
      return undefined
    })
    expect(await h.writer.write(h.update(1, { title: 'x' }))).toEqual(no('offline'))
    expect(logged).toEqual([])
  })

  it('a 502 from GitHub on a read is still offline', async () => {
    const { h } = await ready()
    h.gh.intercepts.push((r) => (r.path === `/repositories/77` ? json({}, { status: 502 }) : undefined))
    expect(await h.writer.write(h.update(1, { title: 'x' }))).toEqual(no('offline'))
  })
})

describe('any other unexpected error', () => {
  it('is invalid, logged once by its class only', async () => {
    const { h, logged } = await ready()
    // The sign-in lookup fails in a way nothing expects.
    const port = {
      ...writerPortOf(h.broker),
      session: async () => {
        throw new RangeError('private detail')
      },
    }
    expect(await h.makeWriter({ port }).write(h.update(1, { title: 'x' }))).toEqual(no('invalid'))
    expect(logged).toEqual(['github write not sent: unexpected RangeError'])
    expect(h.gh.writes()).toHaveLength(0)
  })
})
