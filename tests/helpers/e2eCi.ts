/**
 * What differs on a shared CI runner (2026-11-25, Windows: two to four slow cores and no GPU). Only waiting
 * times: no assertion changes. GG_E2E_CI=1 gives the same settings on any machine.
 */
export const E2E_CI = Boolean(process.env.CI) || process.env.GG_E2E_CI === '1'

/** Multiplies the DEFAULT waits. A timeout written into a test stays as written. */
export const TIMEOUT_SCALE = E2E_CI ? 3 : 1

/** Playwright's own default for an action, a screenshot, an evaluate or a request. */
export const ACTION_TIMEOUT_MS = 30_000 * TIMEOUT_SCALE

/**
 * Chromium switches for the packaged app: WebGL must work without a real GPU, so Chromium may fall back to
 * SwiftShader. Do not force it with --use-angle=swiftshader: on the Windows runner, tests that took 1 to 3 s
 * without that switch took up to 108 s with it (Actions runs 45583562193 and 45661060423).
 */
export const gpuArgs = (): string[] => ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader']

/**
 * For a GET the test sends itself. The server closes an idle keep-alive connection, and a request sent on it
 * at that moment fails with ECONNRESET. Playwright retries only that error, and only this many times.
 */
export const STALE_SOCKET_RETRY = { maxRetries: 2 }
