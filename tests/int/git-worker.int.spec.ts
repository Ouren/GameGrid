/**
 * Git reading in a child process that can be stopped (1.0 security review, 1.1): a pack whose delta names
 * itself, which isomorphic-git follows for ever without yielding, a zlib bomb and a delta bomb. The
 * real worker bundle runs against generated repositories: the server's event loop stays free, the
 * repo is marked as not read with a reason, it is given up on after two stops until its refs move,
 * and nothing is written into it.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import zlib from 'node:zlib'

import { build } from 'esbuild'
import git from 'isomorphic-git'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { closeGitWorker, detectRepos, GIT_WORKER_LIMITS, gitHandle, readRefs, readRepo, syncSource } from '@/git'
import { readerEnv, readRefsOffThread, readRepoOffThread, refsFingerprint } from '@/git/offload'
import { toStorageSource } from '@/model/folderSources'
import { currentOs } from '@/storage'
import type { FolderSource } from '@/storage'

import { bootPayload } from '../helpers/indexMatchesDisk'
import { addCommit, buildGitFixture } from '../helpers/fixturesGit'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-gitworker-'))
const workers = path.join(root, 'workers')
const previous = process.env.GG_WORKER_DIR

let payload: Payload
let close: () => Promise<void>

beforeAll(async () => {
  await build({
    entryPoints: [path.join(process.cwd(), 'src', 'jobs', 'workers', 'git.worker.ts')],
    outfile: path.join(workers, 'git.worker.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    logLevel: 'warning',
  })
  const booted = await bootPayload()
  payload = booted.payload
  close = booted.close
  // Set after the boot: the database writer looks for its own thread in this folder too.
  process.env.GG_WORKER_DIR = workers
}, 120_000)

afterAll(async () => {
  await closeGitWorker()
  if (previous === undefined) delete process.env.GG_WORKER_DIR
  else process.env.GG_WORKER_DIR = previous
  await close?.()
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const sourceFor = (dir: string): FolderSource => toStorageSource({ id: 1, name: 'x', mappings: { [currentOs()]: dir }, caseSensitive: 'auto' } as never)

/** Every file under a folder with its size, time and content hash. */
function snapshot(dir: string): string[] {
  return (fs.readdirSync(dir, { recursive: true }) as string[]).sort().map((rel) => {
    const st = fs.statSync(path.join(dir, rel))
    return st.isFile() ? `${rel} ${st.size} ${st.mtimeMs} ${createHash('sha1').update(fs.readFileSync(path.join(dir, rel))).digest('hex')}` : rel
  })
}

/** Runs `work` while timing the longest stretch the event loop was held. */
async function whileWatching<T>(work: () => Promise<T>): Promise<{ result: T; longestGapMs: number; ticks: number }> {
  let last = performance.now()
  let longestGapMs = 0
  let ticks = 0
  const timer = setInterval(() => {
    const t = performance.now()
    longestGapMs = Math.max(longestGapMs, t - last)
    last = t
    ticks++
  }, 10)
  try {
    const result = await work()
    return { result, longestGapMs, ticks }
  } finally {
    clearInterval(timer)
  }
}

interface PackEntry {
  oid: string
  /** The bytes of the entry in the pack: header, base and compressed data. */
  bytes: Buffer
}

/** Type and length as a pack entry starts. */
function entryHeader(type: number, length: number): Buffer {
  const out = [(type << 4) | (length & 15)]
  for (let rest = length >> 4; rest > 0; rest >>= 7) {
    out[out.length - 1] |= 0x80
    out.push(rest & 0x7f)
  }
  return Buffer.from(out)
}

const refDelta = (oid: string, base: string, delta: Buffer): PackEntry => ({
  oid,
  bytes: Buffer.concat([entryHeader(7, delta.length), Buffer.from(base, 'hex'), zlib.deflateSync(delta)]),
})
const whole = (oid: string, type: number, content: Buffer): PackEntry => ({
  oid,
  bytes: Buffer.concat([entryHeader(type, content.length), zlib.deflateSync(content)]),
})

