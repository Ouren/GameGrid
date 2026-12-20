/**
 * `gamegrid-cli` entrypoint supporting headless CI checks (`check <folder>`) and live read-only
 * queries (`status`, `readiness`, `audits`, `review`) against GameGrid's loopback `/agent/v1/*` API.
 */
import { readAgentEndpoint } from '@/storage/agentEndpoint'

import { checkFolder, type FailOnMode } from './checkFolder'
import { formatReport, type OutputFormat } from './formatters'

declare const __GG_CLI_VERSION__: string | undefined

const CLI_VERSION = typeof __GG_CLI_VERSION__ === 'string' ? __GG_CLI_VERSION__ : '1.4.3'

const HELP_TEXT = `Usage: gamegrid-cli <command> [options]

Headless CI:
  check <folder>              Inspect game assets read-only without running GameGrid
    --budgets <json>          Custom budgets JSON file
    --max-file-mb <n>         Warn on files larger than <n> MB (default: 100)
    --format <fmt>            Output format: text | json | markdown (default: text)
    --fail-on <mode>          Exit 1 condition: error | warn | none (default: error)

Live read-only queries (requires running GameGrid with Local agents enabled):
  status                      Server status, project/source counts, active indexing
  readiness                   Level readiness summary
    --project <id>            Project id
    --level <fileId>          Level file id
  audits                      Latest project audit summaries (and optional findings)
    --project <id>            Project id
    --audit <id>              Audit id to include findings for
  review                      Approval counts and review queue summary
    --project <id>            Project id

Live connection flags (all commands above):
  --url <http://127.0.0.1:p>  Explicit loopback endpoint URL
  --token <token>             Bearer token (or set GG_AGENT_TOKEN)
  --format <fmt>              Output format: text | json (default: text)

General:
  -h, --help                  Show this help message
  -v, --version               Show CLI version

Exit codes:
  0  Pass / success
  1  Check violations at or above --fail-on
  2  Invalid arguments, unreadable folder, or live connection failure
`

interface ParsedArgs {
  positionals: string[]
  flags: Map<string, string | true>
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = []
  const flags = new Map<string, string | true>()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1))
      break
    }
    if (arg === '-h') {
      flags.set('help', true)
      continue
    }
    if (arg === '-v') {
      flags.set('version', true)
      continue
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      if (eq > 0) {
        flags.set(arg.slice(2, eq), arg.slice(eq + 1))
      } else {
        const key = arg.slice(2)
        const next = argv[i + 1]
        if (next !== undefined && !next.startsWith('-')) {
          flags.set(key, next)
          i++
        } else {
          flags.set(key, true)
        }
      }
      continue
    }
    positionals.push(arg)
  }
  return { positionals, flags }
}

function flagString(flags: Map<string, string | true>, key: string): string | undefined {
  const v = flags.get(key)
  return typeof v === 'string' ? v : undefined
}

function validateFormat(raw: string | undefined): OutputFormat {
  if (!raw || raw === 'text') return 'text'
  if (raw === 'json' || raw === 'markdown') return raw
  throw new Error(`Invalid --format "${raw}". Expected text, json, or markdown.`)
}

function validateFailOn(raw: string | undefined): FailOnMode {
  if (!raw || raw === 'error') return 'error'
  if (raw === 'warn' || raw === 'none') return raw
  throw new Error(`Invalid --fail-on "${raw}". Expected error, warn, or none.`)
}

function parsePositiveIntArg(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined
  if (!/^\d{1,15}$/.test(raw) || Number(raw) < 1) {
    throw new Error(`Invalid --${name} "${raw}". Expected a positive integer.`)
  }
  return Number(raw)
}

function resolveLoopbackEndpoint(flags: Map<string, string | true>): { url: string; token: string } {
  const flagUrl = flagString(flags, 'url')
  const flagToken = flagString(flags, 'token')
  const envUrl = (process.env.GG_AGENT_URL ?? '').trim()
  const envToken = (process.env.GG_AGENT_TOKEN ?? '').trim()

  const explicitUrl = flagUrl ?? (envUrl || undefined)
  const explicitToken = flagToken ?? (envToken || undefined)

  if (explicitUrl) {
    let parsed: URL
    try {
      parsed = new URL(explicitUrl)
    } catch {
      throw new Error(`Invalid --url "${explicitUrl}".`)
    }
    if (parsed.protocol !== 'http:') {
      throw new Error('Agent endpoint URL must use http: on loopback.')
    }
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost' && parsed.hostname !== '[::1]') {
      throw new Error('Refusing non-loopback URL. Only 127.0.0.1, localhost, and [::1] are permitted.')
    }
    if (!explicitToken) {
      throw new Error('Missing bearer token for --url. Pass --token <token> or set GG_AGENT_TOKEN.')
    }
    return { url: parsed.origin, token: explicitToken }
  }

  const endpoint = readAgentEndpoint()
  if (!endpoint) {
    throw new Error(
      'GameGrid local agent endpoint not found. Start GameGrid and enable Settings > Connections > Local agents (MCP), or pass --url and --token.',
    )
  }
  return { url: endpoint.url, token: explicitToken ?? endpoint.token }
}

