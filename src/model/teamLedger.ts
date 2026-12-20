/**
 * Deep Team Production Ledger module: owns Project resolution, Folder Source Git-repo discovery,
 * write-capability guards, deterministic JSON export, diff previews, and atomic imports behind
 * one small typed interface. Production uses the real `isomorphic-git` adapter; tests inject an
 * in-memory `LedgerGitAdapter`. Server only.
 */
import type { PromiseFsClient } from 'isomorphic-git'
import type { Payload } from 'payload'
import { ZodError } from 'zod'

import { getRequestProject } from '@/components/app/workspaceContext'
import { commitGitLedger, detectRepos, gitHandle, gitLedgerHandle, readGitLedger } from '@/git'
import { handleFor } from '@/git/handle'
import type { RepoLocation } from '@/git/types'
import { toStorageSource } from '@/model/folderSources'
import {
  applyLedgerImport,
  canonicalJson,
  diffLedgers,
  exportProjectLedger,
  gameGridLedgerSchema,
  ledgerToFileTree,
  type GameGridLedger,
} from '@/model/ledger'
import type {
  GitRepoLedgerStatus,
  LedgerApplySummary,
  LedgerCounts,
  LedgerDiffSummary,
} from '@/model/ledgerTypes'

export type LedgerErrorCode =
  | 'invalid-input'
  | 'no-repo'
  | 'repo-unavailable'
  | 'no-ledger-branch'
  | 'internal'

export type LedgerResult<T> =
  | ({ ok: true } & T)
  | { ok: false; code: LedgerErrorCode; error: string }

export interface LedgerProjectRef {
  id: number
  name: string
}

export interface LedgerGitRepoRef {
  sourceId: string
  sourceName: string
  repoPath: string
  /** Opaque adapter payload (storage source doc + location for the real Git adapter). */
  sourceDoc?: Parameters<typeof toStorageSource>[0]
  loc?: RepoLocation
}

export type LedgerGitReadResult =
  | { ok: true; exists: boolean; oid?: string; ledger?: GameGridLedger }
  | { ok: false; reason: string }

export type LedgerGitCommitResult =
  | { ok: true; oid: string; changed: boolean }
  | { ok: false; reason: string }

export interface LedgerGitAdapter {
  listProjectRepos(payload: Payload, projectId: number): Promise<LedgerGitRepoRef[]>
  readLedger(repo: LedgerGitRepoRef): Promise<LedgerGitReadResult>
  commitLedger(repo: LedgerGitRepoRef, files: Record<string, string>): Promise<LedgerGitCommitResult>
}

export interface TeamLedgerDeps {
  payload: Payload
  git?: LedgerGitAdapter
}

export type LedgerStrategy = 'keep-local' | 'prefer-incoming'

const countsOf = (l: GameGridLedger): LedgerCounts => ({
  assets: l.assets.length,
  versions: l.versions.length,
  notes: l.notes.length,
  waivers: l.waivers.length,
  tagOverrides: l.tagOverrides.length,
})

const slugOf = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'project'

const fail = <T>(code: LedgerErrorCode, error: string): LedgerResult<T> => ({ ok: false, code, error })