const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
const sha1 = (b: Buffer) => createHash('sha1').update(b).digest()

/** A version 2 pack and its index, with whatever object names the entries claim. */
function writePack(gitdir: string, entries: PackEntry[]): void {
  const sorted = [...entries].sort((a, b) => a.oid.localeCompare(b.oid))
  const offsets = new Map<string, number>()
  let at = 12
  for (const e of entries) {
    offsets.set(e.oid, at)
    at += e.bytes.length
  }
  const body = Buffer.concat([Buffer.from('PACK'), u32(2), u32(entries.length), ...entries.map((e) => e.bytes)])
  const packSha = sha1(body)
  const fanout = Array.from({ length: 256 }, (_, i) => u32(sorted.filter((e) => parseInt(e.oid.slice(0, 2), 16) <= i).length))
  const idxBody = Buffer.concat([
    Buffer.from([0xff, 0x74, 0x4f, 0x63]),
    u32(2),
    ...fanout,
    ...sorted.map((e) => Buffer.from(e.oid, 'hex')),
    ...sorted.map(() => u32(0)),
    ...sorted.map((e) => u32(offsets.get(e.oid)!)),
    packSha,
  ])
  const dir = path.join(gitdir, 'objects', 'pack')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `pack-${packSha.toString('hex')}.pack`), Buffer.concat([body, packSha]))
  fs.writeFileSync(path.join(dir, `pack-${packSha.toString('hex')}.idx`), Buffer.concat([idxBody, sha1(idxBody)]))
}

const LOOP = 'ab'.repeat(20)
const loopEntry = () => refDelta(LOOP, LOOP, Buffer.from([1, 1, 1, 0x41]))

async function repo(name: string): Promise<string> {
  const dir = path.join(root, name)
  await git.init({ fs, dir, defaultBranch: 'main' })
  return dir
}
const setRef = (dir: string, ref: string, oid: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, '.git', ref)), { recursive: true })
  fs.writeFileSync(path.join(dir, '.git', ref), oid + '\n')
}
/** A loose object under its true name: isomorphic-git checks it after unpacking. */
function writeLoose(dir: string, type: string, content: Buffer): string {
  const wrapped = Buffer.concat([Buffer.from(`${type} ${content.length}\0`), content])
  const oid = sha1(wrapped).toString('hex')
  const folder = path.join(dir, '.git', 'objects', oid.slice(0, 2))
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, oid.slice(2)), zlib.deflateSync(wrapped))
  return oid
}
const person = { name: 'Test Author', email: 'author@example.invalid', timestamp: 1_700_000_000, timezoneOffset: 0 }

const row = async (sourceId: string) =>
  (await payload.find({ collection: 'git-repos', where: { sourceId: { equals: sourceId } } })).docs[0] as unknown as {
    scanFailure?: { reason?: string; failures?: number } | null
  } & Record<string, unknown>
const sync = (dir: string, sourceId: string, extra: Parameters<typeof syncSource>[3] = {}) => syncSource(payload, gitHandle(sourceFor(dir)), sourceId, extra)
/** Small limits, so a hostile repo is stopped in seconds. */
const QUICK = { timeoutMs: 1500, worker: { refsTimeoutMs: 1500, graceMs: 500 } }

