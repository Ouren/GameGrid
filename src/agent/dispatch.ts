/**
 * Single declarative dispatcher for `/agent/v1/*`.
 * Centralizes auth/origin guard invocation, path matching, HTTP method enforcement (`404` before
 * `405`), `isAgentWritesEnabled()` gating (`403`), parameter validation, null-to-404 conversion,
 * and sanitized 500 error handling behind one testable interface.
 */
import type { Payload } from 'payload'

import { parseGraphQuery } from '@/model/dependencyGraph'
import { HttpError, readTextBody } from '@/runtime/jsonRoute'
import { isAgentWritesEnabled } from '@/storage/agentEndpoint'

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
import { agentAddTag, agentCreateReviewQueue, agentDraftShipGateReport, agentListActions, agentUndoAction } from './writes'

const VALID_NOTE_TARGETS = new Set(['assets', 'versions', 'tasks'])
const ACTION_ID_RE = /^[A-Za-z0-9_-]+$/
const MAX_AGENT_BODY_BYTES = 64 * 1024

type OptionalIntResult = { ok: true; value: number | null } | { ok: false; error: string }

function parseOptionalPositiveIntParam(p: URLSearchParams, name: string): OptionalIntResult {
  const raw = p.get(name)
  if (raw === null || raw.trim() === '') return { ok: true, value: null }
  const parsed = parsePositiveInt(raw)
  if (parsed === null) return { ok: false, error: `invalid ${name}` }
  return { ok: true, value: parsed }
}

function resolveSegments(reqUrl: string, provided?: readonly string[]): string[] {
  if (provided) return provided.map((s) => s.trim()).filter(Boolean)
  const pathname = new URL(reqUrl).pathname
  const prefix = '/agent/v1/'
  const rest = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : pathname.replace(/^\/+/, '')
  return rest.split('/').map((s) => s.trim()).filter(Boolean)
}

interface RouteContext {
  payload: Payload
  params: URLSearchParams
  parts: readonly string[]
  body: Record<string, unknown>
}

interface AgentRoute {
  methods: readonly ('GET' | 'HEAD' | 'POST')[]
  write?: true
  parseBody?: true
  match: (parts: readonly string[]) => boolean
  handle: (ctx: RouteContext) => Promise<Response> | Response
}

