/**
 * Scoped, audited, reversible write handlers for MCP Phase 2 (`/agent/v1/*` POST routes).
 * Always opt-in behind `isAgentWritesEnabled()`. Never overwrites existing user overrides,
 * never modifies files on disk, never writes code files, and records an undoable audit entry.
 */
import type { Payload } from 'payload'

import { listAudits } from '@/audits/list'
import { loadRun } from '@/audits/run'
import { evaluateProjectBuildGate, formatBuildGateMarkdown } from '@/model/buildGate'
import { normalizeTagName, targetKeyOf } from '@/model/tags'
import { buildVersionsWhere } from '@/model/versionQuery'
import {
  appendAgentAuditEntry,
  getAgentAuditEntry,
  listAgentAuditEntries,
  markAgentAuditUndone,
} from '@/storage/agentAuditLog'

import { parsePositiveInt } from './sanitize'

export interface AgentWriteOutcome {
  status: number
  body: unknown
}

const VALID_TAG_TARGETS = new Set(['files', 'assets', 'versions'] as const)
type TagTargetType = 'files' | 'assets' | 'versions'

function cleanText(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\u202a-\u202e\u2066-\u2069\u200e\u200f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
}

export function agentListActions(limit = 50, userDataDir?: string): AgentWriteOutcome {
  return { status: 200, body: { actions: listAgentAuditEntries(limit, userDataDir) } }
}

/**
 * Adds a non-overwriting manual tag override onto a file, asset, or version.
 * Refuses code files and leaves any existing override untouched.
 */
export async function agentAddTag(
  payload: Payload,
  input: Record<string, unknown>,
  userDataDir?: string,
): Promise<AgentWriteOutcome> {
  const targetType = String(input.targetType ?? '') as TagTargetType
  if (!VALID_TAG_TARGETS.has(targetType)) {
    return { status: 400, body: { error: 'targetType must be files, assets, or versions' } }
  }
  const targetId = parsePositiveInt(String(input.targetId ?? ''))
  if (targetId === null) {
    return { status: 400, body: { error: 'targetId must be a positive integer' } }
  }
  const tagName = normalizeTagName(cleanText(input.tag, 64))
  if (!tagName) {
    return { status: 400, body: { error: 'tag is required' } }
  }
  const reason = cleanText(input.reason ?? 'Added by local agent', 200)
  const dryRun = input.dryRun === true

  const targetDoc = await payload
    .findByID({ collection: targetType, id: targetId, depth: 0 })
    .catch(() => null)
  if (!targetDoc) {
    return { status: 404, body: { error: `${targetType} target not found` } }
  }
  if (targetType === 'files' && (targetDoc as { class?: string }).class === 'code') {
    return { status: 403, body: { error: 'code files cannot be tagged by agents' } }
  }

  let tagDoc = (
    await payload.find({ collection: 'tags', where: { name: { equals: tagName } }, limit: 1, depth: 0 })
  ).docs[0]
  const targetKey = targetKeyOf({ relationTo: targetType, value: targetId })
  const existing = tagDoc
    ? (
        await payload.find({
          collection: 'tag-overrides',
          where: { and: [{ tag: { equals: tagDoc.id } }, { targetKey: { equals: targetKey } }] },
          limit: 1,
          depth: 0,
        })
      ).docs[0]
    : undefined

  if (dryRun) {
    return {
      status: 200,
      body: {
        dryRun: true,
        wouldCreate: !existing,
        alreadyPresent: Boolean(existing),
        existingAction: existing?.action ?? null,
        tag: tagName,
        targetType,
        targetId,
      },
    }
  }

  if (existing) {
    return {
      status: 200,
      body: {
        created: false,
        alreadyPresent: true,
        existingAction: existing.action,
        tag: tagName,
        targetType,
        targetId,
      },
    }
  }

  if (!tagDoc) {
    tagDoc = await payload.create({
      collection: 'tags',
      data: { name: tagName, scope: 'global' },
      depth: 0,
    })
  }

  const created = await payload.create({
    collection: 'tag-overrides',
    data: {
      tag: tagDoc.id,
      target: { relationTo: targetType, value: targetId },
      targetKey,
      action: 'add',
      reason,
      at: new Date().toISOString(),
    },
    depth: 0,
  })

  const audit = appendAgentAuditEntry(
    {
      action: 'add-tag',
      summary: `Added tag "${tagName}" to ${targetType}:${targetId}`,
      params: { targetType, targetId, tag: tagName, reason },
      undoData: { overrideId: Number(created.id) },
    },
    userDataDir,
  )

  return {
    status: 201,
    body: {
      created: true,
      alreadyPresent: false,
      overrideId: Number(created.id),
      tag: tagName,
      targetType,
      targetId,
      actionId: audit.id,
    },
  }
}

