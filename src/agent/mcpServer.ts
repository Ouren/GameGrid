/**
 * Zero-dependency stdio MCP server for GameGrid's read-only local agent API (`/agent/v1/*`).
 * Reads newline-delimited JSON-RPC 2.0 requests from stdin and writes responses to stdout.
 * Dynamically resolves `agent-endpoint.json` on each call so GameGrid restarts work seamlessly.
 */
import readline from 'node:readline'

import { readAgentEndpoint } from '../storage/agentEndpoint'
import { createMcpHandler, type AgentClient, type JsonRpcRequest } from './mcpProtocol'

function createLiveClient(): AgentClient {
  return {
    async getJson(pathAndQuery: string): Promise<unknown> {
      const envUrl = (process.env.GG_AGENT_URL ?? '').trim()
      const envToken = (process.env.GG_AGENT_TOKEN ?? '').trim()
      let url = ''
      let token = ''
      if (envUrl && envToken) {
        const parsed = new URL(envUrl)
        if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost' && parsed.hostname !== '[::1]') {
          throw new Error('GG_AGENT_URL must point to loopback (127.0.0.1, localhost, or [::1]).')
        }
        url = parsed.origin
        token = envToken
      } else {
        const endpoint = readAgentEndpoint()
        if (!endpoint) {
          throw new Error(
            'GameGrid local agent endpoint not found. Start GameGrid and enable Settings > Connections > Local agents (MCP).',
          )
        }
        url = endpoint.url
        token = endpoint.token
      }

      const res = await fetch(`${url}${pathAndQuery}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(15_000),
      })
      if (res.status === 404) {
        throw new Error('GameGrid refused the request (endpoint disabled or token expired). Verify Settings > Local agents (MCP).')
      }
      if (!res.ok) {
        throw new Error(`GameGrid returned HTTP ${res.status}.`)
      }
      return res.json()
    },
  }
}

const handler = createMcpHandler(createLiveClient())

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
