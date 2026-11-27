import { PassThrough, type Transform } from 'node:stream'

export function plainText(): Transform {
  return new PassThrough()
}
