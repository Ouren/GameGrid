/**
 * Time limits for the 50k and *-scale tests. The correctness checks in those tests never change; only the clock does.
 *
 *  - GG_PERF=1 (a performance run, on a quiet machine): the real target is the limit.
 *  - otherwise: five times the target. A full test run, or a shared CI runner, loads the machine enough to miss a tight
 *    limit, while a real regression (an N+1 query, a quadratic loop) is far more than five times slower.
 */
export const PERF = process.env.GG_PERF === '1'

/** The limit to assert, in milliseconds, for a performance target. */
export const perfBudget = (targetMs: number): number => (PERF ? targetMs : targetMs * 5)
