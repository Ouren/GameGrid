// Source of a watchdog thread, started with eval. It lives in src/storage because it writes to a
// file descriptor (the process's own stderr), and only this folder uses node:fs.

/**
 * The limits the process puts on itself, on a thread of their own: the reader can loop without ever
 * letting a timer of its own thread run. It ends the process past the memory cap (saying so on
 * stderr), and past its lifetime, so one left behind by a server that died does not run on.
 */
export const PROCESS_WATCHDOG = `
const { workerData } = require('node:worker_threads')
const fs = require('node:fs')
const until = Date.now() + workerData.lifetimeMs
setInterval(() => {
  const over = process.memoryUsage.rss() > workerData.maxRssBytes
  if (over) fs.writeSync(2, workerData.marker)
  if (over || Date.now() > until) process.kill(process.pid, 'SIGKILL')
}, 100)
`
