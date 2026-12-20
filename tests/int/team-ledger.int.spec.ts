import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import git, { type PromiseFsClient } from 'isomorphic-git'
import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { commitGitLedger, detectRepos, gitHandle, gitLedgerHandle, LEDGER_REF, readGitLedger } from '@/git'
import { handleFor } from '@/git/handle'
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
import { createTeamLedger, type LedgerGitAdapter } from '@/model/teamLedger'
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

  it('keeps note keys stable across export/re-import (without createdAt) and strips local fileId', async () => {
    const p1 = await payload.create({ collection: 'projects', data: { name: 'NoteKeyP1' } })
    const p2 = await payload.create({ collection: 'projects', data: { name: 'NoteKeyP2' } })
    const a1 = await payload.create({ collection: 'assets', data: { project: p1.id, name: 'Turret', assetType: 'prop', status: 'todo' } })
    const f1 = await mkFile(payload, { name: 'turret.glb', ext: 'glb' })
    const v1 = await mkVersion(payload, a1.id, [f1.id])

    await payload.create({
      collection: 'notes',
      data: {
        target: { relationTo: 'versions', value: v1.id },
        body: plainTextToNoteDoc('Check silhouette'),
        annotation: {
          schema: 1,
          fileId: Number(f1.id),
          strokes: [{ kind: 'rect', color: '#ff0000', size: 0.01, x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.5 }],
        },
      },
    })

    const l1 = await exportProjectLedger(payload, Number(p1.id))
    expect(l1.notes).toHaveLength(1)
    expect(l1.notes[0]!.annotation).toBeDefined()
    expect(l1.notes[0]!.annotation).not.toHaveProperty('fileId')

    await applyLedgerImport(payload, Number(p2.id), l1)
    // Wait briefly so SQLite assigns a different createdAt on p2
    await new Promise((r) => setTimeout(r, 15))
    const l2 = await exportProjectLedger(payload, Number(p2.id))
    expect(l2.notes).toHaveLength(1)
    expect(l2.notes[0]!.key).toBe(l1.notes[0]!.key)

    const diff = diffLedgers(l1, l2)
    expect(diff.additions.notes).toBe(0)

    const reimport = await applyLedgerImport(payload, Number(p1.id), l2)
    expect(reimport.createdNotes).toBe(0)
  })

  it('diffs and applies conflicting tag overrides using keep-local and prefer-incoming', async () => {
    const p1 = await payload.create({ collection: 'projects', data: { name: 'TagOvP1' } })
    const p2 = await payload.create({ collection: 'projects', data: { name: 'TagOvP2' } })
    const a1 = await payload.create({ collection: 'assets', data: { project: p1.id, name: 'Barrel', assetType: 'prop', status: 'todo' } })
    const a2 = await payload.create({ collection: 'assets', data: { project: p2.id, name: 'Barrel', assetType: 'prop', status: 'todo' } })
    const tag = await payload.create({ collection: 'tags', data: { name: 'hero-prop', scope: 'global' } })

    await payload.create({
      collection: 'tag-overrides',
      data: {
        tag: tag.id,
        target: { relationTo: 'assets', value: a1.id },
        targetKey: `assets:${a1.id}`,
        action: 'add',
        at: '2026-01-01T00:00:00.000Z',
      },
    })
    const localOv = await payload.create({
      collection: 'tag-overrides',
      data: {
        tag: tag.id,
        target: { relationTo: 'assets', value: a2.id },
        targetKey: `assets:${a2.id}`,
        action: 'remove',
        at: '2026-01-02T00:00:00.000Z',
      },
    })

    const incoming = await exportProjectLedger(payload, Number(p1.id))
    const local = await exportProjectLedger(payload, Number(p2.id))
    const diff = diffLedgers(local, incoming)
    expect(diff.additions.tagOverrides).toBe(0)
    expect(diff.updates.tagOverrides).toBe(1)
    expect(diff.conflicts.some((c) => c.kind === 'tag-override')).toBe(true)

    const kept = await applyLedgerImport(payload, Number(p2.id), incoming, { strategy: 'keep-local' })
    expect(kept.appliedTagOverrides).toBe(0)
    expect(kept.conflictsSkipped).toBe(1)
    expect((await payload.findByID({ collection: 'tag-overrides', id: localOv.id })).action).toBe('remove')

    const overwritten = await applyLedgerImport(payload, Number(p2.id), incoming, { strategy: 'prefer-incoming' })
    expect(overwritten.appliedTagOverrides).toBe(1)
    expect((await payload.findByID({ collection: 'tag-overrides', id: localOv.id })).action).toBe('add')
  })

  it('recovers when committing over corrupt JSON on refs/heads/gamegrid-state and commits from linked worktree', async () => {
    const wtBase = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-ledger-wt-'))
    try {
      const mainRepo = path.join(wtBase, 'main-repo')
      const wtDir = path.join(wtBase, 'wt-outside')
      fs.mkdirSync(mainRepo, { recursive: true })
      fs.mkdirSync(wtDir, { recursive: true })
      await git.init({ fs, dir: mainRepo, defaultBranch: 'main' })
      fs.writeFileSync(path.join(mainRepo, 'a.txt'), 'hi\n', 'utf8')
      await git.add({ fs, dir: mainRepo, filepath: 'a.txt' })
      const baseOid = await git.commit({
        fs,
        dir: mainRepo,
        message: 'init',
        author: { name: 'Tester', email: 'test@example.com', timestamp: 1700000000, timezoneOffset: 0 },
      })

      // Construct linked worktree metadata under main-repo/.git/worktrees/wt-outside
      const wtGitDir = path.join(mainRepo, '.git', 'worktrees', 'wt-outside')
      fs.mkdirSync(wtGitDir, { recursive: true })
      fs.writeFileSync(path.join(wtGitDir, 'HEAD'), `${baseOid}\n`, 'utf8')
      fs.writeFileSync(path.join(wtGitDir, 'commondir'), '../..\n', 'utf8')
      fs.writeFileSync(path.join(wtGitDir, 'gitdir'), `${path.join(wtDir, '.git').replace(/\\/g, '/')}\n`, 'utf8')
      fs.writeFileSync(path.join(wtDir, '.git'), `gitdir: ${wtGitDir.replace(/\\/g, '/')}\n`, 'utf8')

      const mainSource: FolderSource = { id: 'main-src', name: 'Main', mappings: { [currentOs()]: mainRepo }, caseSensitive: 'auto', ignore: [] }
      const mainHandle = gitLedgerHandle(mainSource)

      // Seed a corrupt commit on refs/heads/gamegrid-state
      const badBlob = await git.writeBlob({ fs, dir: mainRepo, blob: new TextEncoder().encode('{corrupt json') })
      const badTree = await git.writeTree({
        fs,
        dir: mainRepo,
        tree: [{ mode: '100644', path: 'ledger.json', oid: badBlob, type: 'blob' }],
      })
      const badCommit = await git.writeCommit({
        fs,
        dir: mainRepo,
        commit: {
          message: 'corrupt',
          tree: badTree,
          parent: [],
          author: { name: 'Tester', email: 'test@example.com', timestamp: 1700000001, timezoneOffset: 0 },
          committer: { name: 'Tester', email: 'test@example.com', timestamp: 1700000001, timezoneOffset: 0 },
        },
      })
      await git.writeRef({ fs, dir: mainRepo, ref: LEDGER_REF, value: badCommit, force: true })

      const p = await payload.create({ collection: 'projects', data: { name: 'RecoverWorktree' } })
      const validLedger = await exportProjectLedger(payload, Number(p.id))
      const validFiles = ledgerToFileTree(validLedger)

      // 1. Overwriting corrupt commit via commitGitLedger should succeed
      const recovered = await commitGitLedger({
        fs: mainHandle.fs as PromiseFsClient,
        dir: mainRepo,
        gitdir: path.join(mainRepo, '.git'),
        files: validFiles,
      })
      expect(recovered.changed).toBe(true)

      // 2. Linked worktree outside root with handleFor(..., { allowLedgerWrites: true }) commits cleanly
      const wtSource: FolderSource = { id: 'wt-src', name: 'WT', mappings: { [currentOs()]: wtDir }, caseSensitive: 'auto', ignore: [] }
      const repos = await detectRepos(gitHandle(wtSource))
      expect(repos).toHaveLength(1)
      const loc = repos[0]!
      expect(loc.outsideRoot).toBe(true)

      const checked = await handleFor(gitLedgerHandle(wtSource), loc, { allowLedgerWrites: true })
      expect('refused' in checked).toBe(false)
      if ('refused' in checked) throw new Error(`Refused: ${checked.refused}`)
      const wtCommitHandle = checked
      const wtLedger = { ...validLedger, projectName: 'FromWorktree' }
      const wtRes = await commitGitLedger({
        fs: wtCommitHandle.fs as PromiseFsClient,
        dir: loc.workDir,
        gitdir: loc.commondir,
        files: ledgerToFileTree(wtLedger),
      })
      expect(wtRes.changed).toBe(true)

      const readBack = await readGitLedger({
        fs: wtCommitHandle.fs as PromiseFsClient,
        dir: loc.workDir,
        gitdir: loc.commondir,
      })
      expect(readBack.ledger?.projectName).toBe('FromWorktree')
    } finally {
      fs.rmSync(wtBase, { recursive: true, force: true })
    }
  })

  it('exercises createTeamLedger directly through an in-memory Git adapter', async () => {
    const project = await payload.create({ collection: 'projects', data: { name: 'ModuleTest' } })
    const stored: { oid: string; files: Record<string, string>; ledger?: ReturnType<typeof parseLedgerFromFileTree> }[] = []
    let repoAvailable = true
    const memGit: LedgerGitAdapter = {
      async listProjectRepos() {
        return repoAvailable ? [{ sourceId: 's1', sourceName: 'MemRepo', repoPath: '(root)' }] : []
      },
      async readLedger() {
        const top = stored[stored.length - 1]
        if (!top) return { ok: true, exists: false }
        return { ok: true, exists: true, oid: top.oid, ledger: top.ledger }
      },
      async commitLedger(_repo, files) {
        const oid = `oid-${stored.length + 1}`
        stored.push({ oid, files, ledger: parseLedgerFromFileTree(files) })
        return { ok: true, oid, changed: true }
      },
    }

    const ledger = createTeamLedger({ payload, git: memGit })

    const badJson = await ledger.previewJsonImport(Number(project.id), { bogus: true })
    expect(badJson).toMatchObject({ ok: false, code: 'invalid-input' })

    const missingBranch = await ledger.previewGitPull(Number(project.id))
    expect(missingBranch).toMatchObject({ ok: false, code: 'no-ledger-branch' })

    const exported = await ledger.exportJson(Number(project.id))
    expect(exported.ok).toBe(true)
    if (exported.ok) expect(exported.fileName).toBe('gamegrid-ledger-moduletest.json')

    const committed = await ledger.commitToGit(Number(project.id), 's1')
    expect(committed).toMatchObject({ ok: true, oid: 'oid-1', changed: true })

    const status = await ledger.inspectStatus(Number(project.id))
    expect(status.ok).toBe(true)
    if (status.ok) expect(status.repos[0]).toMatchObject({ sourceId: 's1', hasLedgerBranch: true, oid: 'oid-1' })

    const preview = await ledger.previewGitPull(Number(project.id), 's1')
    expect(preview).toMatchObject({ ok: true, oid: 'oid-1' })

    const applied = await ledger.applyGitPull(Number(project.id), { sourceId: 's1', strategy: 'keep-local', profileId: null })
    expect(applied).toMatchObject({ ok: true, oid: 'oid-1' })

    repoAvailable = false
    const noRepo = await ledger.commitToGit(Number(project.id))
    expect(noRepo).toMatchObject({ ok: false, code: 'no-repo' })
  })
})
