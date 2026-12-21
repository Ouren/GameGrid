/**
 * Loopback Host allowlist and /api same-origin CSRF guard shared between Next's src/proxy.ts
 * (dev/standard runtime) and scripts/prepare-standalone.mjs (standalone NextNodeServer runner).
 * Pure logic only (no fs/next imports) so standalone-boot.cjs bundles it with zero overhead.
 */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export function extractHostname(hostHeader: string): string {
  if (hostHeader.startsWith('[')) return hostHeader.slice(0, hostHeader.indexOf(']') + 1).toLowerCase()
  return hostHeader.split(':')[0].toLowerCase()
}

export function isCrossOrigin(originHeader: string | null, hostHeader: string): boolean {
  if (!originHeader) return false
  try {
    const normalizedHost = new URL(`http://${hostHeader}`).host
    return new URL(originHeader).host !== normalizedHost
  } catch {
    return true
  }
}

export function checkRequestGuard(
  method: string,
  pathname: string,
  hostHeader: string,
  originHeader: string | null,
): { status: 403; error: string } | null {
  if (!LOOPBACK_HOSTS.has(extractHostname(hostHeader))) {
    return { status: 403, error: 'host not allowed' }
  }

  if (originHeader && pathname.startsWith('/agent/') && isCrossOrigin(originHeader, hostHeader)) {
    return { status: 403, error: 'cross-origin request refused' }
  }

  if (!SAFE_METHODS.has(method.toUpperCase()) && pathname.startsWith('/api')) {
    if (!originHeader || isCrossOrigin(originHeader, hostHeader)) {
      return { status: 403, error: 'cross-origin request refused' }
    }
  }

  return null
}
