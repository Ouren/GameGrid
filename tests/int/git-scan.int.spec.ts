import fs from 'fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { detectRepos, explicitRefs, locateGit, parseGithubRemote, readRefs, readRepo } from '@/git'
import type { GitFsHandle } from '@/git'

import { buildGitFixture } from '../helpers/fixturesGit'
import type { GitFixture } from '../helpers/fixturesGit'

let fx: GitFixture
let h: GitFsHandle
beforeAll(async () => {
  fx = await buildGitFixture()
  h = { fs, dir: fx.dir }
})
afterAll(() => fx?.cleanup())

describe('local git scan', () => {
  it('finds the repo at the root and reads branches, tags and HEAD', async () => {
    const repos = await detectRepos(h)
    expect(repos.map((r) => r.rootRelPath)).toEqual([''])
    const refs = await readRefs(h, repos[0])
    expect(refs.branches.map((b) => b.name).sort()).toEqual([...fx.branches].sort())
    expect(refs.tags.map((t) => t.name).sort()).toEqual([fx.tags.annotated, fx.tags.lightweight].sort())
    expect(refs.headOid).toBe(fx.commits.merge.oid)
    expect(refs.refsHash).toMatch(/^[0-9a-f]{40}$/)
  })

  it('reads every commit once with author names, parents and changed paths, and no emails', async () => {
    const [loc] = await detectRepos(h)
    const snap = await readRepo(h, loc)
    for (const expected of Object.values(fx.commits)) {
      const c = snap.commits.find((x) => x.oid === expected.oid)
      expect(c, expected.message).toBeTruthy()
      expect([...c!.changedPaths].sort()).toEqual(expected.changedPaths)
      expect(c!.parents).toEqual(expected.parents)
      expect(c!.authorName).toBe('Test Author')
    }
    expect(new Set(snap.commits.map((c) => c.oid)).size).toBe(snap.commits.length)
    expect(JSON.stringify(snap)).not.toContain('@example')
  })

  it('skips known commits and honours the caps', async () => {
    const [loc] = await detectRepos(h)
    const known = new Set([fx.commits.root.oid, fx.commits.second.oid])
    const snap = await readRepo(h, loc, { known })
    expect(snap.commits.some((c) => known.has(c.oid))).toBe(false)
    const capped = await readRepo(h, loc, { limits: { maxPathsPerCommit: 1, maxMessageChars: 5 } })
    expect(capped.truncated).toBe(true)
    expect(capped.commits.every((c) => c.changedPaths.length <= 1 && c.message.length <= 5)).toBe(true)
  })

  it('reads a linked worktree through its .git file', async () => {
    const loc = await locateGit(h, fx.worktreeDir, 'wt')
    expect(loc?.linkedWorktree).toBe(true)
    const refs = await readRefs(h, loc!)
    expect(refs.headBranch).toBe('feature')
    expect(refs.headOid).toBe(fx.commits.featureTip.oid)
  })

  it('reports a broken repo as an error instead of throwing something else', async () => {
    const [loc] = await detectRepos(h)
    await expect(readRepo(h, { ...loc, commondir: loc.commondir + '-missing' })).rejects.toMatchObject({ name: 'GitReadError' })
  })
})

describe('helpers', () => {
  it('extracts explicit GG ids', () => {
    expect(explicitRefs('fix GG-12 and GG-0012, see GG-7. NOTGG-3 GG-x')).toEqual(['GG-12', 'GG-7'])
  })
  it('parses github remotes and ignores everything else', () => {
    expect(parseGithubRemote('https://github.com/example-owner/example-repo.git')).toBe('example-owner/example-repo')
    expect(parseGithubRemote('git@github.com:example-owner/example-repo.git')).toBe('example-owner/example-repo')
    expect(parseGithubRemote('https://someuser@github.com/example-owner/example-repo')).toBe('example-owner/example-repo') // credentials are dropped, never kept
    expect(parseGithubRemote('https://gitlab.com/o/r.git')).toBeNull()
    expect(parseGithubRemote('https://github.com.evil.test/o/r.git')).toBeNull()
  })
})
