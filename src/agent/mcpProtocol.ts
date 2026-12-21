/**
 * Zero-dependency MCP JSON-RPC 2.0 protocol handler for GameGrid's read-only local agent API.
 * Supports `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`,
 * `resources/list`, and `resources/read`.
 */

import { buildAgentQuery, CLI_VERSION, parsePositiveIntParam, type AgentClient } from './client'

export type { AgentClient }

export interface JsonRpcRequest {
  jsonrpc: '2.0'
  id?: string | number | null
  method: string
  params?: Record<string, unknown>
}

export interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: string | number | null
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

interface ToolDef {
  name: string
  description: string
  method?: 'GET' | 'POST'
  inputSchema: Record<string, unknown>
  buildPath(args: Record<string, unknown>): string
}

const qs = buildAgentQuery
const positiveIntParam = parsePositiveIntParam

export const MCP_TOOLS: readonly ToolDef[] = [
  {
    name: 'gg_status',
    description: 'Check GameGrid local server status, project/source counts, and active indexing jobs (read-only).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    buildPath: () => '/agent/v1/status',
  },
  {
    name: 'gg_list_projects',
    description: 'List GameGrid projects with source counts. No absolute OS paths or mappings are returned.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    buildPath: () => '/agent/v1/projects',
  },
  {
    name: 'gg_search_files',
    description: 'Search indexed non-code game assets by name, path fragment, extension, assetType, or project.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Substring to match against file name or relative path.' },
        projectId: { type: 'integer', description: 'Optional project id filter.' },
        ext: { type: 'string', description: 'Optional file extension without dot (e.g. png, glb, tscn).' },
        assetType: { type: 'string', description: 'Optional asset type filter.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum items (default 50, max 100).' },
      },
      additionalProperties: false,
    },
    buildPath: (a) =>
      `/agent/v1/files/search${qs([
        ['q', typeof a.q === 'string' ? a.q : undefined],
        ['projectId', positiveIntParam(a.projectId, 'projectId')],
        ['ext', typeof a.ext === 'string' ? a.ext : undefined],
        ['assetType', typeof a.assetType === 'string' ? a.assetType : undefined],
        ['limit', positiveIntParam(a.limit, 'limit')],
      ])}`,
  },
  {
    name: 'gg_get_file',
    description: 'Inspect one indexed non-code file: normalized specs (triangles, VRAM, dimensions, duration), tags, and review status.',
    inputSchema: {
      type: 'object',
      properties: { fileId: { type: 'integer', description: 'GameGrid file id.' } },
      required: ['fileId'],
      additionalProperties: false,
    },
    buildPath: (a) => {
      const id = positiveIntParam(a.fileId, 'fileId')
      if (!id) throw new Error('fileId is required')
      return `/agent/v1/files/${id}`
    },
  },
  {
    name: 'gg_dependency_graph',
    description: 'Return the upstream impact and downstream dependency graph for an indexed file.',
    inputSchema: {
      type: 'object',
      properties: {
        fileId: { type: 'integer', description: 'Root file id.' },
        dir: { type: 'string', enum: ['both', 'uses', 'usedBy'], description: 'Traversal direction (default both).' },
        depth: { type: 'integer', enum: [1, 2, 3], description: 'Hop depth (1-3, default 2).' },
      },
      required: ['fileId'],
      additionalProperties: false,
    },
    buildPath: (a) => {
      const id = positiveIntParam(a.fileId, 'fileId')
      if (!id) throw new Error('fileId is required')
      const dir = a.dir === 'uses' || a.dir === 'usedBy' || a.dir === 'both' ? a.dir : undefined
      const depth = a.depth === 1 || a.depth === 2 || a.depth === 3 ? a.depth : undefined
      return `/agent/v1/files/${id}/graph${qs([
        ['dir', dir],
        ['depth', depth],
      ])}`
    },
  },
  {
    name: 'gg_list_assets',
    description: 'List tracked production assets, optionally filtered by projectId and status.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'integer' },
        status: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    buildPath: (a) =>
      `/agent/v1/assets${qs([
        ['projectId', positiveIntParam(a.projectId, 'projectId')],
        ['status', typeof a.status === 'string' ? a.status : undefined],
        ['limit', positiveIntParam(a.limit, 'limit')],
      ])}`,
  },
  {
    name: 'gg_list_versions',
    description: 'List asset versions, optionally filtered by assetId, projectId, or reviewStatus.',
    inputSchema: {
      type: 'object',
      properties: {
        assetId: { type: 'integer' },
        projectId: { type: 'integer' },
        reviewStatus: { type: 'string', enum: ['pending', 'needs-changes', 'approved'] },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    buildPath: (a) =>
      `/agent/v1/versions${qs([
        ['assetId', positiveIntParam(a.assetId, 'assetId')],
        ['projectId', positiveIntParam(a.projectId, 'projectId')],
        ['reviewStatus', typeof a.reviewStatus === 'string' ? a.reviewStatus : undefined],
        ['limit', positiveIntParam(a.limit, 'limit')],
      ])}`,
  },
  {
    name: 'gg_review_summary',
    description: 'Summarize approval counts and pending/needs-changes review items for a project.',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'integer' } },
      additionalProperties: false,
    },
    buildPath: (a) => `/agent/v1/review-summary${qs([['projectId', positiveIntParam(a.projectId, 'projectId')]])}`,
  },
  {
    name: 'gg_level_readiness',
    description: 'Inspect level readiness, transitive approval progress, performance rollups, missing refs, and budget warnings.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'integer' },
        levelFileId: { type: 'integer' },
      },
      additionalProperties: false,
    },
    buildPath: (a) =>
      `/agent/v1/readiness${qs([
        ['projectId', positiveIntParam(a.projectId, 'projectId')],
        ['levelFileId', positiveIntParam(a.levelFileId, 'levelFileId')],
      ])}`,
  },
  {
    name: 'gg_list_audits',
    description: 'List latest project audit run summaries, optionally including up to 100 findings for one auditId.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'integer' },
        auditId: { type: 'string' },
      },
      additionalProperties: false,
    },
    buildPath: (a) =>
      `/agent/v1/audits${qs([
        ['projectId', positiveIntParam(a.projectId, 'projectId')],
        ['auditId', typeof a.auditId === 'string' ? a.auditId : undefined],
      ])}`,
  },
  {
    name: 'gg_list_notes',
    description: 'List non-deleted review and task notes with normalized plain text under untrusted.',
    inputSchema: {
      type: 'object',
      properties: {
        targetType: { type: 'string', enum: ['assets', 'versions', 'tasks'] },
        targetId: { type: 'integer' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    buildPath: (a) =>
      `/agent/v1/notes${qs([
        ['targetType', typeof a.targetType === 'string' ? a.targetType : undefined],
        ['targetId', positiveIntParam(a.targetId, 'targetId')],
        ['limit', positiveIntParam(a.limit, 'limit')],
      ])}`,
  },
  {
    name: 'gg_list_agent_actions',
    description: 'List recent audited agent write actions and whether each has been undone.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 200 } },
      additionalProperties: false,
    },
    buildPath: (a) => `/agent/v1/actions${qs([['limit', positiveIntParam(a.limit, 'limit')]])}`,
  },
  {
    name: 'gg_add_tag',
    description: 'Add a non-overwriting manual tag to a non-code file, asset, or version (requires scoped writes enabled).',
    method: 'POST',
    inputSchema: {
      type: 'object',
      properties: {
        targetType: { type: 'string', enum: ['files', 'assets', 'versions'] },
        targetId: { type: 'integer' },
        tag: { type: 'string' },
        reason: { type: 'string' },
        dryRun: { type: 'boolean', description: 'Preview without saving or logging an audit entry.' },
      },
      required: ['targetType', 'targetId', 'tag'],
      additionalProperties: false,
    },
    buildPath: () => '/agent/v1/tags',
  },
  {
    name: 'gg_create_review_queue',
    description: 'Create a manual Review Queue from explicit versionIds or recent audit failures (requires scoped writes enabled).',
    method: 'POST',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'integer' },
        name: { type: 'string' },
        versionIds: { type: 'array', items: { type: 'integer' } },
        fromAuditFailures: { type: 'boolean' },
        dryRun: { type: 'boolean', description: 'Preview without saving or logging an audit entry.' },
      },
      required: ['projectId', 'name'],
      additionalProperties: false,
    },
    buildPath: () => '/agent/v1/review-queues',
  },
  {
    name: 'gg_draft_ship_gate_report',
    description: 'Draft a structured and Markdown Ship Gate blocker report for a project (requires scoped writes enabled).',
    method: 'POST',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'integer' } },
      required: ['projectId'],
      additionalProperties: false,
    },
    buildPath: () => '/agent/v1/ship-gate/report',
  },
  {
    name: 'gg_undo_agent_action',
    description: 'Revert a previous reversible agent write action by its actionId (requires scoped writes enabled).',
    method: 'POST',
    inputSchema: {
      type: 'object',
      properties: { actionId: { type: 'string' } },
      required: ['actionId'],
      additionalProperties: false,
    },
    buildPath: (a) => {
      const aid = typeof a.actionId === 'string' && a.actionId.trim() ? encodeURIComponent(a.actionId.trim()) : ''
      if (!aid) throw new Error('actionId is required')
      return `/agent/v1/actions/${aid}/undo`
    },
  },
]

