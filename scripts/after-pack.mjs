// electron-builder afterPack hook. extraResources skips node_modules and dot-folders, and the
// Next standalone server needs both (.next/ and its traced node_modules/). Copy it in whole.
//
// The standalone output contains symlinks (Turbopack's hashed external modules in
// .next/node_modules point at ../../node_modules/<pkg>). fs.cpSync turns those into ABSOLUTE
// links back into this repo, so a packaged app only worked on the machine that built it.
// So: copy real files only, replacing every link with a copy of what it points to, and refuse
// to finish if any link is left in the packaged server.
import fs from 'node:fs'
import path from 'node:path'

import { noticeProblems, NOTICES_NAME } from './third-party-notices.mjs'

function copyResolved(from, to) {
  const st = fs.lstatSync(from)
  if (st.isSymbolicLink()) {
    copyResolved(fs.realpathSync(from), to)
    return
  }
  if (st.isDirectory()) {
    fs.mkdirSync(to, { recursive: true })
    for (const name of fs.readdirSync(from)) copyResolved(path.join(from, name), path.join(to, name))
    return
  }
  fs.copyFileSync(from, to)
}

function findLinks(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isSymbolicLink()) out.push(p)
    else if (e.isDirectory()) findLinks(p, out)
  }
  return out
}

export default async function afterPack(context) {
  // No package and no installer leaves here without a current, complete notices file.
  const problems = noticeProblems(context.packager.projectDir)
  if (problems.length) throw new Error(`after-pack: ${problems.slice(0, 10).join('; ')}`)
  const src = path.join(context.packager.projectDir, '.next', 'standalone')
  const resources =
    context.electronPlatformName === 'darwin'
      ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
      : path.join(context.appOutDir, 'resources')
  const dest = path.join(resources, 'server')
  fs.rmSync(dest, { recursive: true, force: true })
  copyResolved(src, dest)

  if (!fs.existsSync(path.join(dest, 'node_modules', 'next'))) {
    throw new Error('after-pack: server/node_modules/next missing after copy')
  }
  if (!fs.existsSync(path.join(dest, NOTICES_NAME))) throw new Error(`after-pack: server/${NOTICES_NAME} missing after copy`)
  const links = findLinks(dest)
  if (links.length) {
    throw new Error(`after-pack: ${links.length} link(s) left in the packaged server, e.g. ${links[0]}`)
  }
  console.log(`  • after-pack: copied Next standalone server (no links) to ${dest}`)

  const cliSrc = path.join(context.packager.projectDir, 'dist-cli')
  if (!fs.existsSync(path.join(cliSrc, 'gamegrid-mcp.cjs')) || !fs.existsSync(path.join(cliSrc, 'gamegrid-cli.cjs'))) {
    throw new Error('after-pack: dist-cli/gamegrid-mcp.cjs or gamegrid-cli.cjs missing; run "npm run build:cli"')
  }
  const cliDest = path.join(resources, 'cli')
  fs.rmSync(cliDest, { recursive: true, force: true })
  copyResolved(cliSrc, cliDest)
  console.log(`  • after-pack: copied CLI and MCP server to ${cliDest}`)
}
