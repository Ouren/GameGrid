/**
 * What differs on a shared CI runner (2026-11-25, Windows: two to four slow cores and no GPU). Only waiting
 * times: no assertion changes. GG_E2E_CI=1 gives the same settings on any machine.
 */
const E2E_CI_RUNNER = Boolean(process.env.CI)
export const E2E_CI = E2E_CI_RUNNER || process.env.GG_E2E_CI === '1'

/** Multiplies the DEFAULT waits. A timeout written into a test stays as written. */
export const TIMEOUT_SCALE = E2E_CI ? 3 : 1

/** Playwright's own default for an action, a screenshot, an evaluate or a request. */
export const ACTION_TIMEOUT_MS = 30_000 * TIMEOUT_SCALE

/**
 * Chromium switches for the packaged app: WebGL must work without a real GPU, so Chromium may fall back to
 * SwiftShader. Do not force it with --use-angle=swiftshader: on the Windows runner, tests that took 1 to 3 s
 * without that switch took up to 108 s with it (Actions runs 45583562193 and 45661060423).
 * Disabling the GPU shader disk cache avoids a Windows Electron 45.4.1 GPU process 0xC0000005 crash when
 * reusing the same userData folder across app restarts on a secondary display.
 */
export const gpuArgs = (): string[] => ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--disable-gpu-shader-disk-cache']

/** Every switch a test launch passes. */
export const launchArgs = (): string[] => [...gpuArgs(), ...displayArgs()]

/**
 * For a GET the test sends itself. The server closes an idle keep-alive connection, and a request sent on it
 * at that moment fails with ECONNRESET. Playwright retries only that error, and only this many times.
 */
export const STALE_SOCKET_RETRY = { maxRetries: 2 }

/**
 * Where the app window opens on a developer's machine: GG_E2E_DISPLAY = secondary (the default), primary, or a
 * display index. The app ignores it with one display. On CI and for "primary" nothing changes.
 */
const E2E_DISPLAY = E2E_CI_RUNNER ? 'primary' : process.env.GG_E2E_DISPLAY || 'secondary'
const MOVED = E2E_DISPLAY !== 'primary'

export const E2E_HEADLESS = !E2E_CI_RUNNER && process.env.GG_E2E_HEADLESS === '1'

/** Environment for a packaged-app launch. Existing E2E specs opt out of the first-run setup wizard unless testing it explicitly. */
export const displayEnv = (): Record<string, string> => ({
  GG_SKIP_SETUP_WIZARD: '1',
  ...(MOVED ? { GG_TEST_DISPLAY: E2E_DISPLAY } : {}),
  ...(E2E_HEADLESS ? { GG_TEST_HEADLESS: '1' } : {}),
})

/**
 * A window without focus can sit behind others, or beside several other apps (the gate runs the parallel group four at a
 * time); Windows must not stop drawing it then, or a check that nothing is drawn while idle would pass for a window that
 * draws nothing at all. So these two switches are on whatever the display setting.
 */
const displayArgs = (): string[] => ['--disable-features=CalculateNativeWinOcclusion', '--disable-renderer-backgrounding']
