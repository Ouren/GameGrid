/**
 * Every worker-thread entry in src/jobs/workers, bundled as scripts/prepare-standalone.mjs does it,
 * takes its code from src/engine/ and src/jobs/workers/ only: pure CPU work, with no sharp, payload or
 * @/storage (file access stays with the caller).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { build } from 'esbuild'
import ts from 'typescript'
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
  // The git worker reads repositories itself, through the read-only, root-confined fs of
  // src/storage/gitFs.ts, with isomorphic-git. It takes no database, network or other storage code.
  'git.worker.ts': /^(src\/git\/(scan|refs|repo|handle|types|task)\.ts|src\/storage\/(gitFs|paths|types|processWatchdog)\.ts|src\/lib\/codeFiles\.ts|node_modules\/(isomorphic-git|async-lock|clean-git-ref|crc-32|pako|pify|diff3)\/)/,
  // Main's content check on a GitHub write (bundled by scripts/build-electron.mjs, inlined, so no package
  // ships beside it; its licences come from that bundle's metafile): the check, the invisible-text rule,
  // and the same micromark GFM parser as the Markdown worker, with nothing else.
  'githubContent.worker.ts':
    /^(src\/desktop\/githubContent\.ts|src\/github\/invisibleText\.ts|src\/tasks\/markdownParse\.ts|node_modules\/(micromark|micromark-[^/]+|mdast-util-[^/]+|unist-util-[^/]+|character-entities|decode-named-character-reference|ccount|devlop|markdown-table|zwitch|longest-streak)\/)/,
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
  'githubContent.worker.ts': ['node:worker_threads'],
  // `crypto` without the prefix is isomorphic-git's own import.
  'git.worker.ts': ['node:worker_threads', 'node:fs', 'node:path', 'node:crypto', 'node:zlib', 'crypto'],
  'quakeMap.worker.ts': ['node:worker_threads'],
}

/** The one worker that reads files itself, through the read-only fs of src/storage/gitFs.ts. */
const READS_FILES = 'git.worker.ts'
const refusedText = (name: string, code: string): string[] =>
  FORBIDDEN_TEXT.filter((forbidden) => forbidden.test(code) && !(name === READS_FILES && forbidden.source.endsWith('fs'))).map(String)

/** The imports left in a worker's bundle that it may not have. */
const strayExternals = (name: string, external: string[]): string[] => [...new Set(external.filter((p) => !(BUILTINS[name] ?? []).includes(p)))]

const FORBIDDEN_TEXT = [/require\(["']sharp/, /require\(["']payload/, /@\/storage/, /require\(["'](node:)?fs/, /getBuiltinModule/, /process\.binding/]

/** Members that load a module: require, Node's own loader, and the two doors to native code. */
const LOADERS: ReadonlySet<string> = new Set(['require', '_load', 'dlopen', 'binding'])

/** The text of a key written as a literal: `'require'`, `['require']`. */
const literalKey = (name: ts.PropertyName): string | null => {
  const inner = ts.isComputedPropertyName(name) ? name.expression : name
  return ts.isStringLiteralLike(inner) ? inner.text : null
}

/**
 * A read of such a member, by name or by a literal in brackets, or require taken out of an object under
 * a quoted key. Not seen, and not looked for: a key held in a variable, Reflect.get, eval, Function.
 */
const readsLoader = (node: ts.Node): boolean =>
  (ts.isPropertyAccessExpression(node) && LOADERS.has(node.name.text)) ||
  (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && LOADERS.has(node.argumentExpression.text)) ||
  (ts.isBindingElement(node) && node.propertyName !== undefined && literalKey(node.propertyName) === 'require')

/** The identifier is only the name of a key or member, which loads nothing. */
const isMemberName = (node: ts.Identifier): boolean => {
  const parent = node.parent
  return (ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isPropertySignature(parent)) && parent.name === node
}

function walk(file: string, code: string, visit: (node: ts.Node) => void): void {
  const each = (node: ts.Node): void => {
    visit(node)
    ts.forEachChild(node, each)
  }
  each(ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, /\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS))
}

/**
 * Ways to load a module that esbuild's metafile cannot name. In the OUTPUT the only allowed use of
 * `require` is a call with one literal string (esbuild lists that one), and the same goes for
 * `import()`; `__glob` is what esbuild makes of a partly computed specifier. In the SOURCES,
 * `module.require` and its like are looked for too: esbuild rewrites a direct one into a plain
 * `require` call.
 */
