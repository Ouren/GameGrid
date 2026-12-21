'use client'

import { Button, Group, Text } from '@mantine/core'
import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react'

import { getDesktopBridge, type ExternalToolInfo } from '@/lib/desktopBridge'
import { buildEnginePathCopies, type EnginePathHint } from '@/lib/enginePaths'

const has = (name: 'openFile' | 'revealFile' | 'listTools') => () => typeof getDesktopBridge()?.[name] === 'function'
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
  'tool-not-found': 'That configured tool could not be found or is disabled.',
  'tool-missing': 'The configured executable could not be found on disk.',
  'launch-failed': 'GameGrid could not start that application.',
}

/**
 * "Open" (the OS default app), configured "Open in <Tool>" actions, and "Show in folder", for the
 * desktop app only: buttons are hidden when the preload functions are missing. The page only ever passes
 * the file id; the main process finds the real path and refuses what it must (code files and executables
 * cannot be opened).
 */
export function OpenReveal({
  fileId,
  isCode,
  ext,
  relPath,
  engineHint,
}: {
  fileId: number
  isCode: boolean
  ext?: string
  relPath?: string
  engineHint?: EnginePathHint | null
}) {
  const canOpen = useSyncExternalStore(never, has('openFile'), () => false)
  const canReveal = useSyncExternalStore(never, has('revealFile'), () => false)
  const canTools = useSyncExternalStore(never, has('listTools'), () => false)
  const [tools, setTools] = useState<ExternalToolInfo[]>([])
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  const normExt = String(ext ?? '').trim().replace(/^\.+/, '').toLowerCase()

  useEffect(() => {
    const bridge = getDesktopBridge()
    if (!canTools || !bridge?.listTools || typeof bridge.openFileWithTool !== 'function') return
    let stop = false
    void bridge
      .listTools()
      .then((list) => {
        if (!stop && Array.isArray(list)) setTools(list)
      })
      .catch(() => {
        if (!stop) setTools([])
      })
    return () => {
      stop = true
    }
  }, [canTools])

  const matchingTools = useMemo(() => {
    if (!canTools || isCode || !normExt) return []
    return tools.filter((t) => t.enabled && Array.isArray(t.extensions) && t.extensions.includes(normExt))
  }, [canTools, isCode, normExt, tools])

  const pathCopies = useMemo(
    () => (relPath ? buildEnginePathCopies(relPath, { engineHint }) : []),
    [relPath, engineHint],
  )

  if (!canOpen && !canReveal && matchingTools.length === 0 && pathCopies.length === 0) return null

  const copyText = (value: string) => {
    void navigator.clipboard?.writeText(value).catch(() => undefined)
    setMsg({ text: `Copied ${value}`, bad: false })
  }

  async function run(kind: 'open' | 'reveal' | { tool: ExternalToolInfo }) {
    setBusy(true)
    setMsg(null)
    try {
      const r =
        kind === 'open'
          ? await getDesktopBridge()?.openFile?.(fileId)
          : kind === 'reveal'
            ? await getDesktopBridge()?.revealFile?.(fileId)
            : await getDesktopBridge()?.openFileWithTool?.(fileId, kind.tool.id)
      if (r?.ok) {
        const text =
          kind === 'open'
            ? 'Opened with your default app.'
            : kind === 'reveal'
              ? 'Shown in your file manager.'
              : `Opened in ${kind.tool.name}.`
        setMsg({ text, bad: false })
      } else {
        setMsg({ text: (r?.reason && REASONS[r.reason]) || 'That did not work.', bad: true })
      }
    } catch {
      setMsg({ text: 'That did not work.', bad: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-testid="open-reveal">
      <Group gap="xs" wrap="wrap">
        {canOpen ? (
          <Button size="compact-md" variant="default" disabled={busy} onClick={() => void run('open')} data-testid="file-open" aria-describedby={isCode ? 'open-code-note' : undefined} title="Open with your computer's default app">
            Open
          </Button>
        ) : null}
        {matchingTools.map((tool) => (
          <Button
            key={tool.id}
            size="compact-md"
            variant="default"
            disabled={busy}
            onClick={() => void run({ tool })}
            data-testid="file-open-tool"
            title={`Open with ${tool.name}`}
          >
            Open in {tool.name}
          </Button>
        ))}
        {canReveal ? (
          <Button size="compact-md" variant="default" disabled={busy} onClick={() => void run('reveal')} data-testid="file-reveal">
            Show in folder
          </Button>
        ) : null}
        {pathCopies.map((c) => (
          <Button
            key={c.id}
            size="compact-md"
            variant="default"
            disabled={busy}
            onClick={() => copyText(c.value)}
            data-testid={`file-copy-path-${c.id}`}
            title={c.value}
          >
            {c.label}
          </Button>
        ))}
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