describe('the git worker on a good repository', () => {
  it('reads the same refs and history as the in-thread read', async () => {
    const fx = await buildGitFixture()
    try {
      const h = gitHandle(sourceFor(fx.dir))
      const [loc] = await detectRepos(h)
      const refs = await readRefsOffThread(h, loc, GIT_WORKER_LIMITS)
      expect(refs).toEqual(await readRefs(h, loc))
      const there = await readRepoOffThread(h, loc, { refs, known: new Set(), softTimeMs: 30_000, jobTimeMs: 60_000 }, GIT_WORKER_LIMITS)
      expect(there).toEqual(await readRepo(h, loc, { refs }))
      expect(there.commits.length).toBeGreaterThan(0)

      const [r] = await sync(fx.dir, '101')
      expect(r).toMatchObject({ scanned: true, newCommits: there.commits.length })
      expect((await row('101')).scanFailure ?? null).toBeNull()
      await addCommit(fx.dir, 'art/hero.png', 'hero again', 'Again')
      expect((await sync(fx.dir, '101'))[0]).toMatchObject({ scanned: true, newCommits: 1 })
    } finally {
      fx.cleanup()
    }
  }, 120_000)
})

describe('a pack whose delta names itself', () => {
  it('in the history: the worker is stopped, the server stays free, and two stops are the last', async () => {
    const dir = await repo('loop-history')
    writePack(path.join(dir, '.git'), [loopEntry()])
    setRef(dir, 'refs/heads/main', LOOP)
    const before = snapshot(dir)

    const first = await whileWatching(() => sync(dir, '102', QUICK))
    expect(first.result[0]).toMatchObject({ scanned: false, newCommits: 0 })
    expect(['time', 'memory']).toContain(first.result[0].error)
    expect(first.longestGapMs).toBeLessThan(1000)
    expect(first.ticks).toBeGreaterThan(20)
    expect(await row('102')).toMatchObject({ rootRelPath: '', scanFailure: { reason: first.result[0].error, failures: 1 } })

    await sync(dir, '102', QUICK)
    const second = (await row('102')).scanFailure
    expect(second?.failures).toBe(2)

    // Given up on: no worker task is started, so this returns at once.
    const started = performance.now()
    const skipped = await sync(dir, '102', QUICK)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(skipped[0]).toMatchObject({ scanned: false, error: second?.reason })
    expect(snapshot(dir)).toEqual(before)

    // The refs move: it is tried again, and a good history clears the mark.
    const tree = await git.writeTree({ fs, dir, tree: [] })
    const good = await git.writeCommit({ fs, dir, commit: { tree, parent: [], message: 'ok', author: person, committer: person } })
    setRef(dir, 'refs/heads/main', good)
    expect((await sync(dir, '102'))[0]).toMatchObject({ scanned: true, newCommits: 1 })
    expect((await row('102')).scanFailure ?? null).toBeNull()
  }, 180_000)

  it('behind a tag: the refs read is stopped too', async () => {
    const dir = await repo('loop-tag')
    writePack(path.join(dir, '.git'), [loopEntry()])
    setRef(dir, 'refs/tags/loop', LOOP)
    const before = snapshot(dir)
    const { result, longestGapMs } = await whileWatching(() => sync(dir, '103', QUICK))
    expect(['time', 'memory']).toContain(result[0].error)
    expect(longestGapMs).toBeLessThan(1000)
    expect(await row('103')).toMatchObject({ scanFailure: { failures: 1 } })
    expect(snapshot(dir)).toEqual(before)
  }, 120_000)

  it('does not stop the next good repository from being read', async () => {
    const dir = await repo('loop-then-good')
    writePack(path.join(dir, '.git'), [loopEntry()])
    setRef(dir, 'refs/heads/main', LOOP)
    await sync(dir, '104', QUICK)
    const fx = await buildGitFixture()
    try {
      expect((await sync(fx.dir, '105'))[0]).toMatchObject({ scanned: true })
    } finally {
      fx.cleanup()
    }
  }, 120_000)
})

