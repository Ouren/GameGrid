'use client'

import { Checkbox, Group, Stack, Text } from '@mantine/core'
import React from 'react'

import { TrackerMark } from '@/components/app/TrackerMark'

import { GithubServicePanel, type GithubSetupSummary } from './GithubServicePanel'
import { availableServices, type SetupServiceId } from './serviceRegistry'

export function ServicesStep({
  selected,
  onToggle,
  projectId,
  projectName,
  onGithubSummaryChange,
  githubCommitRef,
}: {
  selected: readonly SetupServiceId[]
  onToggle: (id: SetupServiceId, checked: boolean) => void
  projectId: number
  projectName: string
  onGithubSummaryChange: (summary: GithubSetupSummary) => void
  githubCommitRef?: React.MutableRefObject<(() => Promise<boolean>) | null>
}) {
  const services = availableServices()
  const githubChecked = selected.includes('github')

  return (
    <div data-testid="setup-step-services" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <Text size="sm" style={{ color: 'var(--gg-wiz-ink)' }}>
        Choose any external services you want to attach now. Everything here is optional and can be configured anytime in Settings.
      </Text>

      <div className="gg-wiz-sunken">
        <Stack gap="xs">
          {services.map((svc) => {
            const checked = selected.includes(svc.id)
            return (
              <Checkbox
                key={svc.id}
                checked={checked}
                onChange={(e) => onToggle(svc.id, e.currentTarget.checked)}
                data-testid={`setup-service-${svc.id}`}
                label={
                  <Group gap={6} wrap="nowrap">
                    <TrackerMark tracker={svc.tracker} size={15} />
                    <span>
                      <strong>{svc.name}</strong> — {svc.tagline}
                    </span>
                  </Group>
                }
              />
            )
          })}
        </Stack>
      </div>

      <Text size="xs" style={{ color: 'var(--gg-wiz-muted)' }}>
        Currently only GitHub is supported; additional services may be added in future versions.
      </Text>

      {githubChecked ? (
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
