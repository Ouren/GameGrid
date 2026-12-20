/**
 * Shared loopback `http:` origin validation for GameGrid's local agent endpoint discovery,
 * stdio MCP server, and live `gamegrid-cli` commands. Pure JS, zero `fs` imports.
 */
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * Validates that `rawUrl` is an `http:` URL targeting a loopback host and returns its normalized
 * origin. Throws a clear error on invalid URLs, non-`http:` protocols, or non-loopback hosts.
 */
export function validateLoopbackOrigin(rawUrl: string): string {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`Invalid agent endpoint URL "${rawUrl}".`)
  }
  if (parsed.protocol !== 'http:') {
    throw new Error('Agent endpoint URL must use http: on loopback.')
  }
  if (!LOOPBACK_HOSTNAMES.has(parsed.hostname)) {
    throw new Error('Refusing non-loopback URL. Only 127.0.0.1, localhost, and [::1] are permitted.')
  }
  return parsed.origin
}

export function isLoopbackOrigin(rawUrl: string): boolean {
  try {
    validateLoopbackOrigin(rawUrl)
    return true
  } catch {
    return false
  }
}
