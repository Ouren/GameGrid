import { Badge } from '@mantine/core'
import React from 'react'

import { VCS_PROVIDER_LABELS, type VcsLockEntry } from '@/model/vcsLockTypes'

export function VcsLockBadge({ lock }: { lock: VcsLockEntry }) {
  const providerLabel = VCS_PROVIDER_LABELS[lock.provider] ?? lock.provider
  const verb = lock.exclusive ? 'Locked' : 'Checked out'
  const text = lock.isMine ? `${verb} (you)` : `${verb}: ${lock.owner}`
  const description = `${providerLabel} · ${lock.exclusive ? 'Exclusive lock' : 'Checked out'} by ${lock.owner}${lock.detail ? ` (${lock.detail})` : ''}`

  return (
    <Badge
      size="xs"
      variant="light"
      color={lock.isMine ? 'blue' : 'orange'}
      data-testid="vcs-lock-badge"
      data-provider={lock.provider}
      data-mine={lock.isMine ? 'true' : 'false'}
      title={description}
      aria-label={description}
    >
      {text}
    </Badge>
  )
}