const ROUTES: readonly AgentRoute[] = [
  {
    methods: ['GET', 'HEAD'],
    match: (parts) => parts.length === 1 && parts[0] === 'status',
    handle: async ({ payload }) => agentJson(await agentStatus(payload)),
  },
  {
    methods: ['GET', 'HEAD'],
    match: (parts) => parts.length === 1 && parts[0] === 'projects',
    handle: async ({ payload }) => agentJson(await agentProjects(payload)),
  },
  {
    methods: ['GET', 'HEAD'],
    match: (parts) => parts.length === 2 && parts[0] === 'files' && parts[1] === 'search',
    handle: async ({ payload, params }) => {
      const projectId = parseOptionalPositiveIntParam(params, 'projectId')
      if (!projectId.ok) return agentJson({ error: projectId.error }, 400)
      return agentJson(
        await agentSearchFiles(payload, {
          q: params.get('q') ?? undefined,
          projectId: projectId.value,
          ext: params.get('ext') ?? undefined,
          assetType: params.get('assetType') ?? undefined,
          limit: clampLimit(params.get('limit'), 50, 100),
        }),
      )
    },
  },
  {
    methods: ['GET', 'HEAD'],
    match: (parts) => parts.length === 2 && parts[0] === 'files' && parsePositiveInt(parts[1] ?? null) !== null,
    handle: async ({ payload, parts }) => {
      const fileId = parsePositiveInt(parts[1] ?? null)
      if (fileId === null) return agentNotFound()
      const result = await agentGetFile(payload, fileId)
      return result ? agentJson(result) : agentNotFound()
    },
  },
  {
    methods: ['GET', 'HEAD'],
    match: (parts) =>
      parts.length === 3 &&
      parts[0] === 'files' &&
      parsePositiveInt(parts[1] ?? null) !== null &&
      parts[2] === 'graph',
    handle: async ({ payload, params, parts }) => {
      const fileId = parsePositiveInt(parts[1] ?? null)
      if (fileId === null) return agentNotFound()
      const parsed = parseGraphQuery(params)
      if (!parsed.ok) return agentJson({ error: parsed.error }, 400)
      const result = await agentDependencyGraph(payload, fileId, parsed.direction, parsed.maxDepth)
      return result ? agentJson(result) : agentNotFound()
    },
  },
  {
    methods: ['GET', 'HEAD'],
    match: (parts) => parts.length === 1 && parts[0] === 'assets',
    handle: async ({ payload, params }) => {
      const projectId = parseOptionalPositiveIntParam(params, 'projectId')
      if (!projectId.ok) return agentJson({ error: projectId.error }, 400)
      return agentJson(
        await agentListAssets(payload, {
          projectId: projectId.value,
          status: params.get('status') ?? undefined,
          limit: clampLimit(params.get('limit'), 50, 100),
        }),
      )
    },
  },
  {
    methods: ['GET', 'HEAD'],
    match: (parts) => parts.length === 1 && parts[0] === 'versions',
    handle: async ({ payload, params }) => {
      const assetId = parseOptionalPositiveIntParam(params, 'assetId')
      if (!assetId.ok) return agentJson({ error: assetId.error }, 400)
      const projectId = parseOptionalPositiveIntParam(params, 'projectId')
      if (!projectId.ok) return agentJson({ error: projectId.error }, 400)
      return agentJson(
        await agentListVersions(payload, {
          assetId: assetId.value,
          projectId: projectId.value,
          reviewStatus: params.get('reviewStatus') ?? undefined,
          limit: clampLimit(params.get('limit'), 50, 100),
        }),
      )
    },
  },
  {
    methods: ['GET', 'HEAD'],
    match: (parts) => parts.length === 1 && parts[0] === 'review-summary',
    handle: async ({ payload, params }) => {
      const projectId = parseOptionalPositiveIntParam(params, 'projectId')
      if (!projectId.ok) return agentJson({ error: projectId.error }, 400)
      const result = await agentReviewSummary(payload, projectId.value)
      return result ? agentJson(result) : agentNotFound()
    },
  },
  {
    methods: ['GET', 'HEAD'],
    match: (parts) => parts.length === 1 && parts[0] === 'readiness',
    handle: async ({ payload, params }) => {
      const projectId = parseOptionalPositiveIntParam(params, 'projectId')
      if (!projectId.ok) return agentJson({ error: projectId.error }, 400)
      const levelFileId = parseOptionalPositiveIntParam(params, 'levelFileId')
      if (!levelFileId.ok) return agentJson({ error: levelFileId.error }, 400)
      const result = await agentLevelReadiness(payload, projectId.value, levelFileId.value)
      return result ? agentJson(result) : agentNotFound()
    },
  },
  {
    methods: ['GET', 'HEAD'],
    match: (parts) => parts.length === 1 && parts[0] === 'audits',
    handle: async ({ payload, params }) => {
      const projectId = parseOptionalPositiveIntParam(params, 'projectId')
      if (!projectId.ok) return agentJson({ error: projectId.error }, 400)
      const result = await agentListAudits(payload, projectId.value, params.get('auditId'))
      return result ? agentJson(result) : agentNotFound()
    },
  },
  {
    methods: ['GET', 'HEAD'],
    match: (parts) => parts.length === 1 && parts[0] === 'notes',
    handle: async ({ payload, params }) => {
      const targetType = params.get('targetType')
      if (targetType && !VALID_NOTE_TARGETS.has(targetType)) {
        return agentJson({ error: 'invalid targetType' }, 400)
      }
      const targetId = parseOptionalPositiveIntParam(params, 'targetId')
      if (!targetId.ok) return agentJson({ error: targetId.error }, 400)
      return agentJson(
        await agentListNotes(payload, {
          targetType,
          targetId: targetId.value,
          limit: clampLimit(params.get('limit'), 50, 100),
        }),
      )
    },
  },
  {
    methods: ['GET', 'HEAD'],
    match: (parts) => parts.length === 1 && parts[0] === 'actions',
    handle: ({ params }) => {
      const out = agentListActions(clampLimit(params.get('limit'), 50, 200))
      return agentJson(out.body, out.status)
    },
  },
  {
    methods: ['POST'],
    write: true,
    parseBody: true,
    match: (parts) => parts.length === 1 && parts[0] === 'tags',
    handle: async ({ payload, body }) => {
      const out = await agentAddTag(payload, body)
      return agentJson(out.body, out.status)
    },
  },
  {
    methods: ['POST'],
    write: true,
    parseBody: true,
    match: (parts) => parts.length === 1 && parts[0] === 'review-queues',
    handle: async ({ payload, body }) => {
      const out = await agentCreateReviewQueue(payload, body)
      return agentJson(out.body, out.status)
    },
  },
  {
    methods: ['POST'],
    write: true,
    parseBody: true,
    match: (parts) => parts.length === 2 && parts[0] === 'ship-gate' && parts[1] === 'report',
    handle: async ({ payload, body }) => {
      const out = await agentDraftShipGateReport(payload, body)
      return agentJson(out.body, out.status)
    },
  },
  {
    methods: ['POST'],
    write: true,
    match: (parts) => parts.length === 3 && parts[0] === 'actions' && ACTION_ID_RE.test(parts[1] ?? '') && parts[2] === 'undo',
    handle: async ({ payload, parts }) => {
      const out = await agentUndoAction(payload, parts[1] ?? '')
      return agentJson(out.body, out.status)
    },
  },
]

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
  const params = url.searchParams
  const parts = resolveSegments(req.url, segments)
  const label = parts.join('/') || 'unknown'
  const method = req.method.toUpperCase()

  const route = ROUTES.find((r) => r.match(parts))
  if (!route) return agentNotFound()
  if (!(route.methods as readonly string[]).includes(method)) {
    return agentJson({ error: 'method not allowed' }, 405)
  }
  if (route.write && !isAgentWritesEnabled()) {
    return agentJson({ error: 'agent writes are disabled' }, 403)
  }

  try {
    let body: Record<string, unknown> = {}
    if (route.parseBody) {
      let text: string
      try {
        text = await readTextBody(req, MAX_AGENT_BODY_BYTES)
      } catch (err) {
        if (err instanceof HttpError && err.status === 413) {
          return agentJson({ error: 'request body too large' }, 413)
        }
        return agentJson({ error: 'invalid JSON body' }, 400)
      }
      let raw: unknown
      try {
        raw = JSON.parse(text) as unknown
      } catch {
        return agentJson({ error: 'invalid JSON body' }, 400)
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return agentJson({ error: 'invalid JSON body' }, 400)
      }
      body = raw as Record<string, unknown>
    }
    return await route.handle({ payload, params, parts, body })
  } catch (e) {
    console.error(`[agent/${label}] error:`, e instanceof Error ? e.name : 'unknown')
    return agentJson({ error: 'internal error' }, 500)
  }
}