/** Production Git adapter backed by `isomorphic-git` and GameGrid's storage/write-guard handles. */
export function createRealLedgerGitAdapter(): LedgerGitAdapter {
  return {
    async listProjectRepos(payload, projectId) {
      const sourcesRes = await payload.find({
        collection: 'folder-sources',
        where: { project: { equals: projectId } },
        limit: 50,
        pagination: false,
        depth: 0,
      })
      const repos: LedgerGitRepoRef[] = []
      for (const doc of sourcesRes.docs) {
        try {
          const storageDoc = doc as unknown as Parameters<typeof toStorageSource>[0]
          const found = await detectRepos(gitHandle(toStorageSource(storageDoc)))
          for (const loc of found) {
            if (loc.linkRefused || !loc.commondir) continue
            repos.push({
              sourceId: String(doc.id),
              sourceName: String(doc.name ?? `Source ${doc.id}`),
              repoPath: loc.rootRelPath || '(root)',
              sourceDoc: storageDoc,
              loc,
            })
          }
        } catch {
          // Ignore unmounted or unreadable sources
        }
      }
      return repos
    },

    async readLedger(repo) {
      if (!repo.sourceDoc || !repo.loc || !repo.loc.commondir) {
        return { ok: false, reason: 'missing-location' }
      }
      const checked = await handleFor(gitHandle(toStorageSource(repo.sourceDoc)), repo.loc)
      if ('refused' in checked) return { ok: false, reason: String(checked.refused) }
      const read = await readGitLedger({
        fs: checked.fs as PromiseFsClient,
        dir: repo.loc.workDir,
        gitdir: repo.loc.commondir,
      })
      return {
        ok: true,
        exists: read.exists,
        ...(read.oid ? { oid: read.oid } : {}),
        ...(read.ledger ? { ledger: read.ledger } : {}),
      }
    },

    async commitLedger(repo, files) {
      if (!repo.sourceDoc || !repo.loc || !repo.loc.commondir) {
        return { ok: false, reason: 'missing-location' }
      }
      const checked = await handleFor(gitLedgerHandle(toStorageSource(repo.sourceDoc)), repo.loc, {
        allowLedgerWrites: true,
      })
      if ('refused' in checked) return { ok: false, reason: String(checked.refused) }
      const res = await commitGitLedger({
        fs: checked.fs as PromiseFsClient,
        dir: repo.loc.workDir,
        gitdir: repo.loc.commondir,
        files,
      })
      return { ok: true, oid: res.oid, changed: res.changed }
    },
  }
}

async function resolveProject(payload: Payload, requestedProjectId?: number): Promise<LedgerProjectRef> {
  if (requestedProjectId && Number.isSafeInteger(requestedProjectId) && requestedProjectId > 0) {
    try {
      const doc = await payload.findByID({
        collection: 'projects',
        id: requestedProjectId,
        depth: 0,
        select: { name: true },
      })
      return { id: Number(doc.id), name: String(doc.name ?? `Project ${doc.id}`) }
    } catch {
      // Fall through to active workspace project
    }
  }
  return getRequestProject(payload)
}

function pickRepo(repos: readonly LedgerGitRepoRef[], sourceId?: string): LedgerGitRepoRef | null {
  if (sourceId) return repos.find((r) => r.sourceId === sourceId) ?? null
  return repos[0] ?? null
}