describe('objects that unpack too large', () => {
  it('a zlib bomb as a commit is refused, and the repo says why', async () => {
    const dir = await repo('zlib-bomb')
    const oid = writeLoose(dir, 'commit', Buffer.alloc(200 * 1024 * 1024))
    setRef(dir, 'refs/heads/main', oid)
    const before = snapshot(dir)
    const { result, longestGapMs } = await whileWatching(() => sync(dir, '106'))
    expect(result[0]).toMatchObject({ scanned: false, error: 'corrupt' })
    expect(longestGapMs).toBeLessThan(1000)
    expect(await row('106')).toMatchObject({ scanFailure: { reason: 'corrupt' } })
    expect(snapshot(dir)).toEqual(before)
  }, 120_000)

  it('a huge tree is not unpacked: its commit is listed without paths', async () => {
    const dir = await repo('tree-bomb')
    const tree = writeLoose(dir, 'tree', Buffer.alloc(200 * 1024 * 1024))
    const commit = await git.writeCommit({ fs, dir, commit: { tree, parent: [], message: 'big', author: person, committer: person } })
    setRef(dir, 'refs/heads/main', commit)
    const [r] = await sync(dir, '107')
    expect(r).toMatchObject({ scanned: true, newCommits: 1, truncated: true })
  }, 120_000)

  it('a delta that rebuilds far more than it holds is refused', async () => {
    const dir = await repo('delta-bomb')
    const base = '12'.repeat(20)
    const bomb = '34'.repeat(20)
    const varint = (n: number) => {
      const out: number[] = []
      for (; n >= 128; n = Math.floor(n / 128)) out.push((n % 128) | 128)
      return [...out, n]
    }
    // Each 0x80 copies 64 KiB of the base: 2000 bytes of delta ask for 128 MiB.
    const copies = 2000
    const delta = Buffer.from([...varint(0x10000), ...varint(copies * 0x10000), ...Array<number>(copies).fill(0x80)])
    writePack(path.join(dir, '.git'), [whole(base, 1, Buffer.alloc(0x10000, 0x61)), refDelta(bomb, base, delta)])
    setRef(dir, 'refs/heads/main', bomb)
    const [r] = await sync(dir, '108')
    expect(r).toMatchObject({ scanned: false, error: 'corrupt' })
  }, 120_000)
})

describe('the guard inside the worker', () => {
  // The bombs above are also refused later (a commit too big to parse), so the caps themselves are
  // checked here: the real guard with a small limit, around the real isomorphic-git.
  it('caps what isomorphic-git unpacks, loose or rebuilt from a delta', async () => {
    const dir = await repo('guard')
    const loose = writeLoose(dir, 'blob', Buffer.alloc(100_000))
    const base = '78'.repeat(20)
    const rebuilt = '9a'.repeat(20)
    // Three copies of a 1,000 byte base: copy op with one size byte pair.
    writePack(path.join(dir, '.git'), [whole(base, 3, Buffer.alloc(1000, 0x61)), refDelta(rebuilt, base, Buffer.from([0xe8, 7, 0xb8, 23, ...[0, 1, 2].flatMap(() => [0xb0, 0xe8, 3])]))])
    const probe = path.join(root, 'probe.cjs')
    await build({
      stdin: {
        contents: `
          import fs from 'node:fs'
          import { parentPort, workerData } from 'node:worker_threads'
          import git from 'isomorphic-git'
          import { installGitGuard } from './src/jobs/workers/gitGuard'
          if (workerData.max) installGitGuard(workerData.max)
          const read = (oid) => git.readObject({ fs, dir: workerData.dir, oid, format: 'content' }).then((r) => r.object.length, (e) => e.code || e.name)
          Promise.all(workerData.oids.map(read)).then((r) => parentPort.postMessage(r))
        `,
        resolveDir: process.cwd(),
        loader: 'ts',
      },
      outfile: probe,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      logLevel: 'warning',
    })
    const run = (max: number) =>
      new Promise<unknown[]>((resolve, reject) => {
        const w = new Worker(probe, { workerData: { dir, max, oids: [loose, rebuilt] } })
        w.once('message', (m) => (resolve(m), void w.terminate()))
        w.once('error', reject)
      })
    expect(await run(0)).toEqual([100_000, 3000])
    expect(await run(2000)).toEqual(['ERR_BUFFER_TOO_LARGE', 'RangeError'])
  }, 60_000)

  it('stops a read when the process grows past the memory limit', async () => {
    const dir = await repo('memory-watch')
    writePack(path.join(dir, '.git'), [loopEntry()])
    setRef(dir, 'refs/tags/loop', LOOP)
    const h = gitHandle(sourceFor(dir))
    const [loc] = await detectRepos(h)
    const limits = { ...GIT_WORKER_LIMITS, refsTimeoutMs: 20_000, maxRssBytes: 150 * 1024 * 1024 }
    await expect(readRefsOffThread(h, loc, limits)).rejects.toMatchObject({ reason: 'memory' })
  }, 60_000)
})

