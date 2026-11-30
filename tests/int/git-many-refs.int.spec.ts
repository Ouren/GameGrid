/**
 * A hostile or just very busy repo (1.0 security review): 20k branches and tags in packed-refs,
 * all on one chain of commits. Refs are read once and capped, all branch tips share one walk, and a
 * git job that runs out of time keeps what it read and is not retried until the refs change.
 */
import fs from 'fs'
import git from 'isomorphic-git'
import os from 'os'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { detectRepos, MAX_REFS, readRefs, readRepo, syncSource } from '@/git'
import type { GitFsHandle } from '@/git'

import { bootPayload } from '../helpers/indexMatchesDisk'

const CHAIN = 2000
const EACH = 10_000
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-manyrefs-'))
const gitdir = path.join(dir, '.git')
const chain: string[] = []
const person = (n: number) => ({ name: 'Test Author', email: 'author@example.invalid', timestamp: 1_700_000_000 + n, timezoneOffset: 0 })
const pad = (i: number) => String(i).padStart(5, '0')

const commitOn = async (parent: string[], tree: string, n: number) =>
  git.writeCommit({ fs, dir, commit: { tree, parent, author: person(n), committer: person(n), message: `c${n}\n` } })

/** Counts reads of packed-refs and of loose objects through whatever the scan is given. */
function counted() {
  const reads = { packed: 0, objects: 0 }
  const promises = new Proxy(fs.promises, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown
      if (typeof value !== 'function') return value
      if (key !== 'readFile') return value.bind(target)
      return (file: string, ...rest: unknown[]) => {
        const p = String(file).replace(/\\/g, '/')
        if (p.endsWith('/packed-refs')) reads.packed++
        if (/\/objects\/[0-9a-f]{2}\//.test(p)) reads.objects++
        return (value as (...a: unknown[]) => unknown).call(target, file, ...rest)
      }
    },
  })
  return { reads, handle: { fs: { promises }, dir } as GitFsHandle }
}

beforeAll(async () => {
  await git.init({ fs, dir, defaultBranch: 'main' })
  const tree = await git.writeTree({ fs, dir, tree: [] })
  for (let i = 0; i < CHAIN; i++) chain.push(await commitOn(i ? [chain[i - 1]] : [], tree, i))
  const lines = ['# pack-refs with: peeled fully-peeled sorted ']
  for (let i = 0; i < EACH; i++) lines.push(`${chain[i % CHAIN]} refs/heads/b${pad(i)}`)
  lines.push(`${chain[CHAIN - 1]} refs/heads/main`) // sorts after every b…: only kept because HEAD is on it
  for (let i = 0; i < EACH; i++) lines.push(`${chain[i % CHAIN]} refs/tags/t${pad(i)}`)
  fs.writeFileSync(path.join(gitdir, 'packed-refs'), lines.join('\n') + '\n')
}, 180_000)

afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

describe('20k refs on one chain', () => {
  it('reads packed-refs once, keeps the first names plus HEAD, and says there are more', async () => {
    const { reads, handle } = counted()
    const [loc] = await detectRepos(handle)
    const started = Date.now()
    const refs = await readRefs(handle, loc)
    expect(Date.now() - started).toBeLessThan(15_000)
    expect(reads.packed).toBe(1)
    expect(refs.branches).toHaveLength(MAX_REFS)
    expect(refs.tags).toHaveLength(MAX_REFS)
    expect(refs.tooManyRefs).toBe(true)
    expect(refs.branches[0].name).toBe('b00000')
    expect(refs.headOid).toBe(chain[CHAIN - 1])
    expect(refs.branches.some((b) => b.name === 'main')).toBe(true)
  }, 60_000)

  it('walks the shared history once, within a time and memory bound', async () => {
    const { reads, handle } = counted()
    const [loc] = await detectRepos(handle)
    const before = process.memoryUsage().heapUsed
    const started = Date.now()
    const snap = await readRepo(handle, loc)
    expect(Date.now() - started).toBeLessThan(90_000)
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(400 * 1024 * 1024)
    expect(reads.packed).toBe(1)
    expect(snap.commits).toHaveLength(CHAIN)
    expect(new Set(snap.commits.map((c) => c.oid)).size).toBe(CHAIN)
    // About one read per commit; 2000 tips each walking the chain again would be millions.
    expect(reads.objects).toBeLessThan(3 * CHAIN)
    expect(snap).toMatchObject({ truncated: true, timedOut: false })
  }, 120_000)

  it('holds to the commit budget across all branches', async () => {
    const { handle } = counted()
    const [loc] = await detectRepos(handle)
    const snap = await readRepo(handle, loc, { limits: { maxCommitsTotal: 100 } })
    expect(snap.commits).toHaveLength(100)
    expect(snap.commits[0].oid).toBe(chain[CHAIN - 1]) // HEAD's history comes first
  }, 60_000)

  it('notices a change past the cap, and lets a loose ref win over the packed one', async () => {
    const { handle } = counted()
    const [loc] = await detectRepos(handle)
    const first = await readRefs(handle, loc)
    const packed = path.join(gitdir, 'packed-refs')
    const text = fs.readFileSync(packed, 'utf8')
    fs.writeFileSync(packed, text.replace(`${chain[(EACH - 1) % CHAIN]} refs/tags/t${pad(EACH - 1)}`, `${chain[0]} refs/tags/t${pad(EACH - 1)}`))
    expect((await readRefs(handle, loc)).refsHash).not.toBe(first.refsHash)
    fs.writeFileSync(packed, text)
    fs.writeFileSync(path.join(gitdir, 'refs', 'heads', 'b00000'), `${chain[7]}\n`)
    expect((await readRefs(handle, loc)).branches[0]).toEqual({ name: 'b00000', oid: chain[7] })
    fs.rmSync(path.join(gitdir, 'refs', 'heads', 'b00000'))
  }, 60_000)
})

