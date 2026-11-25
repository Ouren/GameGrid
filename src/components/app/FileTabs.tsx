'use client'

import { Tabs, TabsList, TabsPanel, TabsTab } from '@mantine/core'
import React, { useState } from 'react'

import { HistoryList } from './HistoryList'

/** The file page's main area: the preview (shown first, and kept alive) and the file's change history. */
export function FileTabs({ fileId, preview }: { fileId: number; preview: React.ReactNode }) {
  const [tab, setTab] = useState('preview')
  return (
    <Tabs keepMountedMode="display-none" value={tab} onChange={(v) => setTab(v ?? 'preview')}>
      <TabsList mb="sm">
        <TabsTab value="preview" data-testid="file-tab-preview">
          Preview
        </TabsTab>
        <TabsTab value="history" data-testid="file-tab-history">
          History
        </TabsTab>
      </TabsList>
      <TabsPanel value="preview">{preview}</TabsPanel>
      <TabsPanel value="history">
        {/* Read each time the tab opens, so a change made a moment ago is there. */}
        {tab === 'history' ? <HistoryList url={`/files/${fileId}/history?limit=50`} emptyText="No changes have been recorded for this file yet." /> : null}
      </TabsPanel>
    </Tabs>
  )
}