describe('an index that claims four billion objects', () => {
  // isomorphic-git grows an array until the heap runs out. In a worker thread that ended the whole
  // process (found in review); a process of its own only ends itself.
  it('ends the reader, not the server', async () => {
    const dir = await repo('idx-bomb')
    const idx = Buffer.alloc(8 + 1024 + 64)
    idx.writeUInt32BE(0xff744f63, 0)
    idx.writeUInt32BE(2, 4)
    idx.writeUInt32BE(0xffffffff, 8 + 255 * 4)
    fs.mkdirSync(path.join(dir, '.git', 'objects', 'pack'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.git', 'objects', 'pack', 'pack-a.idx'), idx)
    setRef(dir, 'refs/heads/main', LOOP)
    const before = snapshot(dir)
    const { result, longestGapMs } = await whileWatching(() => sync(dir, '110', { worker: { heapMb: 256, graceMs: 60_000 } }))
    // The heap or the time runs out first; either way this test process is here to see it.
    expect(['memory', 'time', 'crashed']).toContain(result[0].error)
    expect(longestGapMs).toBeLessThan(1000)
    expect(await row('110')).toMatchObject({ scanFailure: { reason: result[0].error } })
    expect(snapshot(dir)).toEqual(before)
  }, 180_000)
})

describe('hostile pointer files and refs', () => {
  it('a huge HEAD is not read on the server thread', async () => {
    const dir = await repo('huge-head')
    fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/a' + ' '.repeat(500_000) + 'x')
    const started = performance.now()
    await detectRepos(gitHandle(sourceFor(dir)))
    expect(performance.now() - started).toBeLessThan(2000)
  })

  it('ref files that cannot be listed still mark the repo', async () => {
    const dir = await repo('big-packed')
    fs.writeFileSync(path.join(dir, '.git', 'packed-refs'), Buffer.alloc(33 * 1024 * 1024, 0x23))
    const [r] = await sync(dir, '111')
    expect(r).toMatchObject({ scanned: false, error: 'corrupt' })
    expect(await row('111')).toMatchObject({ scanFailure: { reason: 'corrupt' } })
  }, 60_000)

  it('a new pack file lets a repo that was given up on be tried again', async () => {
    const dir = await repo('repacked')
    writePack(path.join(dir, '.git'), [loopEntry()])
    setRef(dir, 'refs/heads/main', LOOP)
    const h = gitHandle(sourceFor(dir))
    const [loc] = await detectRepos(h)
    const before = await refsFingerprint(h, loc)
    writePack(path.join(dir, '.git'), [whole('bc'.repeat(20), 3, Buffer.from('x'))])
    expect(await refsFingerprint(h, loc)).not.toBe(before)
  })

  it('the reader is given none of the server environment', () => {
    process.env.GG_MAIN_TOKEN = 'not-for-the-reader'
    expect(Object.keys(readerEnv()).filter((k) => /^(GG_|PAYLOAD|DATABASE|NODE_OPTIONS)/.test(k))).toEqual([])
    delete process.env.GG_MAIN_TOKEN
  })
})

describe('what a read may send back', () => {
  it('caps the characters of changed paths, drops ids that are not ids, and ignores a huge origin URL', async () => {
    const dir = await repo('junk')
    const blob = await git.writeBlob({ fs, dir, blob: Buffer.from('x') })
    const names = Array.from({ length: 50 }, (_, i) => `${String(i).padStart(3, '0')}${'n'.repeat(200)}`)
    const tree = await git.writeTree({ fs, dir, tree: names.map((p) => ({ mode: '100644', path: p, oid: blob, type: 'blob' as const })) })
    const who = 'T <t@example.invalid> 1700000000 +0000'
    const tip = writeLoose(dir, 'commit', Buffer.from(`tree ${tree}\nparent ${'z'.repeat(50_000)}\nauthor ${who}\ncommitter ${who}\n\njunk\n`))
    setRef(dir, 'refs/heads/main', tip)
    fs.appendFileSync(path.join(dir, '.git', 'config'), `[remote "origin"]\n\turl = https://github.com/a/${'a'.repeat(100_000)}\n`)
    const h = gitHandle(sourceFor(dir))
    const [loc] = await detectRepos(h)
    const refs = await readRefs(h, loc)
    expect(refs.originUrl).toBeNull()
    const snap = await readRepo(h, loc, { refs, limits: { maxPathCharsTotal: 1000 } })
    expect(snap.commits[0].parents).toEqual([])
    expect(snap.commits[0].changedPaths.join('').length).toBeLessThanOrEqual(1000)
    expect(snap.commits[0].changedPaths.length).toBeGreaterThan(0)
    expect(snap.truncated).toBe(true)
  })
})

describe('a repo that only gets the end of a job', () => {
  it('is not marked as read when an earlier repo used the time and failed', async () => {
    const top = path.join(root, 'two-repos')
    const first = path.join(top, 'a')
    const second = path.join(top, 'b')
    for (const d of [first, second]) await git.init({ fs, dir: d, defaultBranch: 'main' })
    writePack(path.join(first, '.git'), [loopEntry()])
    setRef(first, 'refs/tags/loop', LOOP)
    const tree = await git.writeTree({ fs, dir: second, tree: [] })
    let parent: string[] = []
    for (let i = 0; i < 400; i++) {
      parent = [await git.writeCommit({ fs, dir: second, commit: { tree, parent, message: `c${i}`, author: person, committer: person } })]
    }
    setRef(second, 'refs/heads/main', parent[0])
    // A clock that jumps once the first repo has failed, leaving the second a sliver of the job.
    let late = false
    const clock = () => (late ? 995 : 0)
    const original = payload.create.bind(payload)
    payload.create = (async (args: Parameters<typeof original>[0]) => {
      const made = await original(args)
      if ((args as { collection: string }).collection === 'git-repos') late = true
      return made
    }) as typeof payload.create
    try {
      const results = await sync(top, '112', { timeoutMs: 1000, now: clock, worker: { refsTimeoutMs: 1500 } })
      expect(results[0]).toMatchObject({ rootRelPath: 'a', scanned: false })
      expect(results[1]).toMatchObject({ rootRelPath: 'b', timedOut: true })
    } finally {
      payload.create = original
    }
    const b = (await payload.find({ collection: 'git-repos', where: { and: [{ sourceId: { equals: '112' } }, { rootRelPath: { equals: 'b' } }] } })).docs[0]
    expect(b.lastScanAt ?? null).toBeNull()
    expect(b.refsHash ?? null).toBeNull()
  }, 120_000)
})

describe('a worker that is missing', () => {
  it('is an error that blames no repository', async () => {
    const fx = await buildGitFixture()
    process.env.GG_WORKER_DIR = path.join(root, 'nowhere')
    try {
      await expect(sync(fx.dir, '109')).rejects.toThrow(/^git worker failed$/)
      expect(await row('109')).toBeUndefined()
    } finally {
      process.env.GG_WORKER_DIR = workers
      fx.cleanup()
    }
  }, 60_000)
})
