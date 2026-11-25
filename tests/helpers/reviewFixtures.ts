import fs from 'fs'
import os from 'os'
import path from 'path'
import { getPayload, Payload } from 'payload'

/** A temp database for one test file. Call before importing the Payload config. */
export function tempDb(prefix: string): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  process.env.DATABASE_URL = `file:${path.join(tmp, 'test.db').replaceAll(path.sep, '/')}`
  process.env.PAYLOAD_SECRET ||= 'test-secret'
  return tmp
}

export async function boot(): Promise<Payload> {
  const { default: config } = await import('@/payload.config')
  return getPayload({ config: await config })
}

let counter = 0

/** A `files` record as the indexer would write it. */
export function mkFile(payload: Payload, over: Record<string, unknown> = {}) {
  const n = ++counter
  const name = (over.name as string | undefined) ?? `file${n}.glb`
  return payload.create({
    collection: 'files',
    data: {
      sourceId: 's1',
      relPath: (over.relPath as string | undefined) ?? `dir/${name}`,
      identityKey: `${name}-${n}`,
      name,
      ext: name.split('.').pop() ?? '',
      kind: 'file',
      class: 'asset',
      assetType: 'gltf',
      size: 100,
      mtimeMs: 1,
      checksum: `sha256:${String(n).padStart(64, '0')}`,
      status: 'present',
      firstSeenAt: 'x',
      lastSeenAt: 'x',
      ...over,
    } as never,
  })
}

/** Creates n files one after another (parallel creates collide on SQLite's write lock). */
export async function mkFiles(payload: Payload, n: number, over: Record<string, unknown> = {}) {
  const out = []
  for (let i = 0; i < n; i++) out.push(await mkFile(payload, over))
  return out
}

export async function mkVersion(payload: Payload, assetId: number | string, fileIds: (number | string)[], over: Record<string, unknown> = {}) {
  return payload.create({ collection: 'versions', data: { asset: assetId, files: fileIds.map(Number), ...over } as never })
}

export async function mkAsset(payload: Payload, name = 'Hero') {
  const project = await payload.create({ collection: 'projects', data: { name: `p-${name}-${++counter}` } })
  return payload.create({ collection: 'assets', data: { project: project.id, name, assetType: 'character', status: 'todo' } })
}

/** Counts payload.find calls per collection while `fn` runs. */
export async function countFinds<T>(payload: Payload, fn: () => Promise<T>): Promise<{ result: T; finds: Record<string, number> }> {
  const finds: Record<string, number> = {}
  const holder = payload as unknown as { find: typeof payload.find }
  const orig = holder.find.bind(payload)
  holder.find = ((args: { collection: string }) => {
    finds[args.collection] = (finds[args.collection] ?? 0) + 1
    return orig(args as never)
  }) as typeof payload.find
  try {
    return { result: await fn(), finds }
  } finally {
    holder.find = orig as typeof payload.find
  }
}

/**
 * Runs fn up to `runs` times (stopping early once a run is within goodEnoughMs) and returns the fastest
 * time in ms with that run's result. A time budget is
 * about what the code can do, not about how busy the machine is: in the full test run many workers share
 * the CPU, so one slow run proves nothing, but three slow runs in a row would.
 */
export async function fastestOf<T>(fn: () => Promise<T>, runs = 3, goodEnoughMs = Infinity): Promise<{ ms: number; result: T }> {
  let best: { ms: number; result: T } | undefined
  for (let i = 0; i < runs; i++) {
    const t = performance.now()
    const result = await fn()
    const ms = performance.now() - t
    if (!best || ms < best.ms) best = { ms, result }
    if (best.ms <= goodEnoughMs) break
  }
  return best!
}
