import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { resolveAgentEndpoint } from '@/agent/client'
import { checkFolder } from '@/cli/checkFolder'
import { runCli as runCliInProcess } from '@/cli/cliMain'
import { formatJson, formatMarkdown, formatText } from '@/cli/formatters'
import { buildCliBundles } from '../../scripts/build-cli.mjs'

/** Builds a minimal valid PNG header buffer (enough for dimension parsing without pixel decoding). */
function fakePng(width: number, height: number, colorType = 6): Buffer {
  const buf = Buffer.alloc(33)
  // Signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  // IHDR length = 13
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf.writeUInt8(8, 24) // bit depth
  buf.writeUInt8(colorType, 25)
  return buf
}

/** Builds a minimal valid 1-second 8-bit mono PCM WAV buffer (header + tiny data). */
function tinyWav(sampleRate = 8000, samples = 800): Buffer {
  const dataSize = samples
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20) // PCM
  buf.writeUInt16LE(1, 22) // mono
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate, 28) // byte rate
  buf.writeUInt16LE(1, 32) // block align
  buf.writeUInt16LE(8, 34) // bits per sample
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataSize, 40)
  return buf
}

/** Builds a minimal valid GLB v2 buffer with one triangle. */
function tinyGlb(): Buffer {
  const json = Buffer.from(
    JSON.stringify({
      asset: { version: '2.0' },
      accessors: [{ count: 3, type: 'VEC3', componentType: 5126 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 4 }] }],
    }),
    'utf8',
  )
  const pad = (4 - (json.length % 4)) % 4
  const chunkLen = json.length + pad
  const total = 12 + 8 + chunkLen
  const buf = Buffer.alloc(total, 0x20)
  buf.writeUInt32LE(0x46546c67, 0) // 'glTF'
  buf.writeUInt32LE(2, 4)
  buf.writeUInt32LE(total, 8)
  buf.writeUInt32LE(chunkLen, 12)
  buf.writeUInt32LE(0x4e4f534a, 16) // 'JSON'
  json.copy(buf, 20)
  return buf
}

function writeFile(root: string, rel: string, content: string | Buffer) {
  const full = path.join(root, ...rel.split('/'))
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
}

function runCli(cliBundle: string, args: string[], env: Partial<NodeJS.ProcessEnv> = {}) {
  return spawnSync(process.execPath, [cliBundle, ...args], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
  })
}

function runCliAsync(cliBundle: string, args: string[], env: Partial<NodeJS.ProcessEnv> = {}): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cliBundle, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.once('exit', (status) => resolve({ status, stdout, stderr }))
  })
}

