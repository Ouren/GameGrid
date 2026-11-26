'use client'

import { Button, Group, Text } from '@mantine/core'
import React, { useState, useSyncExternalStore } from 'react'

const has = (name: 'openFile' | 'revealFile') => () => typeof window !== 'undefined' && typeof window.gamegrid?.[name] === 'function'
const never = () => () => undefined

/** Plain-language text for the reasons the desktop shell can give. */
const REASONS: Record<string, string> = {
  'not-allowed': 'GameGrid is not allowed to do that here.',
  'bad-id': 'That file could not be found.',
  'code-file': 'Code files can only be shown in their folder.',
  'not-found': 'The file is no longer on disk. Rescan the folder.',
  server: 'GameGrid could not look up the file. Try again.',
  'not-openable': 'This kind of file (a program or script) is not opened from GameGrid. You can show it in its folder.',
  'no-app': 'No app is set up to open this file type.',
}

/**
 * "Open" (the OS default app) and "Show in folder", for the desktop app only: both buttons are hidden
 * when the preload functions are missing. The page only ever passes the file id; the main process
 * finds the real path and refuses what it must (code files and executables cannot be opened).
 */
export function OpenReveal({ fileId, isCode }: { fileId: number; isCode: boolean }) {
  const canOpen = useSyncExternalStore(never, has('openFile'), () => false)
  const canReveal = useSyncExternalStore(never, has('revealFile'), () => false)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  if (!canOpen && !canReveal) return null

  async function run(kind: 'open' | 'reveal') {
    setBusy(true)
    setMsg(null)
    try {
      const r = await (kind === 'open' ? window.gamegrid?.openFile?.(fileId) : window.gamegrid?.revealFile?.(fileId))
      if (r?.ok) setMsg({ text: kind === 'open' ? 'Opened with your default app.' : 'Shown in your file manager.', bad: false })
      else setMsg({ text: (r?.reason && REASONS[r.reason]) || 'That did not work.', bad: true })
    } catch {
      setMsg({ text: 'That did not work.', bad: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-testid="open-reveal">
      <Group gap="xs">
        {canOpen ? (
          <Button size="compact-md" variant="default" disabled={busy} onClick={() => void run('open')} data-testid="file-open" aria-describedby={isCode ? 'open-code-note' : undefined} title="Open with your computer's default app">
            Open
          </Button>
        ) : null}
        {canReveal ? (
          <Button size="compact-md" variant="default" disabled={busy} onClick={() => void run('reveal')} data-testid="file-reveal">
            Show in folder
          </Button>
        ) : null}
      </Group>
      {isCode ? (
        <Text size="xs" id="open-code-note" data-testid="open-code-note">
          Code files cannot be opened from GameGrid, but you can show them in the folder.
        </Text>
      ) : null}
      {msg ? (
        <Text size="sm" c={msg.bad ? 'red' : undefined} role={msg.bad ? 'alert' : 'status'} data-testid="open-reveal-message">
          {msg.text}
        </Text>
      ) : null}
    </div>
  )
}
