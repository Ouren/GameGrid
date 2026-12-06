import { Badge, Group, Stack, Text } from '@mantine/core'
import React from 'react'

import type { BudgetEvaluation } from '@/model/budgets'
import type { SpecDelta } from '@/model/fileSpecs'

export function BudgetStrip({ evaluation, scopeLabel }: { evaluation: BudgetEvaluation; scopeLabel?: string }) {
  const badge =
    evaluation.status === 'warn'
      ? {
          color: 'orange',
          glyph: '▲',
          label: `${evaluation.violations.length} budget warning${evaluation.violations.length === 1 ? '' : 's'}`,
        }
      : evaluation.status === 'nanite-exempt'
        ? { color: 'blue', glyph: '◆', label: 'Nanite exempt' }
        : { color: 'green', glyph: '✓', label: 'Within budget' }

  return (
    <Stack gap={4} data-testid="budget-strip" data-status={evaluation.status}>
      <Group gap="xs" wrap="wrap" align="center">
        {scopeLabel ? (
          <Text size="xs" c="dimmed" fw={600}>
            {scopeLabel}
          </Text>
        ) : null}
        <Badge variant="light" color={badge.color} size="sm" data-testid="budget-badge">
          <span aria-hidden="true">{badge.glyph}</span>&nbsp;{badge.label}
        </Badge>
        {evaluation.naniteExempt && evaluation.status === 'warn' ? (
          <Badge variant="light" color="blue" size="sm">
            ◆ Nanite exempt (tris/LODs)
          </Badge>
        ) : null}
      </Group>
      {evaluation.violations.length > 0 ? (
        <ul style={{ margin: 0, paddingLeft: 18 }} data-testid="budget-violations">
          {evaluation.violations.map((v) => (
            <li key={v.code + v.message}>
              <Text size="xs" c="dimmed">
                {v.message}
              </Text>
            </li>
          ))}
        </ul>
      ) : null}
    </Stack>
  )
}

export function PerfDeltaStrip({ deltas, label }: { deltas: SpecDelta[]; label?: string }) {
  if (deltas.length === 0) return null

  return (
    <Group gap="xs" wrap="wrap" align="center" data-testid="perf-delta-strip">
      {label ? (
        <Text size="xs" c="dimmed" fw={600}>
          {label}:
        </Text>
      ) : null}
      {deltas.map((d) => {
        const color = d.direction === 'better' ? 'green' : d.direction === 'worse' ? 'orange' : 'gray'
        const glyph = d.direction === 'better' ? '↓' : d.direction === 'worse' ? '↑' : '•'
        return (
          <Badge key={d.key} variant="light" color={color} size="sm" data-testid={`perf-delta-${d.key}`}>
            <span aria-hidden="true">{glyph}</span>&nbsp;{d.summary}
          </Badge>
        )
      })}
    </Group>
  )
}