describe('gamegrid-cli headless checks & live commands', () => {
  let tmpRoot: string
  let cliBundle = ''
  let cleanDir: string
  let dirtyDir: string
  let warnOnlyDir: string
  let budgetsFile: string
  let server: http.Server
  let port = 0
  const liveToken = 'cli-live-token-xyz'

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-cli-test-'))
    const built = await buildCliBundles({
      outdir: path.join(tmpRoot, 'dist-cli'),
      writeMetafile: false,
      logLevel: 'silent',
    })
    cliBundle = built.cliPath
    cleanDir = path.join(tmpRoot, 'clean')
    dirtyDir = path.join(tmpRoot, 'dirty')
    warnOnlyDir = path.join(tmpRoot, 'warn-only')
    budgetsFile = path.join(tmpRoot, 'budgets.json')

    // Clean project
    writeFile(cleanDir, 'project.godot', 'config_version=5\n')
    writeFile(cleanDir, 'assets/tex.png', fakePng(128, 128))
    writeFile(cleanDir, 'assets/tex.png.meta', 'fileFormatVersion: 2\nguid: 0123456789abcdef0123456789abcdef\n')
    writeFile(cleanDir, 'audio/hit.wav', tinyWav())
    writeFile(cleanDir, 'models/tri.glb', tinyGlb())
    writeFile(
      cleanDir,
      'scenes/main.tscn',
      '[gd_scene format=3]\n[ext_resource type="Texture2D" path="res://assets/tex.png" id="1"]\n[node name="Root" type="Node2D"]\n',
    )

    // Dirty project
    writeFile(dirtyDir, 'project.godot', 'config_version=5\n')
    writeFile(dirtyDir, 'textures/nonpot.png', fakePng(600, 400))
    writeFile(dirtyDir, 'ui/banner.png', fakePng(300, 120))
    writeFile(dirtyDir, 'textures/oversized.png', fakePng(5000, 5000))
    writeFile(
      dirtyDir,
      'scenes/broken.tscn',
      '[gd_scene format=3]\n[ext_resource type="Texture2D" path="res://missing/hero.png" id="1"]\n[node name="Root" type="Node2D"]\n',
    )
    // Duplicate Unity GUID + orphan .meta
    writeFile(dirtyDir, 'textures/nonpot.png.meta', 'fileFormatVersion: 2\nguid: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n')
    writeFile(dirtyDir, 'textures/oversized.png.meta', 'fileFormatVersion: 2\nguid: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n')
    writeFile(dirtyDir, 'textures/deleted.png.meta', 'fileFormatVersion: 2\nguid: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n')
    // Code file (must be skipped and never parsed)
    const codeExt = ['g', 'd'].join('')
    writeFile(dirtyDir, `scripts/player.${codeExt}`, '<<< NOT VALID ANYTHING >>>')
    // Ignored directory (must not be scanned)
    writeFile(dirtyDir, 'node_modules/ignored.png', fakePng(9999, 9999))
    writeFile(dirtyDir, '.godot/ignored.tscn', '[gd_scene format=3]\n[ext_resource type="Texture2D" path="res://nope.png" id="1"]\n')

    // Warning-only project
    writeFile(warnOnlyDir, 'textures/nonpot.png', fakePng(700, 300))

    // Custom budgets file
    fs.writeFileSync(budgetsFile, JSON.stringify({ texture: { maxWidth: 256, maxHeight: 256 } }))

    // Live ephemeral loopback server
    server = http.createServer((req, res) => {
      if (req.headers.authorization !== `Bearer ${liveToken}`) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'not found' }))
        return
      }
      if (req.url === '/agent/v1/status') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, readOnly: true, apiVersion: 'v1', projectsCount: 2, sourcesCount: 4, activeIndexing: 1 }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    port = (server.address() as { port: number }).port
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('passes on a clean folder with zero errors and warnings', async () => {
    const report = await checkFolder(cleanDir)
    expect(report.summary.errors).toBe(0)
    expect(report.summary.warnings).toBe(0)
    expect(report.failed).toBe(false)
    expect(report.assetsChecked.images).toBe(1)
    expect(report.assetsChecked.audio).toBe(1)
    expect(report.assetsChecked.meshes).toBe(1)
    expect(report.assetsChecked.godot).toBe(1)
    expect(report.assetsChecked.unityMeta).toBe(1)
    expect(report.unityMetaGuids).toBe(1)
  })

  it('flags non-PoT, oversized texture, missing Godot ref, duplicate/orphan Unity meta, and skips code/ignored dirs', async () => {
    const report = await checkFolder(dirtyDir, { failOn: 'error' })
    const codes = new Set(report.findings.map((f) => f.code))
    expect(codes.has('npot-texture')).toBe(true)
    expect(codes.has('budget-texture-dimensions')).toBe(true)
    expect(codes.has('missing-godot-ref')).toBe(true)
    expect(codes.has('duplicate-unity-guid')).toBe(true)
    expect(codes.has('orphan-unity-meta')).toBe(true)
    // UI-path textures are downgraded to info by evaluateTextureHygiene and must not emit CLI warnings.
    expect(report.findings.some((f) => f.relPath === 'ui/banner.png' && f.code === 'npot-texture')).toBe(false)
    expect(report.codeFilesSkipped).toBe(1)
    expect(report.findings.some((f) => f.relPath.includes('node_modules') || f.relPath.includes('.godot'))).toBe(false)
    expect(report.failed).toBe(true)

    // Verify formatters
    const text = formatText(report)
    expect(text).toContain('FAIL:')
    expect(text).toContain('missing-godot-ref')
    const json = JSON.parse(formatJson(report)) as { summary: { errors: number } }
    expect(json.summary.errors).toBe(1)
    const md = formatMarkdown(report)
    expect(md).toContain('| Severity | Code | Path | Message |')
    expect(md).toContain('missing-godot-ref')
  })

  it('respects --budgets, --max-file-mb, --fail-on, exit codes, and runs bundled gamegrid-cli.cjs', () => {
    expect(fs.existsSync(cliBundle)).toBe(true)

    // Help & version
    expect(runCli(cliBundle, ['--help']).status).toBe(0)
    expect(runCli(cliBundle, ['--version']).stdout).toContain('gamegrid-cli')

    // Clean -> exit 0
    const cleanRes = runCli(cliBundle, ['check', cleanDir, '--format', 'json'])
    expect(cleanRes.status).toBe(0)
    expect(JSON.parse(cleanRes.stdout).failed).toBe(false)

    // Clean with tiny max-file-mb and fail-on warn -> exit 1
    const largeRes = runCli(cliBundle, ['check', cleanDir, '--max-file-mb', '0.0001', '--fail-on', 'warn', '--format', 'json'])
    expect(largeRes.status).toBe(1)
    expect(JSON.parse(largeRes.stdout).findings.some((f: { code: string }) => f.code === 'large-file')).toBe(true)

    // Custom budgets triggering failure on clean dir -> exit 1 under fail-on warn
    const budgetRes = runCli(cliBundle, ['check', warnOnlyDir, '--budgets', budgetsFile, '--fail-on', 'warn', '--format', 'markdown'])
    expect(budgetRes.status).toBe(1)
    expect(budgetRes.stdout).toContain('budget-texture-dimensions')

    // Dirty -> exit 1 with default fail-on error
    const dirtyRes = runCli(cliBundle, ['check', dirtyDir])
    expect(dirtyRes.status).toBe(1)
    expect(dirtyRes.stdout).toContain('missing-godot-ref')

    // Dirty with fail-on none -> exit 0
    expect(runCli(cliBundle, ['check', dirtyDir, '--fail-on', 'none']).status).toBe(0)

    // Warn-only with default fail-on error -> exit 0; with fail-on warn -> exit 1
    expect(runCli(cliBundle, ['check', warnOnlyDir]).status).toBe(0)
    expect(runCli(cliBundle, ['check', warnOnlyDir, '--fail-on', 'warn']).status).toBe(1)

    // Bad args / nonexistent folder -> exit 2
    expect(runCli(cliBundle, ['check']).status).toBe(2)
    expect(runCli(cliBundle, ['check', path.join(tmpRoot, 'does-not-exist')]).status).toBe(2)
    expect(runCli(cliBundle, ['unknown-cmd']).status).toBe(2)
  })

  it('queries live status over loopback and refuses non-loopback URLs', async () => {
    const okJson = await runCliAsync(cliBundle, ['status', '--url', `http://127.0.0.1:${port}`, '--token', liveToken, '--format', 'json'])
    expect(okJson.status).toBe(0)
    expect(JSON.parse(okJson.stdout)).toMatchObject({ ok: true, projectsCount: 2, sourcesCount: 4, activeIndexing: 1 })

    const okText = await runCliAsync(cliBundle, ['status', '--url', `http://127.0.0.1:${port}`, '--token', liveToken])
    expect(okText.status).toBe(0)
    expect(okText.stdout).toContain('Projects: 2')

    const nonLoopback = await runCliAsync(cliBundle, ['status', '--url', 'http://example.com:4321', '--token', liveToken])
    expect(nonLoopback.status).toBe(2)
    expect(nonLoopback.stderr).toContain('loopback')

    // Shared loopback seam rejects non-http protocols (e.g. https:// or file://) for both CLI and MCP.
    expect(() => resolveAgentEndpoint({ url: 'https://127.0.0.1:4321', token: liveToken })).toThrow(/http:/i)
    expect(() => resolveAgentEndpoint({ url: 'file://127.0.0.1/tmp', token: liveToken })).toThrow(/http:/i)
    expect(() => resolveAgentEndpoint({ env: { GG_AGENT_URL: 'https://localhost:4321', GG_AGENT_TOKEN: liveToken } })).toThrow(/http:/i)
  })

  it('runs live CLI commands in-process via an in-memory AgentClient adapter', async () => {
    const requested: string[] = []
    let stdout = ''
    let stderr = ''
    const code = await runCliInProcess(['review', '--project', '7', '--format', 'json'], {
      client: {
        async getJson(pathAndQuery) {
          requested.push(pathAndQuery)
          return { projectId: 7, counts: { approved: 3, pending: 2, 'needs-changes': 1 }, queue: [] }
        },
      },
      stdout: (s) => { stdout += s },
      stderr: (s) => { stderr += s },
    })
    expect(code).toBe(0)
    expect(stderr).toBe('')
    expect(requested).toEqual(['/agent/v1/review-summary?projectId=7'])
    expect(JSON.parse(stdout)).toMatchObject({ projectId: 7, counts: { approved: 3 } })
  })

  it('dedupes oversized textures, handles huge PNG widths, skips empty Unity folder meta, and rejects invalid flags', async () => {
    // Bug #2: oversized texture reports budget-texture-dimensions without duplicate oversize-texture
    const dirtyReport = await checkFolder(dirtyDir, { failOn: 'error' })
    const oversizeFindings = dirtyReport.findings.filter((f) => f.relPath === 'textures/oversized.png')
    expect(oversizeFindings.some((f) => f.code === 'budget-texture-dimensions')).toBe(true)
    expect(oversizeFindings.some((f) => f.code === 'oversize-texture')).toBe(false)

    // Bug #1: PNG with width > 2^30 must not hang nextPowerOfTwo
    const hugeDir = path.join(tmpRoot, 'huge-png')
    writeFile(hugeDir, 'huge.png', fakePng(0x40000001, 64))
    const hugeReport = await checkFolder(hugeDir)
    expect(hugeReport.findings.some((f) => f.code === 'budget-texture-dimensions')).toBe(true)

    // Bug #8: empty Unity directory with sibling .meta must not emit orphan-unity-meta
    const unityDir = path.join(tmpRoot, 'unity-empty')
    fs.mkdirSync(path.join(unityDir, 'Assets', 'EmptyFolder'), { recursive: true })
    writeFile(
      unityDir,
      'Assets/EmptyFolder.meta',
      'fileFormatVersion: 2\nguid: 0123456789abcdef0123456789abcdef\nfolderAsset: yes\n',
    )
    const unityReport = await checkFolder(unityDir)
    expect(unityReport.findings.some((f) => f.code === 'orphan-unity-meta')).toBe(false)

    // Bug #9: negative/missing flag values and unsupported markdown on live commands exit 2
    const capture = async (args: string[]) => {
      let stderr = ''
      const status = await runCliInProcess(args, {
        client: { async getJson() { return {} } },
        stdout: () => {},
        stderr: (s) => { stderr += s },
      })
      return { status, stderr }
    }
    expect((await capture(['check', cleanDir, '--max-file-mb', '-5'])).status).toBe(2)
    expect((await capture(['check', cleanDir, '--budgets'])).status).toBe(2)
    expect((await capture(['review', '--project', '-1'])).status).toBe(2)
    expect((await capture(['review', '--format', 'markdown'])).status).toBe(2)
  })
})
