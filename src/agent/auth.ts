/**
 * Authentication and response guards for the read-only `/agent/v1/*` local HTTP namespace
 * (docs/agents/security.md).
 *
 * - Read-only: only GET and HEAD are allowed (405 otherwise).
 * - Loopback + no foreign Origin (403 if a mismatched Origin header is sent).
 * - Opt-in: if "Allow local agents" is off or GG_AGENT_TOKEN is unset, returns plain 404.
 * - Constant-time Bearer token check: missing or invalid token returns plain 404 (never 401).
 */
import { isCrossOrigin } from '@/lib/requestGuard'
import { tokensMatch } from '@/runtime/osPath'
import { isAgentAccessEnabled, isAgentWritesEnabled } from '@/storage/agentEndpoint'

const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
} as const

export function agentJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: BASE_HEADERS })
}

export function agentNotFound(): Response {
  return agentJson({ error: 'not found' }, 404)
}

function parseBearerToken(authHeader: string | null): string | null {
  if (!authHeader) return null
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim())
  return match ? match[1] : null
}

/**
 * Validates an incoming `/agent/v1/*` request. Returns `null` when authorized, or a `Response`
 * that the route handler must return immediately.
 */
export function guardAgentRequest(req: Request): Response | null {
  let hostHeader = req.headers.get('host')
  if (!hostHeader) {
    try {
      hostHeader = new URL(req.url).host
    } catch {
      hostHeader = ''
    }
  }
  if (isCrossOrigin(req.headers.get('origin'), hostHeader)) {
    return agentJson({ error: 'cross-origin request refused' }, 403)
  }

  if (!isAgentAccessEnabled()) return agentNotFound()
  const expected = process.env.GG_AGENT_TOKEN
  const given = parseBearerToken(req.headers.get('authorization'))
  if (!tokensMatch(given, expected)) return agentNotFound()

const SCOPED_WRITE_PATH_RE = /^\/agent\/v1\/(?:tags|review-queues|ship-gate\/report|actions\/[A-Za-z0-9_-]+\/undo)\/?$/

  const method = req.method.toUpperCase()
  if (method === 'POST') {
    let pathname = ''
    try {
      pathname = new URL(req.url).pathname
    } catch {
      pathname = ''
    }
    if (!SCOPED_WRITE_PATH_RE.test(pathname)) {
      return agentJson({ error: 'method not allowed' }, 405)
    }
    if (!isAgentWritesEnabled()) {
      return agentJson({ error: 'agent writes are disabled' }, 403)
    }
    return null
  }
  if (method !== 'GET' && method !== 'HEAD') {
    return agentJson({ error: 'method not allowed' }, 405)
  }

  return null
}
