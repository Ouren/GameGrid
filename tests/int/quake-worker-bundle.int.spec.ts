/**
 * Every worker-thread entry in src/jobs/workers, bundled as scripts/prepare-standalone.mjs does it,
 * takes its code from src/engine/ and src/jobs/workers/ only: pure CPU work, with no sharp, payload or
 * @/storage (file access stays with the caller).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const FOLDER = path.join(ROOT, 'src', 'jobs', 'workers')
const entries = fs.readdirSync(FOLDER).filter((f) => f.endsWith('.worker.ts'))
const ALLOWED = /^src\/(engine|jobs\/workers)\//

async function bundle(entryPoint: string) {
  return build({
    absWorkingDir: ROOT,
    entryPoints: [entryPoint],
    outfile: path.join(os.tmpdir(), 'gg-worker-bundle-never-written', 'out.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    write: false,
    metafile: true,
    logLevel: 'silent',
  })
}

describe('worker bundles', () => {
  it('covers the FBX and the Quake worker', () => {
    expect(entries).toEqual(expect.arrayContaining(['fbxScan.worker.ts', 'quakeMap.worker.ts']))
  })

  // The thumbnail is drawn in the Quake worker and encoded by its caller (docs/engines/quake.md §2.10).
  it('the Quake worker carries the rasterizer and not sharp', async () => {
    const result = await bundle(path.join(FOLDER, 'quakeMap.worker.ts'))
    const inputs = Object.keys(result.metafile.inputs)
    expect(inputs).toContain('src/engine/quake/thumbnail.ts')
    expect(inputs.filter((f) => /(^|\/)(node_modules\/(sharp|@img)\/|analysis\/)/.test(f))).toEqual([])
    const imports = [...Object.values(result.metafile.inputs), ...Object.values(result.metafile.outputs)].flatMap((o) => o.imports.map((i) => i.path))
    expect(imports.filter((p) => /sharp|@img/.test(p))).toEqual([])
    expect(result.outputFiles[0]!.text).not.toMatch(/sharp|@img\//)
  })

  it.each(entries)('%s takes only engine and worker sources, and imports only Node built-ins', async (name) => {
    const result = await bundle(path.join(FOLDER, name))
    expect(result.warnings).toEqual([])
    const inputs = Object.keys(result.metafile.inputs)
    expect(inputs).toContain(`src/jobs/workers/${name}`)
    expect(inputs.filter((f) => !ALLOWED.test(f))).toEqual([])
    const external = Object.values(result.metafile.outputs).flatMap((o) => o.imports.map((i) => i.path))
    expect(external.filter((p) => !p.startsWith('node:'))).toEqual([])
    const code = result.outputFiles[0]!.text
    for (const forbidden of [/require\(["']sharp/, /require\(["']payload/, /@\/storage/, /require\(["'](node:)?fs/]) expect(code).not.toMatch(forbidden)
  })
})
