/**
 * The Quake readers run in a browser Web Worker (docs/engines/quake.md §2.1). This bundles them for
 * the browser and checks that nothing from Node or from outside src/engine/ comes along, and that
 * the output has no guard or global that breaks inside a packaged worker. Also covers isWorkerScope.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { build, type BuildResult } from 'esbuild'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { isWorkerScope } from '@/engine/workerScope'

const ROOT = process.cwd()
const ENTRIES = ['src/engine/quake/index.ts', 'src/engine/workerScope.ts']

const FORBIDDEN: [string, RegExp][] = [
  ['typeof window', /typeof window\b/],
  ['Buffer', /\bBuffer\b/],
  ['process', /\bprocess\./],
  ['__dirname', /__dirname/],
]
const scan = (code: string): string[] => FORBIDDEN.filter(([, re]) => re.test(code)).map(([name]) => name)

/**
 * The output scan only sees a few names, and TypeScript has the DOM lib on, so the sources are also
 * read as syntax trees (comments never count). Any use of these names fails, as an identifier or as
 * a whole string, such as `globalThis['process']`.
 */
const FORBIDDEN_NAMES = new Set(['window', 'document', 'localStorage', 'navigator', 'self', 'process', 'global', '__filename', '__dirname', 'setImmediate', 'require', 'Buffer'])
/** isWorkerScope asks whether a scope has a document, by name. */
const ALLOWED_STRINGS = new Map([['src/engine/workerScope.ts', new Set(['document'])]])

/** `file` is relative to the repository, with forward slashes. */
function scanSource(code: string, file: string): string[] {
  const found = new Set<string>()
  const checkSpecifier = (specifier: string) => {
    const target = specifier.startsWith('.') ? path.posix.join(path.posix.dirname(file), specifier) : specifier.replace(/^@\//, 'src/')
    if (target === 'src/storage' || target.startsWith('src/storage/')) found.add('@/storage')
  }
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && FORBIDDEN_NAMES.has(node.text)) found.add(node.text)
    if (ts.isStringLiteralLike(node)) {
      checkSpecifier(node.text)
      if (FORBIDDEN_NAMES.has(node.text) && !ALLOWED_STRINGS.get(file)?.has(node.text)) found.add(node.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS))
  return [...found]
}

/** Every bundled input, plus every file of the folder: a file of types only is no bundle input. */
function sourceFiles(inputs: string[]): string[] {
  const folder = 'src/engine/quake'
  const listed = fs.readdirSync(path.join(ROOT, folder), { recursive: true, encoding: 'utf8' })
  const files = listed.filter((name) => name.endsWith('.ts')).map((name) => `${folder}/${name.replaceAll('\\', '/')}`)
  return [...new Set([...inputs, ...files])]
}

function bundle(entryPoints: string[]) {
  return build({
    absWorkingDir: ROOT,
    entryPoints,
    outdir: path.join(os.tmpdir(), 'gg-quake-bundle-never-written'),
    platform: 'browser',
    format: 'esm',
    bundle: true,
    minify: true,
    write: false,
    metafile: true,
    tsconfig: path.join(ROOT, 'tsconfig.json'),
    logLevel: 'silent',
  })
}

const outputText = (r: BuildResult<{ write: false }>) => r.outputFiles.map((f) => f.text).join('\n')

