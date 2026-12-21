/**
 * `gamegrid-cli` entrypoint supporting headless CI checks (`check <folder>`) and live read-only
 * queries (`status`, `readiness`, `audits`, `review`) against GameGrid's loopback `/agent/v1/*` API.
 */
import {
  buildAgentQuery,
  CLI_VERSION,
  createHttpAgentClient,
  parsePositiveIntParam,
  type AgentClient,
} from '@/agent/client'

import { checkFolder, type FailOnMode } from './checkFolder'
import { formatReport, type OutputFormat } from './formatters'

declare const __GG_CLI_MAIN__: boolean | undefined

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

const VALUE_FLAGS = new Set(['max-file-mb', 'fail-on', 'format', 'budgets', 'project', 'audit', 'url', 'token', 'endpoint', 'level'])

interface ParsedArgs {
  positionals: string[]
  flags: Map<string, string | true>
  error?: string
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
        if (VALUE_FLAGS.has(key)) {
          if (next === undefined) {
            return { positionals, flags, error: `Missing value for --${key}.` }
          }
          flags.set(key, next)
          i++
        } else if (next !== undefined && !next.startsWith('-')) {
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

function parsePositiveIntFlag(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined
  try {
    return parsePositiveIntParam(raw, `--${name}`)
  } catch {
    throw new Error(`Invalid --${name} "${raw}". Expected a positive integer.`)
  }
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

export interface RunCliDeps {
  client?: AgentClient
  checkFolderFn?: typeof checkFolder
  stdout?: (text: string) => void
  stderr?: (text: string) => void
}

/** Runs `gamegrid-cli` with injectable adapters so live commands can be tested in-process. */
export async function runCli(argv: string[], deps: RunCliDeps = {}): Promise<number> {
  const out = deps.stdout ?? ((s) => process.stdout.write(s))
  const errOut = deps.stderr ?? ((s) => process.stderr.write(s))
  const runCheck = deps.checkFolderFn ?? checkFolder

  const { positionals, flags, error: parseError } = parseArgs(argv)
  if (parseError) {
    errOut(`Error: ${parseError}\n`)
    return 2
  }
  if (flags.has('version')) {
    out(`gamegrid-cli ${CLI_VERSION}\n`)
    return 0
  }
  if (flags.has('help') || positionals.length === 0) {
    out(HELP_TEXT)
    return 0
  }

  const cmd = positionals[0]!

  if (cmd === 'check') {
    const folder = positionals[1]
    if (!folder) {
      errOut('Error: missing folder argument. Usage: gamegrid-cli check <folder> [options]\n')
      return 2
    }
    try {
      const format = validateFormat(flagString(flags, 'format'))
      if (format === 'markdown') {
        throw new Error(`Invalid --format "markdown" for command "${cmd}". Expected text or json.`)
      }
      const failOn = validateFailOn(flagString(flags, 'fail-on'))
      const budgetsFile = flagString(flags, 'budgets')
      if (budgetsFile !== undefined && !budgetsFile.trim()) {
        throw new Error('Invalid --budgets value: path must not be empty.')
      }
      const maxFileRaw = flagString(flags, 'max-file-mb')
      const maxFileMb = maxFileRaw !== undefined ? Number(maxFileRaw) : undefined
      if (maxFileRaw !== undefined && (!Number.isFinite(maxFileMb) || (maxFileMb as number) <= 0)) {
        throw new Error(`Invalid --max-file-mb "${maxFileRaw}". Expected a positive number.`)
      }
      const report = await runCheck(folder, { budgetsFile, maxFileMb, failOn })
      out(formatReport(report, format))
      return report.failed ? 1 : 0
    } catch (err) {
      errOut(`Error: ${err instanceof Error ? err.message : String(err)}\n`)
      return 2
    }
  }

  if (cmd === 'status' || cmd === 'readiness' || cmd === 'audits' || cmd === 'review') {
    try {
      const format = validateFormat(flagString(flags, 'format'))
      if (format === 'markdown') {
        throw new Error(`Invalid --format "markdown" for command "${cmd}". Expected text or json.`)
      }
      const client =
        deps.client ??
        createHttpAgentClient({
          url: flagString(flags, 'url'),
          token: flagString(flags, 'token'),
        })
      let pathAndQuery = '/agent/v1/status'
      if (cmd === 'readiness') {
        pathAndQuery = `/agent/v1/readiness${buildAgentQuery([
          ['projectId', parsePositiveIntFlag(flagString(flags, 'project'), 'project')],
          ['levelFileId', parsePositiveIntFlag(flagString(flags, 'level'), 'level')],
        ])}`
      } else if (cmd === 'audits') {
        pathAndQuery = `/agent/v1/audits${buildAgentQuery([
          ['projectId', parsePositiveIntFlag(flagString(flags, 'project'), 'project')],
          ['auditId', flagString(flags, 'audit')],
        ])}`
      } else if (cmd === 'review') {
        pathAndQuery = `/agent/v1/review-summary${buildAgentQuery([
          ['projectId', parsePositiveIntFlag(flagString(flags, 'project'), 'project')],
        ])}`
      }
      const data = await client.getJson(pathAndQuery)
      if (format === 'json') {
        out(`${JSON.stringify(data, null, 2)}\n`)
      } else {
        out(formatLiveText(cmd, data))
      }
      return 0
    } catch (err) {
      errOut(`Error: ${err instanceof Error ? err.message : String(err)}\n`)
      return 2
    }
  }

  errOut(`Error: unknown command "${cmd}". Run "gamegrid-cli --help" for usage.\n`)
  return 2
}

if (typeof __GG_CLI_MAIN__ === 'boolean' && __GG_CLI_MAIN__) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}
