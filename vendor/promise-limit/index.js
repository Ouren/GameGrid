'use strict'
// Written for GameGrid from promise-limit's documented API (README / index.d.ts), not its code.
// limit(concurrency) returns run(fn): calls fn() with at most `concurrency` running at once, in
// call order, and resolves or rejects with fn's result. 0 or undefined means no limit.
function limitFactory(concurrency) {
  const max = concurrency > 0 ? concurrency : Infinity
  const waiting = []
  let running = 0

  function next() {
    if (running >= max || waiting.length === 0) return
    const job = waiting.shift()
    running++
    let p
    try {
      p = Promise.resolve(job.fn())
    } catch (err) {
      p = Promise.reject(err)
    }
    p.then(job.resolve, job.reject).finally(() => {
      running--
      next()
    })
  }

  function run(fn) {
    return new Promise((resolve, reject) => {
      waiting.push({ fn, resolve, reject })
      next()
    })
  }

  // Maps items with mapper under the same limit; on the first rejection no further mapper calls start.
  run.map = function map(items, mapper) {
    let failed = false
    return Promise.all(
      items.map((item) =>
        run(() => {
          if (failed) return Promise.reject(new Error('promise-limit: map aborted after an earlier rejection'))
          return Promise.resolve(mapper(item)).catch((err) => {
            failed = true
            throw err
          })
        }),
      ),
    )
  }

  Object.defineProperty(run, 'queue', { get: () => waiting.length })
  return run
}

module.exports = limitFactory
module.exports.default = limitFactory
