// Gate: GameGrid never parses or previews code files (scripts, C/C++, non-Godot shader source).
// Godot 4 .gdshader/.gdshaderinc are visual shader assets parsed only by our own clean-room TS reader (docs/decisions.md 2026-12-04).
// 1. Code-file extensions may appear as string literals only in src/lib/codeFiles.ts.
// 2. No source file may import a code or shader parser library.
// 3. No dependency in package.json may be a code or shader parser.
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const ALLOWED_FILE = path.join(root, 'src', 'lib', 'codeFiles.ts')
const SCAN_DIRS = ['src', 'electron']
const CODE_EXT = /['"`]\.(gd|gml|lua|py|cs|c|cc|cpp|cxx|h|hh|hpp|hxx|inl|glsl|vert|frag|vsh|fsh|hlsl|hlsli|usf|ush|shader|cginc|wgsl|metal)['"`]/i
const PARSERS = /^(tree-sitter.*|web-tree-sitter|@?gdtoolkit.*|gdscript.*|glslang.*|@?shaderc.*|glsl-parser|@shaderfrog\/.*|hlsl.*|naga.*|tsc-glsl.*|cpp-parser.*|libclang.*|@babel\/parser|acorn|esprima|typescript-estree)$/i

const failures = []
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.(m?[jt]sx?|cjs)$/.test(e.name)) check(p)
  }
}
const check = (file) => {
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  lines.forEach((line, i) => {
    const where = `${path.relative(root, file)}:${i + 1}`
    if (file !== ALLOWED_FILE && CODE_EXT.test(line)) failures.push(`${where}: code-file extension outside src/lib/codeFiles.ts`)
    const imp = line.match(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/)
    if (imp && PARSERS.test(imp[1].split('/').slice(0, imp[1].startsWith('@') ? 2 : 1).join('/'))) {
      failures.push(`${where}: imports code parser "${imp[1]}"`)
    }
  })
}
for (const d of SCAN_DIRS) if (fs.existsSync(path.join(root, d))) walk(path.join(root, d))

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
for (const dep of Object.keys({ ...pkg.dependencies })) {
  if (PARSERS.test(dep)) failures.push(`package.json: dependency "${dep}" is a code parser`)
}

if (failures.length) {
  console.error('check-no-code-parsing: FAIL\n  ' + failures.join('\n  '))
  process.exit(1)
}
console.log('check-no-code-parsing: PASS (no code-file extensions outside codeFiles.ts, no code parsers)')
