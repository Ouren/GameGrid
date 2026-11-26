/**
 * The one rule for "must this connection be replaced?", in plain JavaScript so that the writer
 * thread (writerWorker.mjs) and recoveringClient.ts use the same function.
 */

/**
 * A constraint violation ends its own statement; any other failure may not.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export const mayPoison = (error) => {
  const code = /** @type {{ code?: unknown } | null | undefined} */ (error)?.code
  return !(typeof code === 'string' && (code.startsWith('SQLITE_CONSTRAINT') || code === 'CLIENT_CLOSED'))
}
