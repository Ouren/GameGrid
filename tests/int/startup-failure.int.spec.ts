/** The app's side of a server that cannot start, such as after a failed database upgrade (electron/startup.ts). */
import { describe, expect, it } from 'vitest'

import { healthOrExit, ServerStoppedError, startupFailure } from '../../electron/startup'

const never = <T>() => new Promise<T>(() => undefined)

describe('starting the server', () => {
  it('fails as soon as the server stops, without waiting for the health check to give up', async () => {
    let stop!: (code: number) => void
    const waiting = healthOrExit(never(), new Promise<number>((resolve) => (stop = resolve)))
    stop(1)
    await expect(waiting).rejects.toThrow(ServerStoppedError)
  })

  it('answers with the health check while the server runs, and passes its failure on', async () => {
    await expect(healthOrExit(Promise.resolve({ ok: true }), never())).resolves.toEqual({ ok: true })
    await expect(healthOrExit(Promise.reject(new Error('timed out')), never())).rejects.toThrow('timed out')
  })

  it('says plainly what happened and where the log is, without quoting the error', () => {
    const stopped = startupFailure(new ServerStoppedError(1), 'C:/data/logs/server.log')
    expect(stopped.title).toBe('GameGrid could not start')
    expect(stopped.message).toContain('its server stopped while starting up')
    expect(stopped.message).toContain('will not run on a half-upgraded database')
    expect(stopped.message).toContain('C:/data/logs/server.log')
    const silent = startupFailure(new Error('fetch failed for C:/secret/place'), 'C:/data/logs/server.log')
    expect(silent.message).toContain('did not answer')
    expect(silent.message).not.toContain('secret')
  })
})
