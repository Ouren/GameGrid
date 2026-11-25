/**
 * What differs on a shared CI runner (2026-11-25, Windows: two to four slow cores and no GPU). Only waiting
 * times and the software renderer: no assertion changes. GG_E2E_CI=1 gives the same settings on any machine.
 */
export const E2E_CI = Boolean(process.env.CI) || process.env.GG_E2E_CI === '1'

/** Multiplies the DEFAULT waits. A timeout written into a test stays as written. */
export const TIMEOUT_SCALE = E2E_CI ? 3 : 1

/** Playwright's own default for an action, a screenshot, an evaluate or a request. */
export const ACTION_TIMEOUT_MS = 30_000 * TIMEOUT_SCALE

/**
 * Chromium switches for the packaged app. WebGL must work without a real GPU. On CI SwiftShader is forced:
 * without it a Windows runner can fall back to WARP ("Microsoft Basic Render Driver"), which on one core
 * took about 1.5 s for a screenshot of the 3D preview where SwiftShader took 0.3 s.
 */
export const gpuArgs = (): string[] => ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', ...(E2E_CI ? ['--use-angle=swiftshader'] : [])]
