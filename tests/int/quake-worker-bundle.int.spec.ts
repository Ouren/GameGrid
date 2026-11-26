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
/**
 * More a worker may take, by name, each still pure CPU work with no file access. The Markdown worker
 * (T2, docs/contracts/tasks-t2.md §6) maps issue text onto the note allowlist: its mapping in
 * src/tasks, the allowlist in src/model/noteBody.ts (with zod), and the micromark GFM parser.
 */
const EXTRA: Record<string, RegExp> = {
  'markdown.worker.ts':
    /^(src\/tasks\/(markdown|markdownParse|markdownGuard|remoteText|constants)\.ts|src\/model\/noteBody\.ts|node_modules\/(zod|micromark|micromark-[^/]+|mdast-util-[^/]+|unist-util-[^/]+|character-entities|decode-named-character-reference|ccount|devlop|markdown-table|zwitch|longest-streak)\/)/,
}

/**
 * The built-in modules each worker may import, written with the node: prefix. Everything else is
 * refused, so that child_process, net, http, fs and the like cannot arrive with a new import or a new
 * dependency. A new worker starts with nothing here, and fails until its needs are named.
 */
const BUILTINS: Record<string, readonly string[]> = {
  'fbxScan.worker.ts': ['node:worker_threads', 'node:zlib'],
  'markdown.worker.ts': ['node:worker_threads'],
  'quakeMap.worker.ts': ['node:worker_threads'],
}

/** The imports left in a worker's bundle that it may not have. */
const strayExternals = (name: string, external: string[]): string[] => [...new Set(external.filter((p) => !(BUILTINS[name] ?? []).includes(p)))]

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

  // A probe, bundled the same way: the rule must catch what a worker has no business importing.
  it.each(['node:child_process', 'child_process', 'node:net', 'node:http', 'node:fs/promises', 'node:vm', 'node:zlib'])('a worker that is not allowed %s is refused for importing it', async (module) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-worker-probe-'))
    try {
      const entry = path.join(dir, 'probe.worker.ts')
      fs.writeFileSync(entry, `import * as m from '${module}'\nimport { parentPort } from 'node:worker_threads'\nparentPort?.postMessage(Object.keys(m).length)\n`)
      const result = await bundle(entry)
      const external = Object.values(result.metafile.outputs).flatMap((o) => o.imports.map((i) => i.path))
      expect(strayExternals('quakeMap.worker.ts', external)).toEqual([module])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the Markdown worker carries the parser and the allowlist, and never payload or storage', async () => {
    const result = await bundle(path.join(FOLDER, 'markdown.worker.ts'))
    const inputs = Object.keys(result.metafile.inputs)
    expect(inputs).toEqual(expect.arrayContaining(['src/tasks/markdownParse.ts', 'src/model/noteBody.ts']))
    expect(inputs.filter((f) => /(^|\/)(node_modules\/(payload|@payloadcms|sharp|@img)\/|src\/(storage|github|collections)\/)/.test(f))).toEqual([])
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

  it.each(entries)('%s takes only the sources and the Node built-ins it is allowed', async (name) => {
    const result = await bundle(path.join(FOLDER, name))
    expect(result.warnings).toEqual([])
    const inputs = Object.keys(result.metafile.inputs)
    expect(inputs).toContain(`src/jobs/workers/${name}`)
    expect(inputs.filter((f) => !ALLOWED.test(f) && !EXTRA[name]?.test(f))).toEqual([])
    const external = Object.values(result.metafile.outputs).flatMap((o) => o.imports.map((i) => i.path))
    expect(strayExternals(name, external)).toEqual([])
    const code = result.outputFiles[0]!.text
    for (const forbidden of [/require\(["']sharp/, /require\(["']payload/, /@\/storage/, /require\(["'](node:)?fs/, /getBuiltinModule/, /process\.binding/]) expect(code).not.toMatch(forbidden)
  })
})
