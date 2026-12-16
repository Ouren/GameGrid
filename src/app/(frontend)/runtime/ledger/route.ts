import type { PromiseFsClient } from 'isomorphic-git'
import { z } from 'zod'

import { getRequestProject } from '@/components/app/workspaceContext'
import { commitGitLedger, detectRepos, gitHandle, gitLedgerHandle, readGitLedger } from '@/git'
import { handleFor } from '@/git/handle'
import type { RepoLocation } from '@/git/types'
import { getAppPayload } from '@/lib/getAppPayload'
import { toStorageSource } from '@/model/folderSources'
import {
  applyLedgerImport,
  canonicalJson,
  diffLedgers,
  exportProjectLedger,
  ledgerToFileTree,
  type GameGridLedger,
} from '@/model/ledger'
import type { GitRepoLedgerStatus, LedgerCounts } from '@/model/ledgerTypes'
import { readProfileCookie } from '@/profiles'
import { assertSameOrigin } from '@/runtime/http'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' } as const

function countsOf(l: GameGridLedger): LedgerCounts {
  return {
    assets: l.assets.length,
    versions: l.versions.length,
    notes: l.notes.length,
    waivers: l.waivers.length,
    tagOverrides: l.tagOverrides.length,
  }
}

async function resolveProjectAndRepos(
  payload: Awaited<ReturnType<typeof getAppPayload>>,
  requestedProjectId?: number,
): Promise<{
  project: { id: number; name: string }
  repos: {
    sourceDoc: Parameters<typeof toStorageSource>[0]
    sourceId: string
    sourceName: string
    loc: RepoLocation
  }[]
}> {
  const project =
    requestedProjectId && Number.isSafeInteger(requestedProjectId) && requestedProjectId > 0
      ? await payload
          .findByID({ collection: 'projects', id: requestedProjectId, depth: 0, select: { name: true } })
          .then((d) => ({ id: Number(d.id), name: String(d.name ?? `Project ${d.id}`) }))
          .catch(() => getRequestProject(payload))
      : await getRequestProject(payload)

  const sourcesRes = await payload.find({
    collection: 'folder-sources',
    where: { project: { equals: project.id } },
    limit: 50,
    pagination: false,
    depth: 0,
  })

  const repos: {
    sourceDoc: Parameters<typeof toStorageSource>[0]
    sourceId: string
    sourceName: string
    loc: RepoLocation
  }[] = []

  for (const doc of sourcesRes.docs) {
    try {
      const storageSrc = toStorageSource(doc as unknown as Parameters<typeof toStorageSource>[0])
      const found = await detectRepos(gitHandle(storageSrc))
      for (const loc of found) {
        if (loc.linkRefused || !loc.commondir) continue
        repos.push({
          sourceDoc: doc as unknown as Parameters<typeof toStorageSource>[0],
          sourceId: String(doc.id),
          sourceName: String(doc.name ?? `Source ${doc.id}`),
          loc,
        })
      }
    } catch {
      // Ignore unmounted or unreadable sources
    }
  }

  return { project, repos }
}

