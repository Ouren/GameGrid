/**
 * A source whose root is a git repo (owner bug, packaged build): the repo must be listed as soon
 * as its refs are read, not after its whole history; a scan cut short must be redone; and the
 * changed paths of each commit must stay right now that the tree diff is our own.
 */
import fs from 'fs'
import git from 'isomorphic-git'
import os from 'os'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { detectRepos, gitHandle, readRepo, syncSource } from '@/git'
import { createTreeMemo, TREE_MEMO_ENTRIES } from '@/git/scan'
import { currentOs } from '@/storage'

import { bootPayload } from '../helpers/indexMatchesDisk'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-rootrepo-'))
const author = { name: 'Test Author', email: 'author@example.invalid' }
const oids: string[] = []

const write = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
  fs.writeFileSync(path.join(dir, rel), text)
}
const commit = async (message: string) => {
  for (const [filepath, , workdir] of await git.statusMatrix({ fs, dir })) {
    if (workdir === 0) await git.remove({ fs, dir, filepath })
    else await git.add({ fs, dir, filepath })
  }
  oids.push(await git.commit({ fs, dir, message, author: { ...author, timestamp: 1_700_000_000 + oids.length, timezoneOffset: 0 } }))
}

let payload: Payload
let close: () => Promise<void>
let handle: ReturnType<typeof gitHandle>

beforeAll(async () => {
  await git.init({ fs, dir, defaultBranch: 'main' })
  write('assets/a/deep/one.tres', '1')
  write('assets/a/two.tres', '2')
  write('assets/b/three.tres', '3')
  write('thing', 'a file for now')
  await commit('root')
  write('assets/a/deep/one.tres', 'changed')
  fs.rmSync(path.join(dir, 'assets/b'), { recursive: true })
  await commit('change one, delete a folder')
  fs.rmSync(path.join(dir, 'thing'))
  write('thing/inside.txt', 'now a folder')
  await commit('file becomes folder')
  const booted = await bootPayload()
  payload = booted.payload
  close = booted.close
  handle = gitHandle({ id: '77', name: 'root-repo', mappings: { [currentOs()]: dir }, caseSensitive: 'auto' })
}, 60000)

afterAll(async () => {
  await close?.()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const rows = async () => (await payload.find({ collection: 'git-repos', where: { sourceId: { equals: '77' } } })).docs

describe('a source whose root is a git repo', () => {
  it('lists the changed paths of each commit: nested edits, a deleted folder, a file turned folder', async () => {
    const [loc] = await detectRepos(handle)
    expect(loc.rootRelPath).toBe('')
    const snap = await readRepo(handle, loc)
    const paths = (i: number) => [...snap.commits.find((c) => c.oid === oids[i])!.changedPaths].sort()
    expect(paths(0)).toEqual(['assets/a/deep/one.tres', 'assets/a/two.tres', 'assets/b/three.tres', 'thing'])
    expect(paths(1)).toEqual(['assets/a/deep/one.tres', 'assets/b/three.tres'])
    expect(paths(2)).toEqual(['thing', 'thing/inside.txt'])
  })

  it('stores the repo before its history, and redoes a scan that was cut short', async () => {
    let listedFirst: unknown
    const failing = new Proxy(payload, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown
        if (key !== 'create') return typeof value === 'function' ? value.bind(target) : value
        return async (args: { collection: string }) => {
          if (args.collection === 'git-commits') {
            listedFirst = (await rows())[0]
            throw new Error('the app closed here')
          }
          return (value as (a: unknown) => Promise<unknown>).call(target, args)
        }
      },
    })
    await expect(syncSource(failing, handle, '77')).rejects.toThrow('the app closed here')
    expect(listedFirst).toMatchObject({ rootRelPath: '', defaultBranch: 'main', headOid: oids[2] })
    const [cut] = await rows()
    expect(cut.lastScanAt ?? null).toBeNull()
    expect(cut.refsHash ?? null).toBeNull() // so the next check does not skip it

    const [again] = await syncSource(payload, handle, '77')
    expect(again).toMatchObject({ scanned: true, newCommits: 3 })
    const [done] = await rows()
    expect(done.lastScanAt).toBeTruthy()
    expect((await syncSource(payload, handle, '77'))[0]).toMatchObject({ scanned: false })
    expect(await rows()).toHaveLength(1)
  })
})

describe('the tree memo is bounded by entries', () => {
  const FILES = 400
  const COMMITS = 25
  const flat = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-flatrepo-'))
  afterAll(() => fs.rmSync(flat, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

  it('stays under its cap when a big flat folder changes in every commit, with the same paths', async () => {
    await git.init({ fs, dir: flat, defaultBranch: 'main' })
    fs.mkdirSync(path.join(flat, 'Content'))
    const cache = {}
    for (let i = 0; i < FILES; i++) fs.writeFileSync(path.join(flat, 'Content', `a${i}.uasset`), `0 ${i}`)
    for (let n = 0; n < COMMITS; n++) {
      const changed = n === 0 ? Array.from({ length: FILES }, (_, i) => i) : [n]
      if (n > 0) fs.writeFileSync(path.join(flat, 'Content', `a${n}.uasset`), `changed ${n}`)
      for (const i of changed) await git.add({ fs, dir: flat, filepath: `Content/a${i}.uasset`, cache })
      await git.commit({ fs, dir: flat, message: `c${n}`, author: { ...author, timestamp: 1_700_000_000 + n, timezoneOffset: 0 }, cache })
    }
    const h = gitHandle({ id: '78', name: 'flat-repo', mappings: { [currentOs()]: flat }, caseSensitive: 'auto' })
    const [loc] = await detectRepos(h)
    const cap = 3 * FILES // room for three versions of the folder, of the 25 in history
    const memo = createTreeMemo(cap)
    const snap = await readRepo(h, loc, { treeMemo: memo })
    expect(snap.commits).toHaveLength(COMMITS)
    for (const c of snap.commits.filter((x) => x.message.trim() !== 'c0')) expect(c.changedPaths).toEqual([`Content/a${c.message.trim().slice(1)}.uasset`])
    const stats = memo.stats()
    expect(stats.peak).toBeLessThanOrEqual(cap)
    expect(stats.peak).toBeGreaterThan(FILES) // the cap was actually exercised
    expect(stats.hits).toBeGreaterThanOrEqual(COMMITS - 2) // a parent read for one commit is reused for the next
  }, 60000)

  it('does not keep a tree bigger than the cap, and defaults to 200k entries', () => {
    const memo = createTreeMemo(2)
    memo.set('big', new Map([['a', {} as never], ['b', {} as never], ['c', {} as never]]))
    expect(memo.stats()).toMatchObject({ held: 0, trees: 0 })
    expect(TREE_MEMO_ENTRIES).toBe(200_000)
  })
})
