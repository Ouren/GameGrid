/**
 * The one way to point the broker away from GitHub: a mock server for end-to-end tests, which run
 * against the packaged app. All of these must hold, or the app talks to GitHub as usual:
 *   - GG_E2E=1;
 *   - GG_GITHUB_MOCK_BASE is exactly http://127.0.0.1:<port> or http://[::1]:<port>;
 *   - the user-data folder was passed in by the launcher (GG_USER_DATA) and is inside the OS temp
 *     folder, so a real profile's sign-in can never be sent to the mock.
 * The mock stands in for both GitHub hosts, so a test never contacts GitHub. The broker's other
 * rules (route allowlist, GET only, no redirects) are unchanged.
 */
import path from 'node:path'

export const MOCK_BASE_ENV = 'GG_GITHUB_MOCK_BASE'

export interface MockBaseContext {
  env: Record<string, string | undefined>
  /** Real paths (links already resolved) of the user-data folder and the OS temp folder. */
  userDataDir: string
  tempDir: string
}

export type MockBaseDecision = { base?: string; refused?: string }

function isLoopbackOrigin(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  // Comparing with the parsed origin refuses userinfo, paths, queries and odd spellings of the host.
  return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === '[::1]') && url.port !== '' && value === url.origin
}

function isInside(dir: string, parent: string): boolean {
  const rel = path.relative(parent, dir)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

export function decideMockBase({ env, userDataDir, tempDir }: MockBaseContext): MockBaseDecision {
  const value = env[MOCK_BASE_ENV]
  if (!value) return {}
  if (env.GG_E2E !== '1') return { refused: 'GG_E2E is not 1' }
  if (!isLoopbackOrigin(value)) return { refused: 'not a loopback address with a port' }
  if (!env.GG_USER_DATA || !isInside(userDataDir, tempDir)) return { refused: 'the user-data folder is not a temporary one' }
  return { base: value }
}
