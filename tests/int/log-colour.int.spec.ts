/**
 * The app log is read as plain text (Settings > Diagnostics, "Copy to clipboard", the file itself). Payload's logger
 * always colours its output, even into a file, so the codes are removed where the file is written (electron/plainLog.ts)
 * and again where the log is read (src/runtime/logs.ts), which also covers lines an older version wrote.
 */
import { describe, expect, it } from 'vitest'

import { plainText } from '../../electron/plainLog'
import { readLogTail, redactLine, type TailReader } from '@/runtime/logs'

const ESC = '\u001b'
/** A line exactly as Payload's logger writes it. */
const COLOURED = `[19:32:27] ${ESC}[32mINFO${ESC}[39m: ${ESC}[36mMigrating: 20261126_065515_remote_items_body_doc${ESC}[39m`
const PLAIN = '[19:32:27] INFO: Migrating: 20261126_065515_remote_items_body_doc'
const ctx = { secrets: ['main-token-value-123'], home: '/home/sam', foldCase: false }

/** What the log file receives when the server's output arrives in these pieces. */
async function written(chunks: (string | Buffer)[]): Promise<string> {
  const stream = plainText()
  const out: Buffer[] = []
  stream.on('data', (d: Buffer | string) => out.push(Buffer.from(d)))
  const ended = new Promise((resolve) => stream.on('end', resolve))
  for (const c of chunks) stream.write(c)
  stream.end()
  await ended
  return Buffer.concat(out).toString('utf8')
}

describe('writing the server log', () => {
  it('writes coloured lines as plain text', async () => {
    expect(await written([`${COLOURED}\n${COLOURED}\n`])).toBe(`${PLAIN}\n${PLAIN}\n`)
  })

  it('removes a code however the output is cut into pieces, also inside a multi-byte character', async () => {
    const bytes = Buffer.from(`▲ Next.js ${ESC}[1m✓${ESC}[22m ready\r\nsecond ${ESC}[33mline${ESC}[39m\n`)
    for (let cut = 1; cut < bytes.length; cut++) {
      expect(await written([bytes.subarray(0, cut), bytes.subarray(cut)]), `cut at byte ${cut}`).toBe('▲ Next.js ✓ ready\r\nsecond line\n')
    }
  })

  it('keeps a last line that has no newline', async () => {
    expect(await written([`first\n${ESC}[31mdied here${ESC}[39m`])).toBe('first\ndied here')
  })

  it('does not hold back a very long line without a newline for ever', async () => {
    const stream = plainText()
    let seen = 0
    stream.on('data', (d: Buffer | string) => (seen += d.length))
    stream.write('x'.repeat(200_000))
    await new Promise((resolve) => setImmediate(resolve))
    expect(seen).toBeGreaterThan(0)
  })
})

describe('reading the server log', () => {
  it('strips colour codes from lines already in the file', async () => {
    const read: TailReader = async () => ({ text: `${COLOURED}\n`, partial: false, sizeBytes: 90 })
    expect((await readLogTail({ part: 'server', read, context: ctx })).lines).toEqual([PLAIN])
  })

  it('strips them before redacting, so a code cannot split a secret or the home folder', () => {
    expect(redactLine(`token main-token-${ESC}[36mvalue-123${ESC}[39m in /home/${ESC}[1msam${ESC}[22m/game`, ctx)).toBe('token [redacted] in ~/game')
  })
})