async function fetchAgentJson(url: string, token: string, pathAndQuery: string): Promise<unknown> {
  const res = await fetch(`${url}${pathAndQuery}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(15_000),
  })
  if (res.status === 404) {
    throw new Error('GameGrid refused the request (endpoint disabled, not found, or token expired).')
  }
  if (!res.ok) {
    throw new Error(`GameGrid returned HTTP ${res.status}.`)
  }
  return res.json()
}

function buildQuery(pairs: Array<[string, string | number | undefined]>): string {
  const p = new URLSearchParams()
  for (const [k, v] of pairs) {
    if (v !== undefined && v !== '') p.set(k, String(v))
  }
  const s = p.toString()
  return s ? `?${s}` : ''
}

function formatLiveText(cmd: string, data: unknown): string {
  if (!data || typeof data !== 'object') return `${JSON.stringify(data, null, 2)}\n`
  const obj = data as Record<string, unknown>
  if (cmd === 'status') {
    return [
      `GameGrid Status: ${obj.ok ? 'ok' : 'degraded'} (api ${String(obj.apiVersion ?? 'v1')}, read-only)`,
      `Projects: ${String(obj.projectsCount ?? 0)}  Sources: ${String(obj.sourcesCount ?? 0)}  Active indexing: ${String(obj.activeIndexing ?? 0)}`,
      '',
    ].join('\n')
  }
  if (cmd === 'review') {
    const counts = (obj.counts ?? {}) as Record<string, unknown>
    const queue = Array.isArray(obj.queue) ? obj.queue : []
    return [
      `Review Summary (project ${String(obj.projectId ?? '?')})`,
      `Approved: ${String(counts.approved ?? 0)}  Pending: ${String(counts.pending ?? 0)}  Needs changes: ${String(counts['needs-changes'] ?? 0)}`,
      `Queue items: ${queue.length}`,
      '',
    ].join('\n')
  }
  return `${JSON.stringify(data, null, 2)}\n`
}

async function main(argv: string[]): Promise<number> {
  const { positionals, flags } = parseArgs(argv)
  if (flags.has('version')) {
    process.stdout.write(`gamegrid-cli ${CLI_VERSION}\n`)
    return 0
  }
  if (flags.has('help') || positionals.length === 0) {
    process.stdout.write(HELP_TEXT)
    return 0
  }

  const cmd = positionals[0]!

  if (cmd === 'check') {
    const folder = positionals[1]
    if (!folder) {
      process.stderr.write('Error: missing folder argument. Usage: gamegrid-cli check <folder> [options]\n')
      return 2
    }
    try {
      const format = validateFormat(flagString(flags, 'format'))
      const failOn = validateFailOn(flagString(flags, 'fail-on'))
      const budgetsFile = flagString(flags, 'budgets')
      const maxFileRaw = flagString(flags, 'max-file-mb')
      const maxFileMb = maxFileRaw !== undefined ? Number(maxFileRaw) : undefined
      if (maxFileRaw !== undefined && (!Number.isFinite(maxFileMb) || (maxFileMb as number) <= 0)) {
        throw new Error(`Invalid --max-file-mb "${maxFileRaw}". Expected a positive number.`)
      }
      const report = await checkFolder(folder, { budgetsFile, maxFileMb, failOn })
      process.stdout.write(formatReport(report, format))
      return report.failed ? 1 : 0
    } catch (err) {
      process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`)
      return 2
    }
  }

  if (cmd === 'status' || cmd === 'readiness' || cmd === 'audits' || cmd === 'review') {
    try {
      const format = validateFormat(flagString(flags, 'format'))
      const { url, token } = resolveLoopbackEndpoint(flags)
      let pathAndQuery = '/agent/v1/status'
      if (cmd === 'readiness') {
        pathAndQuery = `/agent/v1/readiness${buildQuery([
          ['projectId', parsePositiveIntArg(flagString(flags, 'project'), 'project')],
          ['levelFileId', parsePositiveIntArg(flagString(flags, 'level'), 'level')],
        ])}`
      } else if (cmd === 'audits') {
        pathAndQuery = `/agent/v1/audits${buildQuery([
          ['projectId', parsePositiveIntArg(flagString(flags, 'project'), 'project')],
          ['auditId', flagString(flags, 'audit')],
        ])}`
      } else if (cmd === 'review') {
        pathAndQuery = `/agent/v1/review-summary${buildQuery([
          ['projectId', parsePositiveIntArg(flagString(flags, 'project'), 'project')],
        ])}`
      }
      const data = await fetchAgentJson(url, token, pathAndQuery)
      if (format === 'json') {
        process.stdout.write(`${JSON.stringify(data, null, 2)}\n`)
      } else {
        process.stdout.write(formatLiveText(cmd, data))
      }
      return 0
    } catch (err) {
      process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`)
      return 2
    }
  }

  process.stderr.write(`Error: unknown command "${cmd}". Run "gamegrid-cli --help" for usage.\n`)
  return 2
}

void main(process.argv.slice(2)).then((code) => {
  process.exitCode = code
})
