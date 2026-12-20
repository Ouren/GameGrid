'use client'

import { Checkbox, Group, Stack, Text } from '@mantine/core'
import React from 'react'

import { TrackerMark } from '@/components/app/TrackerMark'

import { GithubServicePanel, type GithubSetupSummary } from './GithubServicePanel'

export function ServicesStep({
  githubEnabled,
  onToggleGithub,
  projectId,
  projectName,
  onGithubSummaryChange,
  githubCommitRef,
}: {
  githubEnabled: boolean
  onToggleGithub: (checked: boolean) => void
  projectId: number
  projectName: string
  onGithubSummaryChange: (summary: GithubSetupSummary) => void
  githubCommitRef?: React.MutableRefObject<(() => Promise<boolean>) | null>
}) {
  return (
    <div data-testid="setup-step-services" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <Text size="sm" style={{ color: 'var(--gg-wiz-ink)' }}>
        Choose any external services you want to attach now. Everything here is optional and can be configured anytime in Settings.
      </Text>

      <div className="gg-wiz-sunken">
        <Stack gap="xs">
          <Checkbox
            checked={githubEnabled}
            onChange={(e) => onToggleGithub(e.currentTarget.checked)}
            data-testid="setup-service-github"
            label={
              <Group gap={6} wrap="nowrap">
                <TrackerMark tracker="github" size={15} />
                <span>
                  <strong>GitHub</strong> — Sync issues, pull requests, and commits with your project.
                </span>
              </Group>
            }
          />
        </Stack>
      </div>

      <Text size="xs" style={{ color: 'var(--gg-wiz-muted)' }}>
        Currently only GitHub is supported; additional services may be added in future versions.
      </Text>

      {githubEnabled ? (
        <GithubServicePanel
          projectId={projectId}
          projectName={projectName}
          onSummaryChange={onGithubSummaryChange}
          commitPendingRef={githubCommitRef}
        />
      ) : null}
    </div>
  )
}