/**
 * Assembles a manual Review Queue (`playlists`) from explicit `versionIds` or from the latest
 * versions linked to recent audit findings (`fromAuditFailures: true`).
 */
export async function agentCreateReviewQueue(
  payload: Payload,
  input: Record<string, unknown>,
  userDataDir?: string,
): Promise<AgentWriteOutcome> {
  const rawProjectId = parsePositiveInt(String(input.projectId ?? ''))
  if (rawProjectId === null) {
    return { status: 400, body: { error: 'projectId must be a positive integer' } }
  }
  const project = await payload.findByID({ collection: 'projects', id: rawProjectId, depth: 0 }).catch(() => null)
  if (!project) return { status: 404, body: { error: 'project not found' } }

  const name = cleanText(input.name ?? 'Agent review queue', 120)
  if (!name) return { status: 400, body: { error: 'name is required' } }
  const dryRun = input.dryRun === true

  let versionIds: number[] = []
  if (Array.isArray(input.versionIds)) {
    versionIds = [
      ...new Set(
        input.versionIds
          .map((v) => parsePositiveInt(String(v)))
          .filter((n): n is number => n !== null),
      ),
    ].slice(0, 100)
  }

  if (input.fromAuditFailures === true && versionIds.length === 0) {
    const audits = await listAudits(payload, rawProjectId)
    const runIds = audits
      .filter((a) => a.lastRun?.status === 'done')
      .map((a) => a.lastRun!.id)
    const flaggedFileIds = new Set<number>()
    for (const runId of runIds.slice(0, 20)) {
      if (flaggedFileIds.size >= 200) break
      let loaded: Awaited<ReturnType<typeof loadRun>>
      try {
        loaded = await loadRun(payload, runId)
      } catch {
        continue
      }
      for (const f of loaded.findings) {
        const fid = parsePositiveInt(String(f.fileId ?? ''))
        if ((f.severity === 'error' || f.severity === 'warning') && f.state !== 'fixed' && fid !== null) {
          flaggedFileIds.add(fid)
        }
        if (flaggedFileIds.size >= 200) break
      }
    }
    if (flaggedFileIds.size > 0) {
      const builtProjectVersions = await buildVersionsWhere(payload, { projectId: rawProjectId })
      if (!builtProjectVersions.empty && builtProjectVersions.where) {
        const vers = await payload.find({
          collection: 'versions',
          where: builtProjectVersions.where,
          sort: '-id',
          limit: 200,
          depth: 0,
        })
        for (const v of vers.docs) {
          const fids = ((v.files ?? []) as unknown[]).map((f) =>
            Number(f && typeof f === 'object' ? (f as { id: number }).id : f),
          )
          if (fids.some((fid) => flaggedFileIds.has(fid))) {
            versionIds.push(Number(v.id))
            if (versionIds.length >= 100) break
          }
        }
      }
    }
  }

  if (versionIds.length === 0) {
    return { status: 400, body: { error: 'no eligible versionIds found for review queue' } }
  }

  // Keep only versions that belong to this project.
  const builtOwned = await buildVersionsWhere(payload, { projectId: rawProjectId, versionIds })
  if (builtOwned.empty || !builtOwned.where) {
    return { status: 400, body: { error: 'none of the provided versionIds belong to this project' } }
  }
  const validVersions = await payload.find({
    collection: 'versions',
    where: builtOwned.where,
    limit: 100,
    pagination: false,
    depth: 0,
    select: {},
  })
  const keptIds = validVersions.docs.map((v) => Number(v.id))
  if (!keptIds.length) {
    return { status: 400, body: { error: 'none of the provided versionIds belong to this project' } }
  }

  if (dryRun) {
    return {
      status: 200,
      body: {
        dryRun: true,
        wouldCreate: true,
        projectId: rawProjectId,
        name,
        versionCount: keptIds.length,
        versionIds: keptIds,
      },
    }
  }

  const created = await payload.create({
    collection: 'playlists',
    data: {
      project: rawProjectId,
      name,
      kind: 'manual',
      versionIds: keptIds,
    } as never,
    depth: 0,
  })

  const audit = appendAgentAuditEntry(
    {
      action: 'create-review-queue',
      summary: `Created review queue "${name}" with ${keptIds.length} version(s)`,
      params: { projectId: rawProjectId, name, versionIds: keptIds },
      undoData: { playlistId: Number(created.id) },
    },
    userDataDir,
  )

  return {
    status: 201,
    body: {
      created: true,
      playlistId: Number(created.id),
      name,
      versionCount: keptIds.length,
      versionIds: keptIds,
      actionId: audit.id,
    },
  }
}

