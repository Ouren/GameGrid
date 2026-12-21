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

interface RecentAgentAction {
  id: string
  at: string
  action: string
  summary: string
  undoData: Record<string, unknown> | null
  undoneAt?: string
}

function formatShortTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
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
  const [actions, setActions] = useState<RecentAgentAction[]>([])
  const [actionsBusy, setActionsBusy] = useState(false)
  const [undoingId, setUndoingId] = useState<string | null>(null)
  const [actionsError, setActionsError] = useState<string | null>(null)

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

  useEffect(() => {
    const ctrl = new AbortController()
    void (async () => {
      try {
        const res = await fetch('/runtime/agent-actions', { signal: ctrl.signal, cache: 'no-store' })
        if (!res.ok) return
        const data = (await res.json()) as { actions?: RecentAgentAction[] }
        if (!ctrl.signal.aborted && Array.isArray(data.actions)) {
          setActions(data.actions)
          setActionsError(null)
        }
      } catch {
        // Ignore abort / initial offline fetch errors
      }
    })()
    return () => ctrl.abort()
  }, [])

  const refreshActions = async () => {
    if (actionsBusy) return
    setActionsBusy(true)
    setActionsError(null)
    try {
      const res = await fetch('/runtime/agent-actions', { cache: 'no-store' })
      if (!res.ok) {
        setActionsError('Could not load recent agent actions.')
        return
      }
      const data = (await res.json()) as { actions?: RecentAgentAction[] }
      setActions(Array.isArray(data.actions) ? data.actions : [])
    } catch {
      setActionsError('Could not load recent agent actions.')
    } finally {
      setActionsBusy(false)
    }
  }

  const undoAction = async (actionId: string) => {
    if (undoingId) return
    setUndoingId(actionId)
    setActionsError(null)
    try {
      const res = await fetch('/runtime/agent-actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actionId }),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null
        setActionsError(body?.error ?? 'Could not undo action.')
        return
      }
      const listRes = await fetch('/runtime/agent-actions', { cache: 'no-store' })
      if (listRes.ok) {
        const data = (await listRes.json()) as { actions?: RecentAgentAction[] }
        setActions(Array.isArray(data.actions) ? data.actions : [])
      }
    } catch {
      setActionsError('Could not undo action.')
    } finally {
      setUndoingId(null)
    }
  }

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
          Allow local AI assistants and command-line tools on this computer to inspect project status, file specs, dependency graphs, readiness reports, and audits. Access is read-only by default and bound to loopback with a per-launch token; scoped reversible writes are off by default behind a separate toggle. Absolute folder paths, source code contents, and GitHub tokens are never exposed.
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

        {actions.length > 0 || status.allowWrites ? (
          <Stack gap="xs" mt="xs" data-testid="agent-actions-list">
            <Group justify="space-between" align="center">
              <Text size="sm" fw={600}>
                Recent agent actions
              </Text>
              <Button size="compact-xs" variant="default" disabled={actionsBusy} onClick={() => void refreshActions()}>
                Refresh
              </Button>
            </Group>
            {actionsError ? (
              <Text size="xs" c="red">
                {actionsError}
              </Text>
            ) : null}
            {actions.length === 0 ? (
              <Text size="xs" c="dimmed">
                No agent write actions recorded yet.
              </Text>
            ) : (
              <Stack gap={6}>
                {actions.slice(0, 20).map((a) => (
                  <Group key={a.id} justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
                    <Stack gap={0} style={{ minWidth: 0 }}>
                      <Text size="xs" style={{ wordBreak: 'break-word' }}>
                        {a.summary}
                      </Text>
                      <Text size="xs" c="dimmed">
                        {formatShortTime(a.at)}
                      </Text>
                    </Stack>
                    {a.undoneAt ? (
                      <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                        Undone
                      </Text>
                    ) : a.undoData ? (
                      <Button
                        size="compact-xs"
                        variant="default"
                        disabled={undoingId !== null}
                        data-testid={`agent-action-undo-${a.id}`}
                        onClick={() => void undoAction(a.id)}
                        style={{ flexShrink: 0 }}
                      >
                        {undoingId === a.id ? 'Undoing…' : 'Undo'}
                      </Button>
                    ) : (
                      <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                        Report
                      </Text>
                    )}
                  </Group>
                ))}
              </Stack>
            )}
          </Stack>
        ) : null}
      </Stack>
    </section>
  )
}
