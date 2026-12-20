/**
 * Single read-only dispatcher for `/agent/v1/*`.
 * Centralizes method/auth/origin enforcement, path routing, parameter validation, null-to-404
 * conversion, and sanitized 500 error handling behind one testable interface.
 */
import type { Payload } from 'payload'

import { parseGraphQuery } from '@/model/dependencyGraph'

import { agentJson, agentNotFound, guardAgentRequest } from './auth'
import {
  agentDependencyGraph,
  agentGetFile,
  agentLevelReadiness,
  agentListAssets,
  agentListAudits,
  agentListNotes,
  agentListVersions,
  agentProjects,
  agentReviewSummary,
  agentSearchFiles,
  agentStatus,
} from './queries'
import { clampLimit, parsePositiveInt } from './sanitize'

const VALID_NOTE_TARGETS = new Set(['assets', 'versions', 'tasks'])

function resolveSegments(reqUrl: string, provided?: readonly string[]): string[] {
  if (provided) return provided.map((s) => s.trim()).filter(Boolean)
  const pathname = new URL(reqUrl).pathname
  const prefix = '/agent/v1/'
  const rest = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : pathname.replace(/^\/+/, '')
  return rest.split('/').map((s) => s.trim()).filter(Boolean)
}

/**
 * Handles any request under `/agent/v1/*`. Always runs `guardAgentRequest` before touching `payload`.
 */
export async function dispatchAgentRequest(
  req: Request,
  payload: Payload,
  segments?: readonly string[],
): Promise<Response> {
  const denied = guardAgentRequest(req)
  if (denied) return denied

  const url = new URL(req.url)
  const p = url.searchParams
  const parts = resolveSegments(req.url, segments)
  const label = parts.join('/') || 'unknown'

  try {
    // /agent/v1/status
    if (parts.length === 1 && parts[0] === 'status') {
      return agentJson(await agentStatus(payload))
    }

    // /agent/v1/projects
    if (parts.length === 1 && parts[0] === 'projects') {
      return agentJson(await agentProjects(payload))
    }

    // /agent/v1/files/search
    if (parts.length === 2 && parts[0] === 'files' && parts[1] === 'search') {
      return agentJson(
        await agentSearchFiles(payload, {
          q: p.get('q') ?? undefined,
          projectId: parsePositiveInt(p.get('projectId')),
          ext: p.get('ext') ?? undefined,
          assetType: p.get('assetType') ?? undefined,
          limit: clampLimit(p.get('limit'), 50, 100),
        }),
      )
    }

    // /agent/v1/files/:id
    if (parts.length === 2 && parts[0] === 'files') {
      const fileId = parsePositiveInt(parts[1] ?? null)
      if (fileId === null) return agentNotFound()
      const result = await agentGetFile(payload, fileId)
      return result ? agentJson(result) : agentNotFound()
    }

    // /agent/v1/files/:id/graph
    if (parts.length === 3 && parts[0] === 'files' && parts[2] === 'graph') {
      const fileId = parsePositiveInt(parts[1] ?? null)
      if (fileId === null) return agentNotFound()
      const parsed = parseGraphQuery(p)
      if (!parsed.ok) return agentJson({ error: parsed.error }, 400)
      const result = await agentDependencyGraph(payload, fileId, parsed.direction, parsed.maxDepth)
      return result ? agentJson(result) : agentNotFound()
    }

    // /agent/v1/assets
    if (parts.length === 1 && parts[0] === 'assets') {
      return agentJson(
        await agentListAssets(payload, {
          projectId: parsePositiveInt(p.get('projectId')),
          status: p.get('status') ?? undefined,
          limit: clampLimit(p.get('limit'), 50, 100),
        }),
      )
    }

    // /agent/v1/versions
    if (parts.length === 1 && parts[0] === 'versions') {
      return agentJson(
        await agentListVersions(payload, {
          assetId: parsePositiveInt(p.get('assetId')),
          projectId: parsePositiveInt(p.get('projectId')),
          reviewStatus: p.get('reviewStatus') ?? undefined,
          limit: clampLimit(p.get('limit'), 50, 100),
        }),
      )
    }

    // /agent/v1/review-summary
    if (parts.length === 1 && parts[0] === 'review-summary') {
      const result = await agentReviewSummary(payload, parsePositiveInt(p.get('projectId')))
      return result ? agentJson(result) : agentNotFound()
    }

    // /agent/v1/readiness
    if (parts.length === 1 && parts[0] === 'readiness') {
      const result = await agentLevelReadiness(
        payload,
        parsePositiveInt(p.get('projectId')),
        parsePositiveInt(p.get('levelFileId')),
      )
      return result ? agentJson(result) : agentNotFound()
    }

    // /agent/v1/audits
    if (parts.length === 1 && parts[0] === 'audits') {
      const result = await agentListAudits(payload, parsePositiveInt(p.get('projectId')), p.get('auditId'))
      return result ? agentJson(result) : agentNotFound()
    }

    // /agent/v1/notes
    if (parts.length === 1 && parts[0] === 'notes') {
      const targetType = p.get('targetType')
      if (targetType && !VALID_NOTE_TARGETS.has(targetType)) {
        return agentJson({ error: 'invalid targetType' }, 400)
      }
      return agentJson(
        await agentListNotes(payload, {
          targetType,
          targetId: parsePositiveInt(p.get('targetId')),
          limit: clampLimit(p.get('limit'), 50, 100),
        }),
      )
    }

    return agentNotFound()
  } catch (e) {
    console.error(`[agent/${label}] error:`, e instanceof Error ? e.name : 'unknown')
    return agentJson({ error: 'internal error' }, 500)
  }
}
