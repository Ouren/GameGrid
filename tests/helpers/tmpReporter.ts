/**
 * A reporter for vitest AND Playwright whose only job is to note that something failed, so that the global teardown
 * (tmp.ts) keeps the run's temporary folder when GG_KEEP_TMP=1. It prints nothing.
 */
import { markRunFailed } from './tmp'

export default class TmpReporter {
  // Playwright
  printsToStdio(): boolean {
    return false
  }
  onTestEnd(_test: unknown, result: { status?: string }): void {
    if (result.status === 'failed' || result.status === 'timedOut' || result.status === 'interrupted') markRunFailed()
  }
  onError(): void {
    markRunFailed()
  }

  // vitest: called once, before the global teardown
  onTestRunEnd(modules: ReadonlyArray<{ ok(): boolean }>, unhandledErrors: ReadonlyArray<unknown>, reason?: string): void {
    if (reason === 'failed' || unhandledErrors.length > 0 || modules.some((m) => !m.ok())) markRunFailed()
  }
}