/** GET /runtime/ledger : return current ledger counts & git `gamegrid-state` status, or download JSON with `?download=1`. */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url)
    const rawPid = url.searchParams.get('projectId')
    const pid = rawPid && /^\d{1,15}$/.test(rawPid) ? Number(rawPid) : undefined

    const payload = await getAppPayload()
    const { project, repos } = await resolveProjectAndRepos(payload, pid)
    const localLedger = await exportProjectLedger(payload, project.id)

    if (url.searchParams.get('download') === '1') {
      const slug = project.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'project'
      return new Response(`${canonicalJson(localLedger)}\n`, {
        status: 200,
        headers: {
          ...NO_STORE,
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="gamegrid-ledger-${slug}.json"`,
        },
      })
    }

    const repoStatuses: GitRepoLedgerStatus[] = []
    for (const r of repos) {
      const storageSrc = toStorageSource(r.sourceDoc)
      const checked = await handleFor(gitHandle(storageSrc), r.loc)
      if ('refused' in checked) continue
      const read = await readGitLedger({
        fs: checked.fs as PromiseFsClient,
        dir: r.loc.workDir,
        gitdir: r.loc.commondir,
      }).catch(() => ({ exists: false as const, oid: undefined, files: {}, ledger: undefined }))
      repoStatuses.push({
        sourceId: r.sourceId,
        sourceName: r.sourceName,
        repoPath: r.loc.rootRelPath || '(root)',
        hasLedgerBranch: read.exists,
        ...(read.oid ? { oid: read.oid } : {}),
        ...(read.ledger ? { remoteCounts: countsOf(read.ledger) } : {}),
      })
    }

    return Response.json(
      {
        project,
        localCounts: countsOf(localLedger),
        repos: repoStatuses,
      },
      { status: 200, headers: NO_STORE },
    )
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : 'Could not inspect team ledger.' },
      { status: 500, headers: NO_STORE },
    )
  }
}

const postSchema = z.object({
  action: z.enum(['commit-git', 'pull-git-preview', 'pull-git-apply', 'preview-json', 'apply-json']),
  projectId: z.number().int().positive().optional(),
  sourceId: z.string().max(64).optional(),
  strategy: z.enum(['keep-local', 'prefer-incoming']).optional(),
  ledger: z.unknown().optional(),
})

/** POST /runtime/ledger : commit, diff, or import a team production ledger snapshot. */
export async function POST(req: Request) {
  const denied = assertSameOrigin(req)
  if (denied) return denied

  let body: z.infer<typeof postSchema>
  try {
    const raw = (await req.json()) as unknown
    const parsed = postSchema.safeParse(raw)
    if (!parsed.success) {
      return Response.json({ error: 'Invalid ledger request payload.' }, { status: 400, headers: NO_STORE })
    }
    body = parsed.data
  } catch {
    return Response.json({ error: 'Invalid JSON request body.' }, { status: 400, headers: NO_STORE })
  }

  try {
    const payload = await getAppPayload()
    const { project, repos } = await resolveProjectAndRepos(payload, body.projectId)
    const rawCookie = readProfileCookie(req)
    const profileId = rawCookie && /^\d{1,15}$/.test(rawCookie) ? Number(rawCookie) : null

    if (body.action === 'preview-json') {
      const local = await exportProjectLedger(payload, project.id)
      const incoming = (await import('@/model/ledger')).gameGridLedgerSchema.parse(body.ledger)
      const diff = diffLedgers(local, incoming)
      return Response.json({ ok: true, diff }, { status: 200, headers: NO_STORE })
    }

    if (body.action === 'apply-json') {
      const applied = await applyLedgerImport(payload, project.id, body.ledger, {
        strategy: body.strategy ?? 'keep-local',
        profileId,
      })
      return Response.json({ ok: true, applied }, { status: 200, headers: NO_STORE })
    }

    const repo = (body.sourceId ? repos.find((r) => r.sourceId === body.sourceId) : repos[0]) ?? null
    if (!repo) {
      return Response.json({ error: 'No mounted Git repository found in this project.' }, { status: 400, headers: NO_STORE })
    }

    const storageSrc = toStorageSource(repo.sourceDoc)

    if (body.action === 'commit-git') {
      const baseHandle = gitLedgerHandle(storageSrc)
      const checked = await handleFor(baseHandle, repo.loc)
      if ('refused' in checked) {
        return Response.json({ error: `Git repository unavailable (${checked.refused}).` }, { status: 400, headers: NO_STORE })
      }
      // Note: handleFor returns a new read-only handle when outsideRoot=true; for mounted repos inside root, baseHandle is used.
      const ledgerHandle = repo.loc.outsideRoot ? gitLedgerHandle(storageSrc) : checked
      const local = await exportProjectLedger(payload, project.id)
      const files = ledgerToFileTree(local)
      const res = await commitGitLedger({
        fs: ledgerHandle.fs as PromiseFsClient,
        dir: repo.loc.workDir,
        gitdir: repo.loc.commondir,
        files,
      })
      return Response.json({ ok: true, oid: res.oid, changed: res.changed, counts: countsOf(local) }, { status: 200, headers: NO_STORE })
    }

    const readHandle = await handleFor(gitHandle(storageSrc), repo.loc)
    if ('refused' in readHandle) {
      return Response.json({ error: `Git repository unavailable (${readHandle.refused}).` }, { status: 400, headers: NO_STORE })
    }
    const remote = await readGitLedger({
      fs: readHandle.fs as PromiseFsClient,
      dir: repo.loc.workDir,
      gitdir: repo.loc.commondir,
    })
    if (!remote.exists || !remote.ledger) {
      return Response.json({ error: 'No gamegrid-state ledger branch found in this Git repository yet.' }, { status: 404, headers: NO_STORE })
    }

    if (body.action === 'pull-git-preview') {
      const local = await exportProjectLedger(payload, project.id)
      const diff = diffLedgers(local, remote.ledger)
      return Response.json({ ok: true, oid: remote.oid, diff, remoteCounts: countsOf(remote.ledger) }, { status: 200, headers: NO_STORE })
    }

    const applied = await applyLedgerImport(payload, project.id, remote.ledger, {
      strategy: body.strategy ?? 'keep-local',
      profileId,
    })
    return Response.json({ ok: true, oid: remote.oid, applied }, { status: 200, headers: NO_STORE })
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : 'Ledger operation failed.' },
      { status: 400, headers: NO_STORE },
    )
  }
}
