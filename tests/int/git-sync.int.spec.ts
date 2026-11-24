/**
 * src/git/sync.ts against a real Payload database and a fixture repository: repo and commit rows,
 * no emails, commit-to-file and commit-to-version links, GG-<id> references, and "rescan only when
 * refs moved". Not the step-8 gate (Bug Fixing owns that); this covers the module's own contract.
 */
import fs from 'fs'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { gitHandle, linkCommitsToVersions, linkGithubRepo, syncSource } from '@/git'
import { createIndexer } from '@/indexer'
import { toStorageSource } from '@/model/folderSources'
import { currentOs, localAdapter } from '@/storage'

import { bootPayload } from '../helpers/indexMatchesDisk'
import { addCommit, buildGitFixture } from '../helpers/fixturesGit'
import type { GitFixture } from '../helpers/fixturesGit'

let payload: Payload
let close: () => Promise<void>
let fx: GitFixture
let sourceId: string
let handle: ReturnType<typeof gitHandle>

const files = async (relPath: string) =>
  (await payload.find({ collection: 'files', where: { and: [{ sourceId: { equals: sourceId } }, { relPath: { equals: relPath } }] }, limit: 1 })).docs[0]

beforeAll(async () => {
  const booted = await bootPayload()
  payload = booted.payload
  close = booted.close
  fx = await buildGitFixture()
  const doc = await payload.create({
    collection: 'folder-sources',
    data: { name: 'git-fixture', mappings: { [currentOs()]: fx.dir }, caseSensitive: 'auto' },
  })
  sourceId = String(doc.id)
  const source = toStorageSource(doc)
  handle = gitHandle(source)
  await createIndexer({ payload, adapter: localAdapter, source, watchMode: 'off' }).reconcile()
}, 60000)

afterAll(async () => {
  await close?.()
  fx?.cleanup()
})

describe('git sync', () => {
  it('stores the repo and every commit once, with names but no emails, and links changed files', async () => {
    const [r] = await syncSource(payload, handle, sourceId)
    expect(r).toMatchObject({ rootRelPath: '', scanned: true, newCommits: 5 })
    const repo = (await payload.find({ collection: 'git-repos', where: { sourceId: { equals: sourceId } } })).docs[0]
    expect(repo.headOid).toBe(fx.commits.merge.oid)
    expect(repo.defaultBranch).toBe('main')
    const commits = (await payload.find({ collection: 'git-commits', where: { repo: { equals: repo.id } }, limit: 0, pagination: false })).docs
    expect(commits).toHaveLength(5)
    expect(JSON.stringify(commits)).not.toContain('@example')
    const second = commits.find((c) => c.oid === fx.commits.second.oid)!
    const hero = await files('art/hero.png')
    expect(second.linkedFiles).toContain(String(hero.id))
    expect(commits.find((c) => c.oid === fx.commits.root.oid)!.explicitRefs).toEqual(['GG-101'])
    expect(commits.every((c) => c.source === 'local')).toBe(true)
  })

  it('does not rescan when refs did not move, and picks up only new commits when HEAD moves', async () => {
    expect((await syncSource(payload, handle, sourceId))[0]).toMatchObject({ scanned: false, newCommits: 0 })
    await addCommit(fx.dir, 'art/hero.png', 'hero v3', 'Repaint again')
    const [r] = await syncSource(payload, handle, sourceId)
    expect(r).toMatchObject({ scanned: true, newCommits: 1 })
  })

  it('links commits to versions by changed files and by GG-<version id> in the message', async () => {
    const L = payload as unknown as { create(a: Record<string, unknown>): Promise<{ id: number }> }
    const project = await L.create({ collection: 'projects', data: { name: 'p' } })
    const asset = await L.create({ collection: 'assets', data: { name: 'hero', project: project.id } })
    const hero = await files('art/hero.png')
    const version = await L.create({ collection: 'versions', data: { asset: asset.id, files: [hero.id] } })
    await addCommit(fx.dir, 'docs/extra.md', 'x', `Mention the version (GG-${version.id})`)
    const [r] = await syncSource(payload, handle, sourceId)
    const links = await linkCommitsToVersions(payload, r.repoId)
    const mine = links[String(version.id)]
    expect(mine.map((l) => l.oid)).toContain(fx.commits.second.oid) // touched art/hero.png
    expect(mine.every((l) => l.authorName === 'Test Author')).toBe(true)
    expect(mine.some((l) => l.via === 'explicit' && l.subject.startsWith('Mention the version'))).toBe(true)
    const times = mine.map((l) => l.authoredAt)
    expect([...times].sort().reverse()).toEqual(times) // newest first
  })

  it('records a confirmed GitHub repo and rejects anything that is not owner/name', async () => {
    const repo = (await payload.find({ collection: 'git-repos', where: { sourceId: { equals: sourceId } } })).docs[0]
    await linkGithubRepo(payload, String(repo.id), 'example-owner/example-repo')
    expect((await payload.findByID({ collection: 'git-repos', id: repo.id })).githubRepo).toBe('example-owner/example-repo')
    await expect(linkGithubRepo(payload, String(repo.id), 'https://example.test/x')).rejects.toThrow()
    await linkGithubRepo(payload, String(repo.id), null)
  })

  it('POST /git/repos/:id/github: link, unlink, bad input, unknown repo, and cross-origin refusal', async () => {
    const { POST } = await import('@/app/(frontend)/git/repos/[id]/github/route')
    const repo = (await payload.find({ collection: 'git-repos', where: { sourceId: { equals: sourceId } } })).docs[0]
    const call = (id: string | number, body: unknown, origin: string | null = 'http://localhost:3000') =>
      POST(
        new Request(`http://localhost:3000/git/repos/${id}/github`, {
          method: 'POST',
          headers: { host: 'localhost:3000', 'content-type': 'application/json', ...(origin ? { origin } : {}) },
          body: typeof body === 'string' ? body : JSON.stringify(body),
        }),
        { params: Promise.resolve({ id: String(id) }) },
      )
    const read = async () => (await payload.findByID({ collection: 'git-repos', id: repo.id })).githubRepo ?? null

    const ok = await call(repo.id, { githubRepo: 'example-owner/example-repo' })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ id: String(repo.id), githubRepo: 'example-owner/example-repo' })
    expect(await read()).toBe('example-owner/example-repo')

    expect((await call(repo.id, '{not json')).status).toBe(400)
    expect((await call(repo.id, {})).status).toBe(400)
    expect((await call(repo.id, { githubRepo: 5 })).status).toBe(400)
    const bad = await call(repo.id, { githubRepo: 'https://example.invalid/x' })
    expect(bad.status).toBe(400)
    expect(await bad.json()).toEqual({ error: 'not owner/name' })
    expect((await call(999999, { githubRepo: 'example-owner/example-repo' })).status).toBe(404)
    expect(await read()).toBe('example-owner/example-repo') // refused calls changed nothing

    expect((await call(repo.id, { githubRepo: null }, null)).status).toBe(403) // no Origin
    expect((await call(repo.id, { githubRepo: null }, 'https://example.invalid')).status).toBe(403) // other origin
    expect(await read()).toBe('example-owner/example-repo')

    expect((await call(repo.id, { githubRepo: null })).status).toBe(200)
    expect(await read()).toBeNull()
  })

  it('survives a corrupt repo: the source still syncs and the error is reported', async () => {
    fs.rmSync(`${fx.dir}/.git/objects`, { recursive: true, force: true })
    const [r] = await syncSource(payload, handle, sourceId, { force: true })
    expect(r.error).toBe('corrupt')
  })
})
