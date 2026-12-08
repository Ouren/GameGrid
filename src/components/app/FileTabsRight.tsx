'use client'

import { Stack, Tabs, TabsList, TabsPanel, TabsTab } from '@mantine/core'
import React from 'react'

export interface FileTabsRightProps {
  /** Optional compact bar pinned above the tabs (e.g. Open/Reveal actions or a stale-export notice). */
  pinned?: React.ReactNode
  inspect: React.ReactNode
  links: React.ReactNode
  tasks: React.ReactNode
  linksCount: number
  /** Appends "+" to the Links count when the total is a lower bound. */
  linksCountIsLowerBound?: boolean
  tasksCount: number
}

/**
 * The file page's right-hand Details pane: Inspect (default), Links (N), and Tasks (N).
 * Keeps inactive panels mounted in the DOM (display: none) so form drafts and tab state survive switches,
 * and always keeps Links available even at zero count or on code files so index-only references stay reachable.
 */
export function FileTabsRight({
  pinned,
  inspect,
  links,
  tasks,
  linksCount,
  linksCountIsLowerBound = false,
  tasksCount,
}: FileTabsRightProps) {
  const linksLabel = `Links (${linksCount}${linksCountIsLowerBound ? '+' : ''})`
  const tasksLabel = `Tasks (${tasksCount})`

  return (
    <div data-testid="file-tabs-right">
      {pinned ? (
        <div data-testid="file-side-pinned" style={{ marginBottom: 8 }}>
          {pinned}
        </div>
      ) : null}
      <Tabs defaultValue="inspect" keepMounted keepMountedMode="display-none">
        <TabsList mb="sm">
          <TabsTab value="inspect" data-testid="file-side-tab-inspect">
            Inspect
          </TabsTab>
          <TabsTab value="links" data-testid="file-side-tab-links">
            {linksLabel}
          </TabsTab>
          <TabsTab value="tasks" data-testid="file-side-tab-tasks">
            {tasksLabel}
          </TabsTab>
        </TabsList>
        <TabsPanel value="inspect" data-testid="file-side-panel-inspect">
          <Stack gap="lg">{inspect}</Stack>
        </TabsPanel>
        <TabsPanel value="links" data-testid="file-side-panel-links">
          <Stack gap="lg">{links}</Stack>
        </TabsPanel>
        <TabsPanel value="tasks" data-testid="file-side-panel-tasks">
          <Stack gap="lg">{tasks}</Stack>
        </TabsPanel>
      </Tabs>
    </div>
  )
}
