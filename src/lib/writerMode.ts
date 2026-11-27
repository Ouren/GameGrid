/** The server's exit code when its database writer cannot start: the app's error box names that cause. */
export const WRITER_FAILED_EXIT = 70

export interface StartHost {
  /** Calls `done` once the text has left the process. */
  write: (text: string, done: () => void) => void
  exit: (code: number) => void
}

const processHost: StartHost = { write: (text, done) => void process.stderr.write(text, done), exit: (code) => process.exit(code) }

/**
 * Runs the writer's start-up. If it fails in production, the server says why and exits: Payload
 * would otherwise start again on every health check, leaving each try's database connection open,
 * and the user would only be told that the server did not answer. Elsewhere the error is passed on.
 */
export async function startWriter(start: () => Promise<void>, env: { NODE_ENV?: string } = process.env, host: StartHost = processHost): Promise<void> {
  try {
    await start()
  } catch (error) {
    if (env.NODE_ENV !== 'production') throw error
    const reason = error instanceof Error ? error.message : String(error)
    await new Promise<void>((resolve) => {
      host.write(`[db] GameGrid cannot start: the database writer could not start. ${reason}\n`, resolve)
      setTimeout(resolve, 2000).unref?.() // a pipe nobody reads must not keep the server up
    })
    host.exit(WRITER_FAILED_EXIT)
    throw error // reached only if the exit does not end the process
  }
}

/** Start-up is refused because of an environment setting. Its message is meant for the user. */
export class WriterModeError extends Error {
  constructor() {
    super('GG_SINGLE_WRITER=off is for development only: without the single writer, saved changes can be lost. Remove it from the environment and start GameGrid again.')
    this.name = 'WriterModeError'
  }
}

/**
 * Whether write transactions go through the single writer (singleWriter.ts): always, unless
 * GG_SINGLE_WRITER=off in development or tests. Without it, writes are not queued, a failed
 * statement does not end its transaction (writes can be lost or half saved) and long indexes can
 * crash. The packaged server inherits the computer's environment, so in production the switch stops
 * start-up instead.
 */
export function singleWriterEnabled(env: { NODE_ENV?: string; GG_SINGLE_WRITER?: string }): boolean {
  if (env.GG_SINGLE_WRITER !== 'off') return true
  if (env.NODE_ENV === 'production') throw new WriterModeError()
  return false
}