describe('a git job that runs out of time', () => {
  let payload: Payload
  let close: () => Promise<void>
  beforeAll(async () => {
    const booted = await bootPayload()
    payload = booted.payload
    close = booted.close
  }, 60_000)
  afterAll(async () => {
    await close?.()
  })

  it('keeps what it read, says so, and does not retry until the refs change', async () => {
    const { handle } = counted()
    let tick = 0
    const clock = () => ++tick // each check of the deadline costs one unit
    const [r] = await syncSource(payload, handle, '91', { timeoutMs: 60, now: clock })
    expect(r).toMatchObject({ scanned: true, timedOut: true, truncated: true })
    expect(r.newCommits).toBeGreaterThan(0)
    expect(r.newCommits).toBeLessThan(60)
    const row = async () => (await payload.find({ collection: 'git-repos', where: { sourceId: { equals: '91' } } })).docs[0]
    expect(await row()).toMatchObject({ truncated: true })
    expect((await row()).refsHash).toBeTruthy()
    expect((await row()).lastScanAt).toBeTruthy()

    expect((await syncSource(payload, handle, '91', { timeoutMs: 60, now: clock }))[0]).toMatchObject({ scanned: false, newCommits: 0 })

    fs.writeFileSync(path.join(gitdir, 'refs', 'heads', 'b00001'), `${chain[9]}\n`) // the refs move
    const [again] = await syncSource(payload, handle, '91', { timeoutMs: 200, now: clock })
    expect(again.scanned).toBe(true)
    expect(again.newCommits).toBeGreaterThan(0) // it carries on past what the first job stored
  }, 120_000)
})

describe('a hostile or odd repo (review follow-ups)', () => {
  const odd = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-oddrepo-'))
  afterAll(() => fs.rmSync(odd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const write = (rel: string, text: string) => fs.writeFileSync(path.join(odd, '.git', rel), text)

  it('copes with a repeated parent, skips an oversized commit, survives a nonsense date, follows a symbolic ref', async () => {
    await git.init({ fs, dir: odd, defaultBranch: 'main' })
    const tree = await git.writeTree({ fs, dir: odd, tree: [] })
    const make = (parent: string[], message: string, timestamp: number) =>
      git.writeCommit({ fs, dir: odd, commit: { tree, parent, message, author: { ...person(0), timestamp }, committer: person(0) } })
    const root = await make([], 'root', 1_700_000_000)
    const huge = await make([root], 'x'.repeat(100_000), 1_700_000_001)
    const tip = await make(Array<string>(500).fill(root), 'tip', 99_999_999_999_999)
    write('refs/heads/main', tip + '\n')
    write('refs/heads/alias', 'ref: refs/heads/main\n')
    write('refs/heads/big', huge + '\n')
    const handle: GitFsHandle = { fs, dir: odd }
    const [loc] = await detectRepos(handle)
    const refs = await readRefs(handle, loc)
    expect(refs.branches.find((b) => b.name === 'alias')?.oid).toBe(tip)
    const snap = await readRepo(handle, loc)
    expect(snap.commits.map((c) => c.oid).sort()).toEqual([root, tip].sort()) // the oversized one is skipped
    expect(snap.truncated).toBe(true)
    const odd1 = snap.commits.find((c) => c.oid === tip)!
    expect(odd1.authoredAt).toBe(new Date(0).toISOString())
    expect(odd1.parents.length).toBeLessThanOrEqual(64)
  }, 60_000)

  it('ignores changes to refs that are neither branches nor tags', async () => {
    const handle: GitFsHandle = { fs, dir: odd }
    const [loc] = await detectRepos(handle)
    const before = (await readRefs(handle, loc)).refsHash
    write('packed-refs', `${'1'.repeat(40)} refs/remotes/origin/main\n`)
    expect((await readRefs(handle, loc)).refsHash).toBe(before)
  })
})