describe('browser bundle of the Quake readers and workerScope', () => {
  let result: Awaited<ReturnType<typeof bundle>>
  beforeAll(async () => {
    // Rejects on any import that does not resolve for the browser, Node builtins included.
    result = await bundle(ENTRIES)
  })

  it('bundles both entry points without warnings', () => {
    expect(result.warnings).toEqual([])
    expect(result.outputFiles).toHaveLength(ENTRIES.length)
    expect(outputText(result).length).toBeGreaterThan(0)
    for (const entry of ENTRIES) expect(Object.keys(result.metafile!.inputs)).toContain(entry)
  })

  it('takes every input from src/engine/ and leaves nothing external', () => {
    const inputs = Object.entries(result.metafile!.inputs)
    expect(inputs.map(([file]) => file).filter((file) => !file.startsWith('src/engine/'))).toEqual([])
    const external = inputs.flatMap(([, input]) => input.imports.filter((i) => i.external).map((i) => i.path))
    expect(external).toEqual([])
    expect(Object.values(result.metafile!.outputs).flatMap((o) => o.imports)).toEqual([])
  })

  it('includes the pixel and palette readers, through the index', () => {
    const inputs = Object.keys(result.metafile!.inputs)
    expect(inputs).toContain('src/engine/quake/pixels.ts')
    expect(inputs).toContain('src/engine/quake/palette.ts')
  })

  it('has no window guard, Buffer, process or __dirname in the output', () => {
    expect(scan(outputText(result))).toEqual([])
  })

  it('uses no DOM or Node name and nothing from @/storage in any source file', () => {
    const files = sourceFiles(Object.keys(result.metafile!.inputs))
    expect(files).toContain('src/engine/quake/types.ts')
    const broken = files.flatMap((file) => scanSource(fs.readFileSync(path.join(ROOT, file), 'utf8'), file).map((name) => `${file}: ${name}`))
    expect(broken).toEqual([])
  })

  it('leaves no run-time require or dynamic import', () => {
    expect(outputText(result)).not.toMatch(/\brequire\(|\bimport\(/)
  })
})

describe('browser bundle of the map viewer worker', () => {
  const WORKER = 'src/components/preview/quake/quakeViewer.worker.ts'
  let result: Awaited<ReturnType<typeof bundle>>
  beforeAll(async () => {
    result = await bundle([WORKER])
  })

  it('takes nothing but the worker file itself and src/engine/, and leaves nothing external', () => {
    const inputs = Object.entries(result.metafile!.inputs)
    expect(result.warnings).toEqual([])
    expect(inputs.map(([file]) => file).filter((file) => !file.startsWith('src/engine/'))).toEqual([WORKER])
    expect(inputs.map(([file]) => file)).toContain('src/engine/quake/viewerScene.ts')
    expect(inputs.flatMap(([, input]) => input.imports.filter((i) => i.external).map((i) => i.path))).toEqual([])
  })

  it('has no window guard, Node global, require or dynamic import, and uses no DOM or Node name of its own', () => {
    expect(scan(outputText(result))).toEqual([])
    expect(outputText(result)).not.toMatch(/require\(|import\(/)
    expect(scanSource(fs.readFileSync(path.join(ROOT, WORKER), 'utf8'), WORKER)).toEqual([])
  })
})

describe('negative control: the checks can fail', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-quake-control-'))
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

  const write = (name: string, code: string) => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, code)
    return file
  }

  it.each(['node:fs', 'fs', 'node:path'])('a bundle that imports %s fails to build', async (specifier) => {
    const file = write(`imports-${specifier.replace(/\W/g, '-')}.ts`, `import * as m from '${specifier}'\nexport const x = m\n`)
    await expect(bundle([file])).rejects.toThrow(/Could not resolve/)
  })

  it('the output scan catches a window guard and Node globals after minifying', async () => {
    const file = write(
      'globals.ts',
      [
        "export const a = () => (typeof window === 'undefined' ? 1 : 2)",
        'export const b = () => Buffer.from([1])',
        'export const c = () => process.env.X',
        'export const d = () => __dirname',
        '',
      ].join('\n'),
    )
    expect(scan(outputText(await bundle([file])))).toEqual(['typeof window', 'Buffer', 'process', '__dirname'])
  })

  it.each<[string, string[]]>([
    ['export const a = () => window.devicePixelRatio', ['window']],
    ["export const a = () => document.createElement('canvas')", ['document']],
    ["export const a = () => localStorage.getItem('a')", ['localStorage']],
    ['export const a = () => navigator.userAgent', ['navigator']],
    ['export const a = () => self.origin', ['self']],
    ["export const a = () => (typeof process === 'object' ? process?.env.HOME : globalThis['process'])", ['process']],
    ['export const a = () => process?.platform', ['process']],
    ['export const a = () => __filename', ['__filename']],
    ['export const a = () => global.x', ['global']],
    ['export const a = () => setImmediate(() => 1)', ['setImmediate']],
    ["export const a = () => require('x')", ['require']],
    ['export const a = () => typeof globalThis.window', ['window']],
    ["export const a = () => 'document' in globalThis", ['document']],
    ["import type * as S from '@/storage'\nexport type A = typeof S", ['@/storage']],
    ["export type { X } from '@/storage/x'", ['@/storage']],
    ["export type A = import('../../storage/x').X", ['@/storage']],
  ])('the source scan catches %j', (code, names) => {
    expect(scanSource(code, 'src/engine/quake/probe.ts')).toEqual(names)
  })

  it('the source scan skips comments and longer names, and allows only the one string in workerScope', () => {
    const code = "// window.document, process.env\n/* require('x') */\nexport const a = (windowSize: number) => [windowSize, new ArrayBuffer(1), 'the document']\n"
    expect(scanSource(code, 'src/engine/quake/probe.ts')).toEqual([])
    expect(scanSource("export const a = 'document'", 'src/engine/workerScope.ts')).toEqual([])
    expect(scanSource("export const a = ['window', document]", 'src/engine/workerScope.ts')).toEqual(['window', 'document'])
  })

  it('the output scan allows ArrayBuffer', async () => {
    const file = write('array-buffer.ts', 'export const a = () => new ArrayBuffer(8)\nexport const b = (x: unknown) => x instanceof SharedArrayBuffer\n')
    expect(scan(outputText(await bundle([file])))).toEqual([])
  })
})

describe('isWorkerScope', () => {
  class FakeWorkerGlobalScope {}

  it('is true for a scope with WorkerGlobalScope and no document', () => {
    expect(isWorkerScope({ WorkerGlobalScope: FakeWorkerGlobalScope })).toBe(true)
  })

  it('stays true in a worker where a build step left a window name behind', () => {
    expect(isWorkerScope({ WorkerGlobalScope: FakeWorkerGlobalScope, window: {} })).toBe(true)
  })

  it('sees names inherited from the prototype chain', () => {
    expect(isWorkerScope(Object.create({ WorkerGlobalScope: FakeWorkerGlobalScope }) as object)).toBe(true)
    const page = Object.create({ document: {} }) as Record<string, unknown>
    page.WorkerGlobalScope = FakeWorkerGlobalScope
    expect(isWorkerScope(page)).toBe(false)
  })

  it('is false for a page, a scope with both, and a plain scope', () => {
    expect(isWorkerScope({ document: {}, window: {} })).toBe(false)
    expect(isWorkerScope({ WorkerGlobalScope: FakeWorkerGlobalScope, document: {} })).toBe(false)
    expect(isWorkerScope({ window: {} })).toBe(false)
    expect(isWorkerScope({})).toBe(false)
  })

  it('is false in the Node test process by default', () => {
    expect(isWorkerScope()).toBe(false)
  })
})
