/**
 * Output formatters (`text`, `json`, `markdown`) for headless `gamegrid-cli check` reports.
 */
import type { CliCheckReport } from './checkFolder'

export type OutputFormat = 'text' | 'json' | 'markdown'

export function formatJson(report: CliCheckReport): string {
  return `${JSON.stringify(report, null, 2)}\n`
}

export function formatText(report: CliCheckReport): string {
  const lines: string[] = []
  lines.push(`GameGrid Check: ${report.folder}`)
  lines.push(
    `Scanned ${report.scannedFiles} files (${report.codeFilesSkipped} code files skipped) — ` +
      `${report.assetsChecked.images} images, ${report.assetsChecked.audio} audio, ` +
      `${report.assetsChecked.meshes} meshes, ${report.assetsChecked.godot} godot, ` +
      `${report.assetsChecked.unityMeta} unity meta`,
  )
  if (report.truncated) lines.push('Note: file scan reached the maximum file cap and was truncated.')
  if (report.skippedSymlinks > 0) lines.push(`Note: skipped ${report.skippedSymlinks} symlink(s) outside root or unreadable.`)
  if (report.unreadableDirs > 0) lines.push(`Note: skipped ${report.unreadableDirs} unreadable directorie(s).`)

  if (report.findings.length > 0) {
    lines.push('')
    for (const f of report.findings) {
      const level = f.severity === 'error' ? 'ERROR' : 'WARN '
      lines.push(`[${level}] ${f.code} ${f.relPath}: ${f.message}`)
    }
  }

  lines.push('')
  const verdict = report.failed ? 'FAIL' : 'PASS'
  lines.push(
    `${verdict}: ${report.summary.errors} error(s), ${report.summary.warnings} warning(s) (fail-on: ${report.failOn})`,
  )
  return `${lines.join('\n')}\n`
}

function escapeCell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ')
}

export function formatMarkdown(report: CliCheckReport): string {
  const verdict = report.failed ? 'FAIL' : 'PASS'
  const lines: string[] = []
  lines.push(`## GameGrid Check — ${verdict}`)
  lines.push('')
  lines.push(
    `Folder \`${report.folder}\`: **${report.summary.errors} error(s)**, **${report.summary.warnings} warning(s)** ` +
      `across ${report.scannedFiles} files (${report.codeFilesSkipped} code files skipped, fail-on: \`${report.failOn}\`).`,
  )
  if (report.truncated) {
    lines.push('')
    lines.push('> Scan reached the file limit and was truncated.')
  }

  if (report.findings.length > 0) {
    lines.push('')
    lines.push('| Severity | Code | Path | Message |')
    lines.push('| :--- | :--- | :--- | :--- |')
    for (const f of report.findings) {
      lines.push(
        `| ${f.severity.toUpperCase()} | \`${escapeCell(f.code)}\` | \`${escapeCell(f.relPath)}\` | ${escapeCell(f.message)} |`,
      )
    }
  } else {
    lines.push('')
    lines.push('No issues found.')
  }
  return `${lines.join('\n')}\n`
}

export function formatReport(report: CliCheckReport, format: OutputFormat): string {
  switch (format) {
    case 'json':
      return formatJson(report)
    case 'markdown':
      return formatMarkdown(report)
    default:
      return formatText(report)
  }
}
