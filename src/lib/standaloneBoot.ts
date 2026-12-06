/**
 * Entry point bundled to standalone/workers/standalone-boot.cjs for fast server startup:
 * pre-warms the writer worker thread and exposes the shared loopback/CSRF request guard.
 */
export { checkRequestGuard } from './requestGuard'
export { prewarmFromEnv } from './writerPrewarm'
