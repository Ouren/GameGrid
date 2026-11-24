import { Badge, Group } from '@mantine/core'
import React from 'react'

export interface TagChipData {
  name: string
  source: 'derived' | 'manual'
  overridden: boolean
}

/** Derived tags are outlined; tags the user added are filled. The accessible name says which. */
export function TagChips({ tags }: { tags: TagChipData[] }) {
  if (tags.length === 0) return <span aria-label="No tags">none</span>
  return (
    <Group gap={4} role="list" aria-label="Tags">
      {tags.map((t) => (
        <Badge
          key={t.name}
          role="listitem"
          variant={t.source === 'derived' && !t.overridden ? 'outline' : 'filled'}
          aria-label={`${t.name}, ${t.source === 'derived' ? 'derived' : 'added by you'}${t.overridden && t.source === 'derived' ? ', kept by you' : ''}`}
        >
          {t.name}
          <span aria-hidden="true" style={{ opacity: 0.8, marginLeft: 4 }}>
            {t.source === 'derived' ? (t.overridden ? '· kept' : '· auto') : '· you'}
          </span>
        </Badge>
      ))}
    </Group>
  )
}
