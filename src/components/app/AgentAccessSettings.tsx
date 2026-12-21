'use client'

import { Button, Code, Group, Stack, Switch, Text, Title } from '@mantine/core'
import React, { useEffect, useState, useSyncExternalStore } from 'react'

import { getDesktopBridge } from '@/lib/desktopBridge'

const emptySubscribe = () => () => undefined

interface AgentStatusState {
  enabled: boolean
  allowWrites?: boolean
  url: string | null
  mcpScriptPath: string
}

function buildMcpConfigJson(mcpScriptPath: string): string {
  const args = mcpScriptPath ? [mcpScriptPath] : ['gamegrid-mcp']
  return JSON.stringify(
    {
      mcpServers: {
        gamegrid: {
          command: 'node',
          args,
        },
      },
    },
    null,
    2,
  )
}

/**
 * Settings > Connections > Local agents (MCP).
 * Opt-in read-only access for local AI coding tools and CLIs over loopback HTTP + stdio MCP.
 * Disabled by default; never displays or exposes bearer tokens in the UI.
 */
export function AgentAccessSettings() {
  const available = useSyncExternalStore(
    emptySubscribe,
    () => Boolean(getDesktopBridge()?.getAgentStatus),
    () => false,
  )
  const [status, setStatus] = useState<AgentStatusState>({ enabled: false, url: null, mcpScriptPath: '' })
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.gamegrid : undefined
    if (!api?.getAgentStatus) return
    let alive = true
    void api.getAgentStatus().then((next) => {
      if (alive) setStatus(next)
    })
    return () => {
      alive = false
    }
  }, [])

  const onToggle = async (checked: boolean) => {
    const api = typeof window !== 'undefined' ? window.gamegrid : undefined
    if (!api?.setAgentEnabled || busy) return
    setBusy(true)
    try {
      const next = await api.setAgentEnabled(checked, checked ? undefined : { allowWrites: false })
      setStatus(next)
    } finally {
      setBusy(false)
    }
  }

  const onToggleWrites = async (checked: boolean) => {
    const api = typeof window !== 'undefined' ? window.gamegrid : undefined
    if (!api?.setAgentEnabled || busy || !status.enabled) return
    setBusy(true)
    try {
      const next = await api.setAgentEnabled(true, { allowWrites: checked })
      setStatus(next)
    } finally {
      setBusy(false)
    }
  }

  const configText = buildMcpConfigJson(status.mcpScriptPath)

  const copyConfig = async () => {
    try {
      await navigator.clipboard.writeText(configText)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
    }
  }

  return (
    <section aria-labelledby="h-agents" data-testid="settings-agents">
      <Title order={3} size="h4" id="h-agents" mb="xs">
        Local agents (MCP)
      </Title>
      <Stack gap="sm" maw={560}>
        <Text size="sm" c="dimmed">
          Allow local AI assistants and command-line tools on this computer to read project status, file specs, dependency graphs, readiness reports, and audits. Access is read-only and bound to loopback with a per-launch token. Absolute folder paths, source code contents, and GitHub tokens are never exposed.
        </Text>

        {available ? (
          <Switch
            label="Allow local agents (read-only)"
            description="Off by default. Writes a local discovery file while GameGrid is running and removes it on quit."
            checked={status.enabled}
            disabled={busy}
            data-testid="agent-access-toggle"
            onChange={(e) => void onToggle(e.currentTarget.checked)}
          />
        ) : (
          <Text size="xs" c="dimmed">
            Open GameGrid as a desktop app to enable local agent access.
          </Text>
        )}

        {status.enabled ? (
          <Stack gap="xs" data-testid="agent-access-details">
            <Switch
              label="Allow scoped reversible writes (MCP Phase 2)"
              description="Off by default. Allows non-overwriting tags, Review Queue creation, Ship Gate reports, and action undo."
              checked={Boolean(status.allowWrites)}
              disabled={busy}
              data-testid="agent-writes-toggle"
              onChange={(e) => void onToggleWrites(e.currentTarget.checked)}
            />
            <Text size="xs" c="dimmed">
              {status.url ? `Listening on ${status.url}/agent/v1 (${status.allowWrites ? 'scoped writes enabled' : 'read-only'})` : 'Enabled — will listen on the next launch.'}
            </Text>
            <Code block style={{ fontSize: 12 }}>
              {configText}
            </Code>
            <Group gap="xs">
              <Button size="compact-sm" variant="default" onClick={() => void copyConfig()} data-testid="agent-copy-mcp-config">
                {copied ? 'Copied' : 'Copy MCP config'}
              </Button>
            </Group>
          </Stack>
        ) : null}
      </Stack>
    </section>
  )
}
