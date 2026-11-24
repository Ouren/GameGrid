// electron-builder afterPack hook. extraResources skips node_modules and dot-folders, and the
// Next standalone server needs both (.next/ and its traced node_modules/). Copy it in whole.
import fs from 'node:fs'
import path from 'node:path'

export default async function afterPack(context) {
  const src = path.join(context.packager.projectDir, '.next', 'standalone')
  const resources =
    context.electronPlatformName === 'darwin'
      ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
      : path.join(context.appOutDir, 'resources')
  const dest = path.join(resources, 'server')
  fs.rmSync(dest, { recursive: true, force: true })
  fs.cpSync(src, dest, { recursive: true, dereference: true })
  if (!fs.existsSync(path.join(dest, 'node_modules', 'next'))) {
    throw new Error('after-pack: server/node_modules/next missing after copy')
  }
  console.log(`  • after-pack: copied Next standalone server to ${dest}`)
}
