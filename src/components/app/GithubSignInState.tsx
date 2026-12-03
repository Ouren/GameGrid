'use client'

import { Text } from '@mantine/core'
import React from 'react'

import { sourcesLine } from './githubView'
import { TrackerMark } from './TrackerMark'
import { useGithubStatus } from './useGithubStatus'

/** One line above the Git repositories on Sources: who is signed in to GitHub, or what to do about it. */
export function GithubSignInState() {
  const { status } = useGithubStatus()
  if (!status) return null
  const line = sourcesLine(status)
  return (
    <Text size="sm" mb="sm" fw={line.attention ? 600 : undefined} role="status" data-testid="github-sources-state">
      <TrackerMark size={16} /> {line.text}
      {line.action ? (
        <>
          {' '}
          <a className="gg-link" href="/settings#h-gh">
            {line.action}
          </a>
        </>
      ) : null}
    </Text>
  )
}
