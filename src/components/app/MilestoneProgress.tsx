import { Progress, Text } from '@mantine/core'
import React from 'react'

/** Progress said in words first; the bar only repeats it. */
export function MilestoneProgress({ done, total, label }: { done: number; total: number; label: string }) {
  const percent = total ? Math.round((done / total) * 100) : 0
  return (
    <div data-testid="milestone-progress" style={{ minWidth: 160 }}>
      <Text size="sm">{total ? `${done} of ${total} done (${percent}%)` : 'No tasks'}</Text>
      {total ? <Progress value={percent} aria-label={`Progress of ${label}`} /> : null}
    </div>
  )
}