function unnamedLoads(output: string, sources: readonly [string, string][]): string[] {
  const found = new Set<string>()
  walk('out.js', output, (node) => {
    if (readsLoader(node)) found.add('a member that loads a module')
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && !(node.arguments[0] && ts.isStringLiteral(node.arguments[0]))) found.add('a computed import()')
    if (!ts.isIdentifier(node)) return
    if (node.text === '__glob') found.add('a partly computed specifier')
    if (node.text !== 'require' || isMemberName(node)) return
    const parent = node.parent
    // The name in `x.require` is reported above.
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) return
    if (!(ts.isCallExpression(parent) && parent.expression === node && parent.arguments.length === 1 && ts.isStringLiteral(parent.arguments[0]!))) found.add('a require that is not a call with one literal')
  })
  for (const [file, code] of sources) {
    // Most files do not hold the word at all.
    if (code.includes('require')) {
      walk(file, code, (node) => {
        if (readsLoader(node)) found.add(`a property called require in ${path.basename(file)}`)
      })
    }
  }
  return [...found]
}

/** Everything in a worker's bundle that the rules refuse, apart from where its sources come from. */
function violations(name: string, result: Awaited<ReturnType<typeof bundle>>): string[] {
  const external = Object.values(result.metafile.outputs).flatMap((o) => o.imports.map((i) => i.path))
  const code = result.outputFiles[0]!.text
  // The paths in the metafile are relative to the working directory; `result.sources` was read there.
  return [...strayExternals(name, external), ...refusedText(name, code), ...unnamedLoads(code, result.sources)]
}

/** The bundle, with the text of every source in it, read while the files are still there. */
async function bundle(entryPoint: string) {
  const result = await build({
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
  const sources = Object.keys(result.metafile.inputs).map((file): [string, string] => [file, fs.readFileSync(path.resolve(ROOT, file), 'utf8')])
  return { ...result, sources }
}

/** A probe worker with a file beside it, bundled the same way. */
async function probe(code: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-worker-probe-'))
  try {
    fs.mkdirSync(path.join(dir, 'sib'))
    fs.writeFileSync(path.join(dir, 'sib', 'a.js'), 'module.exports = 1\n')
    const entry = path.join(dir, 'probe.worker.ts')
    fs.writeFileSync(entry, code)
    return await bundle(entry)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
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

  // What esbuild cannot name in its metafile: each is bundled like a worker, and must be refused.
  it.each<[string, string]>([
    ['a computed require', 'require(name)'],
    ['a joined require', "require('node:' + name)"],
    ['a template require', 'require(`node:${name}`)'],
    ['a relative computed require', "require('./sib/' + name)"],
    ['a computed dynamic import', 'void import(name)'],
    ['a template dynamic import', 'void import(`node:${name}`)'],
    ['a relative computed dynamic import', "void import('./sib/' + name)"],
    ['require kept as a value', 'const load = require\nload(name)'],
    ['module.require', 'module.require(name)'],
    ['module.require of an allowed built-in', "module.require('node:worker_threads')"],
    ["module['require']", "module['require'](name)"],
    ['module?.require', "module?.require('node:worker_threads')"],
    ['module.require through another name', "const m = module\nm.require('node:worker_threads')"],
    ['module.require kept as a value', 'const load = module.require\nload.call(module, name)'],
    ['globalThis.require', ';(globalThis as any).require(name)'],
    ['require taken out under a quoted key', "const { 'require': load } = module as any\nload(name)"],
    ['require taken out under a computed key', "const { ['require']: load } = module as any\nload(name)"],
    ["Node's own loader", '(module as any).constructor._load(name)'],
    ['a native addon', ';(process as any).dlopen({}, name)'],
    ['process.binding in brackets', ";(process as any)['binding']('fs')"],
    ['process?.binding', ";(process as any)?.binding('fs')"],
  ])('every worker is refused %s', async (_, code) => {
    const found = await probe(`import { parentPort } from 'node:worker_threads'\nconst name = String(parentPort)\n${code}\n`)
    for (const worker of Object.keys(BUILTINS)) expect(violations(worker, found), worker).not.toEqual([])
  })

  it('is not set off by a literal require, a property called require, or words in comments and strings', async () => {
    const found = await probe(
      "import { parentPort } from 'node:worker_threads'\n// require(name), import(name), module.require\nconst options = { require: true, note: 'module.require(x) import(y)' }\nparentPort?.postMessage([options, require('node:worker_threads')])\n",
    )
    expect(violations('quakeMap.worker.ts', found)).toEqual([])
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
    expect(violations(name, result)).toEqual([])
  })
})
