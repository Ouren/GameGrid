// Next's standalone output leaves out static assets and public/. Copy them in so the
// standalone server.js can serve everything on its own (Next.js documents this step).
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const standalone = path.join(root, '.next', 'standalone')
if (!fs.existsSync(path.join(standalone, 'server.js'))) {
  console.error('prepare-standalone: .next/standalone/server.js not found. Is output: "standalone" set?')
  process.exit(1)
}

const copy = (from, to) => {
  if (fs.existsSync(from)) fs.cpSync(from, to, { recursive: true })
}
copy(path.join(root, '.next', 'static'), path.join(standalone, '.next', 'static'))
copy(path.join(root, 'public'), path.join(standalone, 'public'))

// Never ship a local dev database or env file inside the app.
for (const f of fs.readdirSync(standalone)) {
  if (/^\.env/.test(f) || /\.db(-wal|-shm)?$/.test(f)) fs.rmSync(path.join(standalone, f), { force: true })
}
console.log('prepare-standalone: done')
