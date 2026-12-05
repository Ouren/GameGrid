// Tags and pushes a release cleanly so CI triggers the release workflow:
//   npm run release:tag -- vX.Y.Z
// Checks that HEAD is on main, the working tree is clean, release-notes.mjs passes, and the tag
// does not already exist; then pushes main alone, creates the tag, and pushes only refs/tags/vX.Y.Z.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { releaseNotes } from './release-notes.mjs'

export function githubActionsUrl(remoteUrl) {
  const trimmed = String(remoteUrl ?? '').trim()
  const https = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(trimmed)
  if (https) return `https://github.com/${https[1]}/${https[2]}/actions`
  const ssh = /^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(trimmed)
  if (ssh) return `https://github.com/${ssh[1]}/${ssh[2]}/actions`
  return null
}

function defaultGit(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

export function runReleaseTag({
  tag,
  cwd = process.cwd(),
  git = (args) => defaultGit(args, cwd),
  readFile = (rel) => fs.readFileSync(path.join(cwd, rel), 'utf8'),
  exists = (rel) => fs.existsSync(path.join(cwd, rel)),
  log = (msg) => console.log(msg),
}) {
  if (!tag || !/^v\d+\.\d+\.\d+$/.test(tag)) {
    throw new Error(`"${tag ?? ''}" is not a version tag such as v1.2.0`)
  }

  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch !== 'main') {
    throw new Error(`must be on branch "main" (currently on "${branch}")`)
  }

  const status = git(['status', '--porcelain'])
  if (status.length > 0) {
    throw new Error('working tree is not clean; commit or stash changes first')
  }

  const pkg = JSON.parse(readFile('package.json'))
  const changelog = exists('CHANGELOG.md') ? readFile('CHANGELOG.md') : null
  releaseNotes({ tag, packageVersion: pkg.version, changelog })

  const localTag = git(['tag', '-l', tag])
  if (localTag === tag) {
    throw new Error(`tag ${tag} already exists locally`)
  }

  const remoteTag = git(['ls-remote', '--tags', 'origin', `refs/tags/${tag}`])
  if (remoteTag.length > 0) {
    throw new Error(`tag ${tag} already exists on origin`)
  }

  git(['push', 'origin', 'main'])
  git(['tag', tag])
  git(['push', 'origin', `refs/tags/${tag}`])

  const remoteUrl = git(['remote', 'get-url', 'origin'])
  const actionsUrl = githubActionsUrl(remoteUrl)
  if (actionsUrl) {
    log(`Pushed main and ${tag}. GitHub Actions: ${actionsUrl}`)
  } else {
    log(`Pushed main and ${tag}.`)
  }
  return { tag, actionsUrl }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [tag, ...rest] = process.argv.slice(2)
  if (!tag || rest.length > 0) {
    console.error('usage: npm run release:tag -- vX.Y.Z')
    process.exit(2)
  }
  try {
    runReleaseTag({ tag })
  } catch (e) {
    console.error(`release-tag: ${e.message}`)
    process.exit(1)
  }
}
