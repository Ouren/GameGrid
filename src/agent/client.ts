/**
 * Shared loopback `AgentClient` seam used by both `src/agent/mcpServer.ts` and `src/cli/cliMain.ts`.
 * Centralizes loopback `http:` enforcement, discovery-file fallback, bearer fetch, timeouts,
 * query string encoding, positive-int parameter parsing, and injected CLI/MCP version reporting.
 */
import { readAgentEndpoint, type AgentEndpointInfo } from '@/storage/agentEndpoint'

import { validateLoopbackOrigin } from './loopback'

declare const __GG_CLI_VERSION__: string | undefined

export const CLI_VERSION = typeof __GG_CLI_VERSION__ === 'string' ? __GG_CLI_VERSION__ : '1.5.0'
export const DEFAULT_AGENT_TIMEOUT_MS = 15_000

export interface AgentClient {
  getJson(pathAndQuery: string): Promise<unknown>
  postJson?(path: string, body: unknown): Promise<unknown>
}

export function parsePositiveIntParam(v: unknown, name: string): number | undefined {
  if (v === undefined || v === null || v === '') return undefined
  const s = String(v)
  if (!/^\d{1,15}$/.test(s)) {
    throw new Error(`${name} must be a positive integer`)
  }
  const n = Number(s)
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new Error(`${name} must be a positive integer`)
  }
  return n
}

export function buildAgentQuery(pairs: ReadonlyArray<[string, string | number | undefined]>): string {
  const p = new URLSearchParams()
  for (const [k, v] of pairs) {
    if (v !== undefined && v !== '') p.set(k, String(v))
  }
  const s = p.toString()
  return s ? `?${s}` : ''
}

export interface ResolveEndpointOptions {
  url?: string
  token?: string
  env?: Partial<NodeJS.ProcessEnv>
  readEndpoint?: () => AgentEndpointInfo | null
}

/**
 * Resolves and validates the loopback `http:` URL and bearer token from explicit flags,
 * environment variables (`GG_AGENT_URL`, `GG_AGENT_TOKEN`), or `agent-endpoint.json`.
 */
export function resolveAgentEndpoint(opts: ResolveEndpointOptions = {}): { url: string; token: string } {
  const env = opts.env ?? process.env
  const readEndpoint = opts.readEndpoint ?? (() => readAgentEndpoint())
  const explicitUrl = opts.url?.trim() || env.GG_AGENT_URL?.trim() || undefined
  const explicitToken = opts.token?.trim() || env.GG_AGENT_TOKEN?.trim() || undefined

  if (explicitUrl) {
    const url = validateLoopbackOrigin(explicitUrl)
    if (!explicitToken) {
      throw new Error('Missing bearer token for --url. Pass --token <token> or set GG_AGENT_TOKEN.')
    }
    return { url, token: explicitToken }
  }

  const endpoint = readEndpoint()
  if (!endpoint) {
    throw new Error(
      'GameGrid local agent endpoint not found. Start GameGrid and enable Settings > Connections > Local agents (MCP), or pass --url and --token.',
    )
  }
  return {
    url: validateLoopbackOrigin(endpoint.url),
    token: explicitToken ?? endpoint.token,
  }
}

export interface HttpAgentClientOptions extends ResolveEndpointOptions {
  fetchFn?: typeof fetch
  timeoutMs?: number
}

/** Production HTTP adapter behind `AgentClient`. Re-resolves the endpoint on every call. */
export function createHttpAgentClient(opts: HttpAgentClientOptions = {}): AgentClient {
  const fetchFn = opts.fetchFn ?? fetch
  const timeoutMs = opts.timeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS
  return {
    async getJson(pathAndQuery: string): Promise<unknown> {
      const { url, token } = resolveAgentEndpoint(opts)
      const res = await fetchFn(`${url}${pathAndQuery}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (res.status === 404) {
        throw new Error('GameGrid refused the request (endpoint disabled, not found, or token expired). Verify Settings > Connections > Local agents (MCP).')
      }
      if (!res.ok) {
        throw new Error(`GameGrid returned HTTP ${res.status}.`)
      }
      return res.json()
    },
    async postJson(path: string, body: unknown): Promise<unknown> {
      const { url, token } = resolveAgentEndpoint(opts)
      const res = await fetchFn(`${url}${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (res.status === 404) {
        throw new Error('GameGrid refused the request (endpoint disabled, not found, or token expired). Verify Settings > Connections > Local agents (MCP).')
      }
      if (res.status === 403) {
        throw new Error('GameGrid refused the write because scoped agent writes are disabled in Settings > Connections > Local agents (MCP).')
      }
      if (!res.ok) {
        throw new Error(`GameGrid returned HTTP ${res.status}.`)
      }
      return res.json()
    },
  }
}
