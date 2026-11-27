/**
 * What the app does when its server cannot start. Kept apart from main.ts, without Electron, so it
 * can be tested.
 */

import { WRITER_FAILED_EXIT, WriterModeError } from '../src/lib/writerMode'

export class ServerStoppedError extends Error {
  constructor(readonly code: number) {
    super(`the server stopped while starting (exit code ${code})`)
    this.name = 'ServerStoppedError'
  }
}

/**
 * Resolves with the health answer, or rejects as soon as the server stops. A failed database upgrade
 * stops the server (Payload exits), and waiting out the health timeout would only hide that.
 */
export function healthOrExit<T>(health: Promise<T>, exited: Promise<number>): Promise<T> {
  return Promise.race([
    health,
    exited.then((code): never => {
      throw new ServerStoppedError(code)
    }),
  ])
}

/** The error box. It names the log, and never quotes it: it can hold paths. */
export function startupFailure(error: unknown, logFile: string): { title: string; message: string } {
  // Refused before the server was started: there may be no log yet, and nothing in it to add.
  if (error instanceof WriterModeError) return { title: 'GameGrid could not start', message: `GameGrid could not start.

${error.message}` }
  const what =
    error instanceof ServerStoppedError && error.code === WRITER_FAILED_EXIT
      ? 'GameGrid could not start: the part that saves to your database could not start, so nothing could be saved.\n\nTry starting GameGrid again. If this keeps happening, reinstall GameGrid.'
      : error instanceof ServerStoppedError
        ? 'GameGrid could not start: its server stopped while starting up.\n\nIf this happened while your database was being upgraded, the upgrade step that failed was undone, and GameGrid will not run on a half-upgraded database. A full disk is one possible cause.'
        : 'GameGrid could not start: its server did not answer.'
  return { title: 'GameGrid could not start', message: `${what}\n\nDetails are in the log:\n${logFile}` }
}
