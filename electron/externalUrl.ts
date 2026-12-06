export type ExternalUrlDecision =
  | { action: 'allow'; url: string; host: string }
  | { action: 'confirm'; url: string; host: string }
  | { action: 'deny'; reason: string }

/**
 * Classifies an external link before passing it to `shell.openExternal`:
 * - Only `https:` URLs without embedded credentials are permitted.
 * - `github.com` (and subdomains such as `docs.github.com`) open without prompting.
 * - All other valid `https:` hosts require explicit user confirmation naming the host.
 */
export function classifyExternalUrl(raw: string): ExternalUrlDecision {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return { action: 'deny', reason: 'invalid-url' }
  }
  if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) {
    return { action: 'deny', reason: 'protocol' }
  }
  const host = u.hostname.toLowerCase()
  if (host === 'github.com' || host.endsWith('.github.com')) {
    return { action: 'allow', url: u.toString(), host }
  }
  return { action: 'confirm', url: u.toString(), host }
}
