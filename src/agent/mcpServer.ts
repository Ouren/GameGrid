/**
 * Zero-dependency stdio MCP server for GameGrid's read-only local agent API (`/agent/v1/*`).
 * Reads newline-delimited JSON-RPC 2.0 requests from stdin and writes responses to stdout.
 * Reuses the shared `createHttpAgentClient` seam so loopback `http:` rules and endpoint
 * discovery match `gamegrid-cli` identically.
 */
import readline from 'node:readline'

import { createHttpAgentClient } from './client'
import { createMcpHandler, type JsonRpcRequest } from './mcpProtocol'

const handler = createMcpHandler(createHttpAgentClient())

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let parsed: JsonRpcRequest
  try {
    parsed = JSON.parse(trimmed) as JsonRpcRequest
  } catch {
    process.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`,
    )
    return
  }
  void handler(parsed)
    .then((res) => {
      if (res !== null) process.stdout.write(`${JSON.stringify(res)}\n`)
    })
    .catch((err) => {
      process.stderr.write(`[gamegrid-mcp] ${err instanceof Error ? err.message : String(err)}\n`)
    })
})
