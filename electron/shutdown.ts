/**
 * Stops the server when the app quits: asks it to finish its writes and exit, and kills it if it
 * does not. Kept apart from main.ts, without Electron, so it can be tested.
 */
import { SERVER_STOP_MS, SHUTDOWN_MESSAGE } from '../src/desktop/lifecycle'

export interface StoppableServer {
  postMessage(message: unknown): void
  kill(): boolean
}

export type ServerStop = { how: 'exited'; code: number } | { how: 'killed' }

export function stopServer(server: StoppableServer, exited: Promise<number>, capMs: number = SERVER_STOP_MS): Promise<ServerStop> {
  return new Promise((resolve) => {
    let settled = false
    const kill = () => {
      if (settled) return
      settled = true
      server.kill()
      resolve({ how: 'killed' })
    }
    const timer = setTimeout(kill, capMs)
    void exited.then((code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ how: 'exited', code })
    })
    try {
      server.postMessage(SHUTDOWN_MESSAGE)
    } catch {
      clearTimeout(timer)
      kill()
    }
  })
}
