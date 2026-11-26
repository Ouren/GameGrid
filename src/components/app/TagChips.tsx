'use client'

import { Badge, Group, Popover, UnstyledButton } from '@mantine/core'
import React from 'react'

export interface TagChipData {
  name: string
  source: 'derived' | 'manual'
  overridden: boolean
}

const label = (t: TagChipData) => `${t.name}, ${t.source === 'derived' ? 'derived' : 'added by you'}${t.overridden && t.source === 'derived' ? ', kept by you' : ''}`

function Chip({ t, shrink }: { t: TagChipData; shrink?: boolean }) {
  return (
    <Badge role="listitem" variant={t.source === 'derived' && !t.overridden ? 'outline' : 'filled'} style={shrink ? { flex: '0 1 auto', minWidth: 0 } : undefined} aria-label={label(t)} title={label(t)}>
      {t.name}
      <span aria-hidden="true" style={{ opacity: 0.8, marginLeft: 4 }}>
        {t.source === 'derived' ? (t.overridden ? '· kept' : '· auto') : '· you'}
      </span>
    </Badge>
  )
}

/**
 * Derived tags are outlined; tags the user added are filled. The accessible name says which.
 * In a fixed-height row pass `max`: the chips then stay on one line (labels shrink and are cut with an
 * ellipsis rather than wrapping onto the rows around them) and the rest sit behind a "+N" button that
 * opens the full list, so nothing is only reachable by hovering.
 */
export function TagChips({ tags, max }: { tags: TagChipData[]; max?: number }) {
  if (tags.length === 0) return <span aria-label="No tags">none</span>
  const shown = max !== undefined ? tags.slice(0, max) : tags
  const rest = tags.slice(shown.length)
  return (
    <Group gap={4} role="list" aria-label="Tags" wrap={max !== undefined ? 'nowrap' : 'wrap'} style={max !== undefined ? { overflow: 'hidden', minWidth: 0 } : undefined}>
      {shown.map((t) => (
        <Chip key={t.name} t={t} shrink={max !== undefined} />
      ))}
      {rest.length > 0 ? (
        <span role="listitem" style={{ flex: '0 0 auto' }}>
          <Popover width={260} position="bottom-start" withArrow shadow="md" trapFocus returnFocus>
            <Popover.Target>
              <UnstyledButton
                aria-label={`Show ${rest.length} more tag${rest.length === 1 ? '' : 's'}`}
                data-testid="tags-more"
                style={{
                  flex: '0 0 auto',
                  minHeight: 24,
                  minWidth: 24,
                  padding: '0 6px',
                  border: '1px solid var(--mantine-color-default-border)',
                  borderRadius: 4,
                  fontSize: 12,
                }}
              >
                +{rest.length}
              </UnstyledButton>
            </Popover.Target>
            <Popover.Dropdown>
              <Group gap={4} role="list" aria-label="More tags">
                {rest.map((t) => (
                  <Chip key={t.name} t={t} />
                ))}
              </Group>
            </Popover.Dropdown>
          </Popover>
        </span>
      ) : null}
    </Group>
  )
}
