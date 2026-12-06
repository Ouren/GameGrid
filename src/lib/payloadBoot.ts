import { getPayload, type Payload } from 'payload'

import config from '@/payload.config'

export async function bootPayload(): Promise<Payload> {
  return getPayload({ config: await config })
}