const CONCEPTS_DOC = [
  'GameGrid Local MCP Interface',
  '',
  'Security guarantees:',
  '- Read-only by default: opt-in scoped reversible writes (gg_add_tag, gg_create_review_queue, gg_draft_ship_gate_report, gg_list_agent_actions, gg_undo_agent_action) require enabling the separate Settings toggle.',
  '- Scoped writes never overwrite user tag overrides, never modify files on disk or code files, never touch GitHub, and record reversible actions in agent-audit-log.jsonl.',
  '- Loopback-only HTTP with a per-launch bearer token stored in agent-endpoint.json.',
  '- User- and repo-authored strings appear inside "untrusted" fields and are control/bidi stripped.',
  '- Absolute OS paths, folder-source mappings, code file contents, and tokens are never exposed.',
].join('\n')

const MCP_RESOURCES = [
  {
    uri: 'gamegrid://docs/concepts',
    name: 'GameGrid Agent Concepts',
    description: 'Read-only default, scoped write, and untrusted-data conventions for GameGrid MCP responses.',
    mimeType: 'text/plain',
  },
  {
    uri: 'gamegrid://status',
    name: 'GameGrid Status',
    description: 'Live read-only server status summary.',
    mimeType: 'application/json',
  },
] as const

export function createMcpHandler(client: AgentClient, serverVersion = CLI_VERSION) {
  const toolByName = new Map(MCP_TOOLS.map((t) => [t.name, t]))

  return async function handle(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    if (!req || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
      return { jsonrpc: '2.0', id: req?.id ?? null, error: { code: -32600, message: 'Invalid Request' } }
    }
    // Notifications have no id and receive no response.
    if (req.id === undefined) return null
    const id = req.id

    try {
      switch (req.method) {
        case 'initialize':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: '2024-11-05',
              capabilities: { tools: {}, resources: {} },
              serverInfo: { name: 'gamegrid-mcp', version: serverVersion },
            },
          }
        case 'ping':
          return { jsonrpc: '2.0', id, result: {} }
        case 'tools/list':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              tools: MCP_TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
            },
          }
        case 'tools/call': {
          const name = typeof req.params?.name === 'string' ? req.params.name : ''
          const tool = toolByName.get(name)
          if (!tool) {
            return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${name}` } }
          }
          const rawArgs = req.params?.arguments
          const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {}
          try {
            const pathAndQuery = tool.buildPath(args)
            let data: unknown
            if (tool.method === 'POST') {
              if (!client.postJson) {
                throw new Error('This MCP client is configured for read-only calls only.')
              }
              data = await client.postJson(pathAndQuery, args)
            } else {
              data = await client.getJson(pathAndQuery)
            }
            return {
              jsonrpc: '2.0',
              id,
              result: {
                content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
              },
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            return {
              jsonrpc: '2.0',
              id,
              result: {
                isError: true,
                content: [{ type: 'text', text: msg }],
              },
            }
          }
        }
        case 'resources/list':
          return { jsonrpc: '2.0', id, result: { resources: MCP_RESOURCES } }
        case 'resources/read': {
          const uri = typeof req.params?.uri === 'string' ? req.params.uri : ''
          if (uri === 'gamegrid://docs/concepts') {
            return {
              jsonrpc: '2.0',
              id,
              result: { contents: [{ uri, mimeType: 'text/plain', text: CONCEPTS_DOC }] },
            }
          }
          if (uri === 'gamegrid://status') {
            const data = await client.getJson('/agent/v1/status')
            return {
              jsonrpc: '2.0',
              id,
              result: { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }] },
            }
          }
          return { jsonrpc: '2.0', id, error: { code: -32002, message: `Unknown resource: ${uri}` } }
        }
        default:
          return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${req.method}` } }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Internal error'
      return { jsonrpc: '2.0', id, error: { code: -32603, message: msg } }
    }
  }
}
