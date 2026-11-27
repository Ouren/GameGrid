/**
 * Plain text for logs/server.log. Payload's logger colours its output even into a file (colorize is fixed on in
 * payload/dist/utilities/logger.js, and no environment variable overrides it), so the codes are removed where the
 * file is written. This covers whatever else the server's output is coloured by.
 */
import { Transform } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { stripVTControlCharacters } from 'node:util'

/** A longer unfinished line is written as it is, so that output without newlines is neither held nor grown for ever. */
const MAX_HELD = 64 * 1024

/** One stream per source (stdout, stderr). Whole lines only, so that a code cut across two chunks is still seen. */
export function plainText(): Transform {
  const decoder = new StringDecoder('utf8')
  let held = ''
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      held += decoder.write(chunk)
      const end = held.length > MAX_HELD ? held.length : held.lastIndexOf('\n') + 1
      const whole = held.slice(0, end)
      held = held.slice(end)
      done(null, whole ? stripVTControlCharacters(whole) : undefined)
    },
    flush(done) {
      const rest = held + decoder.end()
      done(null, rest ? stripVTControlCharacters(rest) : undefined)
    },
  })
}
