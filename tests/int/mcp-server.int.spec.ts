import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createMcpHandler, MCP_TOOLS, type AgentClient, type JsonRpcResponse } from '@/agent/mcpProtocol'
import { buildCliBundles } from '../../scripts/build-cli.mjs'

describe('MCP protocol handler (unit)', () => {
  it('handles initialize, notifications, ping, tools/list, tools/call, resources/list, resources/read, and errors', async () => {
    const calls: string[] = []
    const client: AgentClient = {
      async getJson(pathAndQuery: string) {
        calls.push(pathAndQuery)
        if (pathAndQuery === '/agent/v1/status') {
          return { ok: true, readOnly: true, apiVersion: 'v1', projectsCount: 2, sourcesCount: 3, activeIndexing: 0 }
        }
        return { path: pathAndQuery, items: [] }
      },
    }
    const handle = createMcpHandler(client, '1.5.0')

    // Invalid request
    const bad = await handle({ jsonrpc: '1.0' as '2.0', id: 0, method: 'ping' })
    expect(bad?.error?.code).toBe(-32600)

    // Initialize
    const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize' })
    expect(init?.error).toBeUndefined()
    expect((init?.result as { protocolVersion: string; serverInfo: { name: string } }).protocolVersion).toBe('2024-11-05')
    expect((init?.result as { serverInfo: { name: string } }).serverInfo.name).toBe('gamegrid-mcp')

    // Notification (no id) -> null
    expect(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull()

    // Ping
    expect((await handle({ jsonrpc: '2.0', id: 2, method: 'ping' }))?.result).toEqual({})

    // tools/list
    const list = await handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
    const tools = (list?.result as { tools: Array<{ name: string }> }).tools
    expect(tools.length).toBe(MCP_TOOLS.length)
    expect(tools.map((t) => t.name)).toContain('gg_status')
    expect(tools.map((t) => t.name)).toContain('gg_dependency_graph')
    expect(tools.map((t) => t.name)).toContain('gg_level_readiness')

    // tools/call valid
    const callRes = await handle({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'gg_search_files', arguments: { q: 'hero', projectId: 2, ext: 'png', limit: 10 } },
    })
    expect(calls[0]).toBe('/agent/v1/files/search?q=hero&projectId=2&ext=png&limit=10')
    expect((callRes?.result as { content: Array<{ type: string; text: string }> }).content[0]?.type).toBe('text')

    // tools/call invalid argument -> isError: true
    const badArg = await handle({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'gg_get_file', arguments: { fileId: -1 } },
    })
    expect((badArg?.result as { isError?: boolean }).isError).toBe(true)

    // tools/call unknown tool -> -32602
    const unknownTool = await handle({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'gg_delete_everything' },
    })
    expect(unknownTool?.error?.code).toBe(-32602)

    // resources/list
    const resList = await handle({ jsonrpc: '2.0', id: 7, method: 'resources/list' })
    const uris = (resList?.result as { resources: Array<{ uri: string }> }).resources.map((r) => r.uri)
    expect(uris).toContain('gamegrid://docs/concepts')
    expect(uris).toContain('gamegrid://status')

    // resources/read
    const concepts = await handle({
      jsonrpc: '2.0',
      id: 8,
      method: 'resources/read',
      params: { uri: 'gamegrid://docs/concepts' },
    })
    expect((concepts?.result as { contents: Array<{ text: string }> }).contents[0]?.text).toContain('Read-only')

    const statusRes = await handle({
      jsonrpc: '2.0',
      id: 9,
      method: 'resources/read',
      params: { uri: 'gamegrid://status' },
    })
    expect(JSON.parse((statusRes?.result as { contents: Array<{ text: string }> }).contents[0]!.text).ok).toBe(true)

    const missingRes = await handle({
      jsonrpc: '2.0',
      id: 10,
      method: 'resources/read',
      params: { uri: 'gamegrid://nope' },
    })
    expect(missingRes?.error?.code).toBe(-32002)

    // Unknown method
    const unknownMethod = await handle({ jsonrpc: '2.0', id: 11, method: 'bogus/method' })
    expect(unknownMethod?.error?.code).toBe(-32601)
  })
})

describe('MCP stdio bundle smoke test', () => {
  const token = 'mcp-smoke-token-123456'
  let server: http.Server
  let port = 0
  let tmpDir: string
  let mcpBundle = ''
  let endpointFile: string
  const seenAuth: string[] = []

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-mcp-smoke-'))
    const built = await buildCliBundles({
      outdir: path.join(tmpDir, 'dist-cli'),
      writeMetafile: false,
      logLevel: 'silent',
    })
    mcpBundle = built.mcpPath
    endpointFile = path.join(tmpDir, 'agent-endpoint.json')

    server = http.createServer((req, res) => {
      seenAuth.push(req.headers.authorization ?? '')
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'not found' }))
        return
      }
      if (req.url === '/agent/v1/status') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, readOnly: true, apiVersion: 'v1', projectsCount: 1, sourcesCount: 1, activeIndexing: 0 }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    port = (server.address() as { port: number }).port

    fs.writeFileSync(
      endpointFile,
      JSON.stringify({
        version: 1,
        url: `http://127.0.0.1:${port}`,
        token,
        pid: process.pid,
        startedAt: new Date().toISOString(),
      }),
    )
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('serves JSON-RPC 2.0 over stdio and discovers agent-endpoint.json dynamically', async () => {
    expect(fs.existsSync(mcpBundle)).toBe(true)

    const child = spawn(process.execPath, [mcpBundle], {
      env: { ...process.env, GG_AGENT_ENDPOINT_FILE: endpointFile },
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const responses: JsonRpcResponse[] = []
    const rl = readline.createInterface({ input: child.stdout })
    const donePromise = new Promise<void>((resolve) => {
      rl.on('line', (line) => {
        responses.push(JSON.parse(line) as JsonRpcResponse)
        if (responses.length === 4) resolve()
      })
    })

    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })}\n`)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'gg_status', arguments: {} } })}\n`)
    child.stdin.write('not valid json\n')

    await donePromise
    child.stdin.end()
    await new Promise<void>((resolve) => child.once('exit', () => resolve()))

    const byId = new Map(responses.map((r) => [r.id, r]))
    expect(byId.get(1)?.error).toBeUndefined()
    expect((byId.get(2)?.result as { tools: unknown[] }).tools.length).toBe(MCP_TOOLS.length)
    const statusText = (byId.get(3)?.result as { content: Array<{ text: string }> }).content[0]!.text
    expect(JSON.parse(statusText).projectsCount).toBe(1)
    expect(byId.get(null)?.error?.code).toBe(-32700)
    expect(seenAuth).toContain(`Bearer ${token}`)
  })
})
