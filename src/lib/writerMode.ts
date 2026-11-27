/**
 * Whether write transactions go through the single writer (singleWriter.ts): always, unless
 * GG_SINGLE_WRITER=off in development or tests. Without it, writes are not queued, a failed
 * statement does not end its transaction (writes can be lost or half saved) and long indexes can
 * crash. The packaged server inherits the computer's environment, so in production the switch stops
 * start-up instead.
 */
export function singleWriterEnabled(env: { NODE_ENV?: string; GG_SINGLE_WRITER?: string }): boolean {
  if (env.GG_SINGLE_WRITER !== 'off') return true
  if (env.NODE_ENV === 'production') {
    throw new Error('GG_SINGLE_WRITER=off is for development only: without the single writer, saved changes can be lost. Remove it from the environment and start GameGrid again.')
  }
  return false
}
