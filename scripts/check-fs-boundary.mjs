// Gate (runbook step 2): file access goes through the storage adapter. No file under src/ may
// import node:fs (or fs, fs/promises, graceful-fs, fs-extra) unless it is inside src/storage/.
// electron/ is the desktop shell and only touches the app's own userData folder; it is not scanned.
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const src = path.join(root, 'src')
const allowed = path.join(src, 'storage') + path.sep
const FS_MODULE = /^(node:)?fs(\/promises)?$|^(graceful-fs|fs-extra)$/
const IMPORT = /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/g

const failures = []
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.(m?[jt]sx?|cjs)$/.test(e.name) && !p.startsWith(allowed)) {
      fs.readFileSync(p, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          for (const m of line.matchAll(IMPORT)) {
            if (FS_MODULE.test(m[1])) failures.push(`${path.relative(root, p)}:${i + 1}: imports "${m[1]}" outside src/storage`)
          }
        })
    }
  }
}
walk(src)

if (failures.length) {
  console.error('check-fs-boundary: FAIL\n  ' + failures.join('\n  ') + '\n  Use the storage adapter (src/storage) instead.')
  process.exit(1)
}
console.log('check-fs-boundary: PASS (no fs imports in src/ outside src/storage)')