/**
 * Generates a structured + Markdown Ship Gate blocker report for a project (no disk writes).
 */
export async function agentDraftShipGateReport(
  payload: Payload,
  input: Record<string, unknown>,
  userDataDir?: string,
): Promise<AgentWriteOutcome> {
  const projectId = parsePositiveInt(String(input.projectId ?? ''))
  if (projectId === null) return { status: 400, body: { error: 'projectId must be a positive integer' } }
  const project = await payload.findByID({ collection: 'projects', id: projectId, depth: 0 }).catch(() => null)
  if (!project) return { status: 404, body: { error: 'project not found' } }

  const [gate, audits] = await Promise.all([
    evaluateProjectBuildGate(payload, projectId),
    listAudits(payload, projectId),
  ])

  const auditErrors = audits.reduce((sum, a) => sum + (a.lastRun?.counts?.error ?? 0), 0)
  const auditWarnings = audits.reduce((sum, a) => sum + (a.lastRun?.counts?.warning ?? 0), 0)
  const markdown = formatBuildGateMarkdown(gate, String(project.name))

  const audit = appendAgentAuditEntry(
    {
      action: 'ship-gate-report',
      summary: `Drafted Ship Gate report for "${project.name}" (${gate.verdict})`,
      params: { projectId },
      undoData: null,
    },
    userDataDir,
  )

  return {
    status: 200,
    body: {
      projectId,
      projectName: project.name,
      gate,
      auditCounts: { errors: auditErrors, warnings: auditWarnings },
      markdown,
      actionId: audit.id,
    },
  }
}

/** Reverts a previously logged agent write (`add-tag` or `create-review-queue`). */
export async function agentUndoAction(
  payload: Payload,
  actionId: string,
  userDataDir?: string,
): Promise<AgentWriteOutcome> {
  const cleanId = cleanText(actionId, 64)
  const entry = getAgentAuditEntry(cleanId, userDataDir)
  if (!entry) return { status: 404, body: { error: 'action not found' } }
  if (entry.undoneAt) return { status: 409, body: { error: 'action already undone' } }
  if (!entry.undoData) return { status: 400, body: { error: 'this action has no reversible state' } }

  if (entry.action === 'add-tag' && typeof entry.undoData.overrideId === 'number') {
    await payload
      .delete({ collection: 'tag-overrides', id: entry.undoData.overrideId })
      .catch(() => null)
  } else if (entry.action === 'create-review-queue' && typeof entry.undoData.playlistId === 'number') {
    await payload
      .delete({ collection: 'playlists', id: entry.undoData.playlistId })
      .catch(() => null)
  } else {
    return { status: 400, body: { error: 'unsupported undo payload' } }
  }

  const updated = markAgentAuditUndone(cleanId, userDataDir)
  return { status: 200, body: { undone: true, action: updated } }
}
