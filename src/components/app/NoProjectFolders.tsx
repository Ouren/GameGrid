import { Text } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

/** Shown where a project-wide check has nothing to look at, so "0 files" never reads as "all is well". */
export function NoProjectFolders() {
  return (
    <Text size="sm" data-testid="no-project-folders" style={{ border: '2px solid var(--mantine-color-orange-7)', borderRadius: 4, padding: '6px 10px', maxWidth: 820 }}>
      <span aria-hidden="true">{'▲'} </span>
      No folders belong to this project yet. Add a folder, or choose this project for one, on the{' '}
      <Link prefetch={false} className="gg-link" href="/sources">
        Sources page
      </Link>
      .
    </Text>
  )
}
