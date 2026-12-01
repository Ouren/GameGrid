/**
 * Runs the content check (./githubContent.ts) in a worker thread of its own, with a time and a
 * memory limit, so hostile text can't stall the main process. Anything but a well-formed answer in
 * time refuses the write.
 */
import { Worker } from 'node:worker_threads'
import { z } from 'zod'

import type { ContentCheck } from './githubWrites'

export const CONTENT_CHECK_MS = 5000
const MAX_MEMORY_MB = 256

const answerSchema = z.discriminatedUnion('ok', [z.object({ ok: z.literal(true), warnings: z.array(z.string()) }), z.object({ ok: z.literal(false) })])

export function createWorkerContentCheck(workerFile: string, opts: { timeoutMs?: number } = {}): ContentCheck {
  return (request) =>
    new Promise((resolve) => {
      let worker: Worker | undefined
      let timer: ReturnType<typeof setTimeout> | undefined
      let done = false
      const finish = (answer: z.infer<typeof answerSchema>) => {
        if (done) return
        done = true
        clearTimeout(timer)
        void worker?.terminate()
        resolve(answer)
      }
      const refuse = () => finish({ ok: false })
      try {
        worker = new Worker(workerFile, { resourceLimits: { maxOldGenerationSizeMb: MAX_MEMORY_MB } })
        timer = setTimeout(refuse, opts.timeoutMs ?? CONTENT_CHECK_MS)
        worker.on('message', (message) => {
          const answer = answerSchema.safeParse(message)
          if (answer.success) finish(answer.data)
          else refuse()
        })
        worker.on('error', refuse)
        worker.on('exit', refuse)
        worker.postMessage(request)
      } catch {
        refuse()
      }
    })
}
