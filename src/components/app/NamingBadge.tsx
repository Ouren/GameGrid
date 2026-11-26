import React from 'react'

/** Shape + word + colour for each severity, shared by naming and audit results. */
export const SEVERITY_LOOK: Record<string, { icon: string; color: string }> = {
  error: { icon: '✕', color: 'var(--mantine-color-red-7)' },
  warning: { icon: '▲', color: 'var(--mantine-color-orange-7)' },
  info: { icon: 'ℹ', color: 'var(--mantine-color-blue-6)' },
  pass: { icon: '✓', color: 'var(--mantine-color-green-7)' },
}

export function NamingBadge({ severity, word, testId = 'naming-badge', title }: { severity: string; word: string; testId?: string; title?: string }) {
  const look = SEVERITY_LOOK[severity] ?? SEVERITY_LOOK.info!
  return (
    <span data-testid={testId} data-severity={severity} title={title} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: `2px solid ${look.color}`, borderRadius: 4, padding: '0 6px', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
      <span aria-hidden="true">{look.icon}</span>
      {word}
    </span>
  )
}

/** The badge for a file's derived naming tags (effective tags, so one the user removed stays removed). */
export function namingTagSeverity(tags: readonly { name: string }[]): 'error' | 'warning' | null {
  if (tags.some((t) => t.name === 'naming-error')) return 'error'
  return tags.some((t) => t.name === 'naming-warning') ? 'warning' : null
}

export function FileNamingBadge({ tags }: { tags: readonly { name: string }[] }) {
  const severity = namingTagSeverity(tags)
  return severity ? <NamingBadge severity={severity} word={`Naming ${severity}`} testId="file-naming-badge" title="Open the file to see its naming result" /> : null
}
