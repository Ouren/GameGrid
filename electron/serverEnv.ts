const ALLOWED_ENV_KEYS = new Set([
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LOCALAPPDATA',
  'APPDATA',
  'USERPROFILE',
  'HOME',
  'HOMEDRIVE',
  'HOMEPATH',
  'OS',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'LANG',
  'TZ',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  'UV_THREADPOOL_SIZE',
  'SYSTEMDRIVE',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'COMMONPROGRAMFILES',
])

/**
 * Builds the environment for the child server process using a strict allowlist so unrelated
 * user/developer secrets in the parent process never leak into standalone `server.js`.
 */
export function buildServerEnv(
  parentEnv: Record<string, string | undefined>,
  overrides: Record<string, string>,
): NodeJS.ProcessEnv {
  const out: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(parentEnv)) {
    if (value === undefined) continue
    const upper = key.toUpperCase()
    if (ALLOWED_ENV_KEYS.has(upper) || upper.startsWith('LC_') || upper.startsWith('GG_')) {
      out[key] = value
    }
  }
  return { ...out, ...overrides } as NodeJS.ProcessEnv
}