/** Creates a Team Ledger module instance wired to `payload` and the injected Git adapter. */
export function createTeamLedger({ payload, git = createRealLedgerGitAdapter() }: TeamLedgerDeps) {
  return {
    async inspectStatus(
      requestedProjectId?: number,
    ): Promise<LedgerResult<{ project: LedgerProjectRef; localCounts: LedgerCounts; repos: GitRepoLedgerStatus[] }>> {
      try {
        const project = await resolveProject(payload, requestedProjectId)
        const [localLedger, foundRepos] = await Promise.all([
          exportProjectLedger(payload, project.id),
          git.listProjectRepos(payload, project.id),
        ])
        const repos: GitRepoLedgerStatus[] = []
        for (const r of foundRepos) {
          const read = await git.readLedger(r).catch(() => null)
          if (!read || !read.ok) continue
          repos.push({
            sourceId: r.sourceId,
            sourceName: r.sourceName,
            repoPath: r.repoPath,
            hasLedgerBranch: read.exists,
            ...(read.oid ? { oid: read.oid } : {}),
            ...(read.ledger ? { remoteCounts: countsOf(read.ledger) } : {}),
          })
        }
        return { ok: true, project, localCounts: countsOf(localLedger), repos }
      } catch {
        return fail('internal', 'Could not inspect team ledger.')
      }
    },

    async exportJson(
      requestedProjectId?: number,
    ): Promise<LedgerResult<{ project: LedgerProjectRef; json: string; fileName: string }>> {
      try {
        const project = await resolveProject(payload, requestedProjectId)
        const localLedger = await exportProjectLedger(payload, project.id)
        return {
          ok: true,
          project,
          json: `${canonicalJson(localLedger)}\n`,
          fileName: `gamegrid-ledger-${slugOf(project.name)}.json`,
        }
      } catch {
        return fail('internal', 'Could not export team ledger.')
      }
    },

    async previewJsonImport(
      requestedProjectId: number | undefined,
      rawLedger: unknown,
    ): Promise<LedgerResult<{ diff: LedgerDiffSummary }>> {
      let incoming: GameGridLedger
      try {
        incoming = gameGridLedgerSchema.parse(rawLedger)
      } catch (err) {
        return fail('invalid-input', err instanceof ZodError ? 'Invalid ledger JSON format.' : 'Invalid ledger data.')
      }
      try {
        const project = await resolveProject(payload, requestedProjectId)
        const local = await exportProjectLedger(payload, project.id)
        return { ok: true, diff: diffLedgers(local, incoming) }
      } catch {
        return fail('internal', 'Could not preview ledger import.')
      }
    },

    async applyJsonImport(
      requestedProjectId: number | undefined,
      rawLedger: unknown,
      opts: { strategy: LedgerStrategy; profileId: number | null },
    ): Promise<LedgerResult<{ applied: LedgerApplySummary }>> {
      try {
        gameGridLedgerSchema.parse(rawLedger)
      } catch {
        return fail('invalid-input', 'Invalid ledger JSON format.')
      }
      try {
        const project = await resolveProject(payload, requestedProjectId)
        const applied = await applyLedgerImport(payload, project.id, rawLedger, opts)
        return { ok: true, applied }
      } catch {
        return fail('internal', 'Could not apply ledger import.')
      }
    },

    async commitToGit(
      requestedProjectId: number | undefined,
      sourceId?: string,
    ): Promise<LedgerResult<{ oid: string; changed: boolean; counts: LedgerCounts }>> {
      try {
        const project = await resolveProject(payload, requestedProjectId)
        const repos = await git.listProjectRepos(payload, project.id)
        const repo = pickRepo(repos, sourceId)
        if (!repo) return fail('no-repo', 'No mounted Git repository found in this project.')
        const local = await exportProjectLedger(payload, project.id)
        const files = ledgerToFileTree(local)
        const res = await git.commitLedger(repo, files)
        if (!res.ok) return fail('repo-unavailable', `Git repository unavailable (${res.reason}).`)
        return { ok: true, oid: res.oid, changed: res.changed, counts: countsOf(local) }
      } catch {
        return fail('internal', 'Could not commit ledger to Git.')
      }
    },

    async previewGitPull(
      requestedProjectId: number | undefined,
      sourceId?: string,
    ): Promise<LedgerResult<{ oid?: string; diff: LedgerDiffSummary; remoteCounts: LedgerCounts }>> {
      try {
        const project = await resolveProject(payload, requestedProjectId)
        const repos = await git.listProjectRepos(payload, project.id)
        const repo = pickRepo(repos, sourceId)
        if (!repo) return fail('no-repo', 'No mounted Git repository found in this project.')
        const remote = await git.readLedger(repo)
        if (!remote.ok) return fail('repo-unavailable', `Git repository unavailable (${remote.reason}).`)
        if (!remote.exists || !remote.ledger) {
          return fail('no-ledger-branch', 'No gamegrid-state ledger branch found in this Git repository yet.')
        }
        const local = await exportProjectLedger(payload, project.id)
        return {
          ok: true,
          ...(remote.oid ? { oid: remote.oid } : {}),
          diff: diffLedgers(local, remote.ledger),
          remoteCounts: countsOf(remote.ledger),
        }
      } catch {
        return fail('internal', 'Could not preview ledger from Git.')
      }
    },

    async applyGitPull(
      requestedProjectId: number | undefined,
      opts: { sourceId?: string; strategy: LedgerStrategy; profileId: number | null },
    ): Promise<LedgerResult<{ oid?: string; applied: LedgerApplySummary }>> {
      try {
        const project = await resolveProject(payload, requestedProjectId)
        const repos = await git.listProjectRepos(payload, project.id)
        const repo = pickRepo(repos, opts.sourceId)
        if (!repo) return fail('no-repo', 'No mounted Git repository found in this project.')
        const remote = await git.readLedger(repo)
        if (!remote.ok) return fail('repo-unavailable', `Git repository unavailable (${remote.reason}).`)
        if (!remote.exists || !remote.ledger) {
          return fail('no-ledger-branch', 'No gamegrid-state ledger branch found in this Git repository yet.')
        }
        const applied = await applyLedgerImport(payload, project.id, remote.ledger, {
          strategy: opts.strategy,
          profileId: opts.profileId,
        })
        return { ok: true, ...(remote.oid ? { oid: remote.oid } : {}), applied }
      } catch {
        return fail('internal', 'Could not apply ledger from Git.')
      }
    },
  }
}

export type TeamLedger = ReturnType<typeof createTeamLedger>
