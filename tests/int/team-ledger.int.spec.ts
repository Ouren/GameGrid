import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import git, { type PromiseFsClient } from 'isomorphic-git'
import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { commitGitLedger, gitLedgerHandle, LEDGER_REF, readGitLedger } from '@/git'
import {
  applyLedgerImport,
  canonicalJson,
  diffLedgers,
  exportProjectLedger,
  ledgerToFileTree,
  parseLedgerFromFileTree,
} from '@/model/ledger'
import { plainTextToNoteDoc } from '@/model/reviewPack'
import { setReviewStatus } from '@/model/review'
import { currentOs, type FolderSource } from '@/storage'

import { boot, mkFile, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-team-ledger-')
let payload: Payload
let repoRoot: string

beforeAll(async () => {
  repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-ledger-git-'))
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
  fs.rmSync(repoRoot, { recursive: true, force: true })
})

describe('Git-Native Team Production Ledger', () => {
  it('exports deterministic ledgers, resolves conflicts cleanly, and commits ONLY to refs/heads/gamegrid-state', async () => {
    // 1. Initialize a real Git repo on branch `main` with a tracked file
    fs.writeFileSync(path.join(repoRoot, 'README.md'), 'Original README\n')
    await git.init({ fs, dir: repoRoot, defaultBranch: 'main' })
    await git.add({ fs, dir: repoRoot, filepath: 'README.md' })
    const mainOid = await git.commit({
      fs,
      dir: repoRoot,
      message: 'Initial commit',
      author: { name: 'Dev', email: 'dev@example.invalid' },
    })

    const source: FolderSource = {
      id: 'git-src',
      name: 'GitSrc',
      caseSensitive: 'auto',
      mappings: { [currentOs()]: repoRoot },
    }

    // 2. Verify ledger handle strictly enforces EROFS outside `.git/objects/` & `refs/heads/gamegrid-state`
    const handle = gitLedgerHandle(source)
    const hfs = handle.fs as { promises: { writeFile(p: string, d: string): Promise<void> } }
    await expect(hfs.promises.writeFile(path.join(repoRoot, 'README.md'), 'Hacked')).rejects.toThrow()
    await expect(hfs.promises.writeFile(path.join(repoRoot, '.git', 'HEAD'), 'ref: refs/heads/other\n')).rejects.toThrow()
    await expect(hfs.promises.writeFile(path.join(repoRoot, '.git', 'refs', 'heads', 'main'), mainOid)).rejects.toThrow()

    // 3. Populate Project 1 with asset + version + review + note + waiver
    const p1 = await payload.create({ collection: 'projects', data: { name: 'Alpha' } })
    const p2 = await payload.create({ collection: 'projects', data: { name: 'Beta' } })

    const s1 = await payload.create({
      collection: 'folder-sources',
      data: { project: p1.id, name: 'P1Src', mappings: { [currentOs()]: repoRoot }, caseSensitive: 'auto', ignore: [] },
    })
    const s2 = await payload.create({
      collection: 'folder-sources',
      data: { project: p2.id, name: 'P2Src', mappings: { [currentOs()]: repoRoot }, caseSensitive: 'auto', ignore: [] },
    })

    const f1 = await mkFile(payload, { sourceId: String(s1.id), relPath: 'chars/grunt.glb', name: 'grunt.glb', ext: 'glb' })
    await mkFile(payload, { sourceId: String(s2.id), relPath: 'chars/grunt.glb', name: 'grunt.glb', ext: 'glb' })

    const a1 = await payload.create({
      collection: 'assets',
      data: { project: p1.id, name: 'Grunt', assetType: 'character', status: 'review' },
    })
    const v1 = await mkVersion(payload, a1.id, [f1.id], { description: 'Textured grunt' })
    await setReviewStatus(payload, v1.id, 'approved', { note: 'Looks solid' })
    await payload.create({
      collection: 'notes',
      data: { target: { relationTo: 'versions', value: Number(v1.id) }, body: plainTextToNoteDoc('Approved for slice 1') },
    })
    await payload.create({
      collection: 'audit-waivers',
      data: { auditId: 'naming', code: 'CAPS', fileId: String(f1.id), checksum: f1.checksum!, reason: 'Legacy filename', at: '2026-01-01T00:00:00.000Z' },
      overrideAccess: true,
    })

    // 4. Export ledger -> serialize deterministically -> commit to refs/heads/gamegrid-state
    const l1 = await exportProjectLedger(payload, Number(p1.id))
    const l1b = await exportProjectLedger(payload, Number(p1.id))
    l1b.exportedAt = l1.exportedAt
    expect(canonicalJson(l1)).toBe(canonicalJson(l1b))

    const treeFiles = ledgerToFileTree(l1)
    expect(parseLedgerFromFileTree(treeFiles).assets).toHaveLength(1)

    const commitRes = await commitGitLedger({
      fs: handle.fs as PromiseFsClient,
      dir: repoRoot,
      gitdir: path.join(repoRoot, '.git'),
      files: treeFiles,
    })
    expect(commitRes.changed).toBe(true)

    // Repeat commit with unchanged state -> no-op
    const commitAgain = await commitGitLedger({
      fs: handle.fs as PromiseFsClient,
      dir: repoRoot,
      gitdir: path.join(repoRoot, '.git'),
      files: ledgerToFileTree(l1),
    })
    expect(commitAgain.changed).toBe(false)
    expect(commitAgain.oid).toBe(commitRes.oid)

    // Assert HEAD, `main`, and working tree are completely untouched!
    expect(await git.currentBranch({ fs, dir: repoRoot })).toBe('main')
    expect(await git.resolveRef({ fs, dir: repoRoot, ref: 'HEAD' })).toBe(mainOid)
    expect(await git.resolveRef({ fs, dir: repoRoot, ref: LEDGER_REF })).toBe(commitRes.oid)
    expect(fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8')).toBe('Original README\n')

    // 5. Read back from Git ref and apply into Project 2 with conflict strategy testing
    const readBack = await readGitLedger({ fs: handle.fs as PromiseFsClient, dir: repoRoot, gitdir: path.join(repoRoot, '.git') })
    expect(readBack.exists).toBe(true)
    expect(readBack.ledger?.assets).toHaveLength(1)

    const diffBefore = diffLedgers(await exportProjectLedger(payload, Number(p2.id)), readBack.ledger!)
    expect(diffBefore.additions).toMatchObject({ assets: 1, versions: 1, notes: 1, waivers: 1 })

    const applied = await applyLedgerImport(payload, Number(p2.id), readBack.ledger!, { strategy: 'keep-local' })
    expect(applied).toMatchObject({ createdAssets: 1, createdVersions: 1, updatedReviews: 1, createdNotes: 1, createdWaivers: 1 })

    // Create a local status divergence on p2 and verify keep-local vs prefer-incoming
    const p2Asset = (await payload.find({ collection: 'assets', where: { project: { equals: p2.id } }, limit: 1 })).docs[0]!
    await payload.update({ collection: 'assets', id: p2Asset.id, data: { status: 'in-progress' } })

    const diffConflict = diffLedgers(await exportProjectLedger(payload, Number(p2.id)), readBack.ledger!)
    expect(diffConflict.conflicts.length).toBeGreaterThanOrEqual(1)

    const keepRes = await applyLedgerImport(payload, Number(p2.id), readBack.ledger!, { strategy: 'keep-local' })
    expect(keepRes.conflictsSkipped).toBe(1)
    expect((await payload.findByID({ collection: 'assets', id: p2Asset.id })).status).toBe('in-progress')

    const incomingRes = await applyLedgerImport(payload, Number(p2.id), readBack.ledger!, { strategy: 'prefer-incoming' })
    expect(incomingRes.updatedAssets).toBe(1)
    expect((await payload.findByID({ collection: 'assets', id: p2Asset.id })).status).toBe('review')
  })
})
