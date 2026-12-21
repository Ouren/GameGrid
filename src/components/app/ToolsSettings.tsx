'use client'

import { Alert, Badge, Button, Group, Paper, Stack, Switch, Text, TextInput, Title } from '@mantine/core'
import React, { useEffect, useState, useSyncExternalStore } from 'react'

import { getDesktopBridge, type ExternalToolInfo } from '@/lib/desktopBridge'

const never = () => () => undefined
const hasDesktopTools = () => () => {
  const bridge = getDesktopBridge()
  return typeof bridge?.listTools === 'function' && typeof bridge.saveTools === 'function'
}

function normalizeClientExts(raw: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const part of raw.split(/[\s,;]+/)) {
    const ext = part.trim().replace(/^\.+/, '').toLowerCase()
    if (!ext || seen.has(ext)) continue
    seen.add(ext)
    out.push(ext)
  }
  return out
}

function makeToolId(name: string, existing: readonly ExternalToolInfo[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'tool'
  const taken = new Set(existing.map((t) => t.id))
  if (!taken.has(base)) return base
  let n = 2
  while (taken.has(`${base}-${n}`)) n++
  return `${base}-${n}`
}

/**
 * Settings > My tools: configures external DCC / game-engine executables on this machine (`tools.json`
 * in Electron `userData`). Never stores paths in profile preferences, and never spawns a shell.
 */
export function ToolsSettings() {
  const isDesktop = useSyncExternalStore(never, hasDesktopTools(), () => false)
  const [tools, setTools] = useState<ExternalToolInfo[]>([])
  const [detected, setDetected] = useState<Omit<ExternalToolInfo, 'id'>[]>([])
  const [detectRan, setDetectRan] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [name, setName] = useState('')
  const [execPath, setExecPath] = useState('')
  const [extensionsText, setExtensionsText] = useState('')
  const [argsText, setArgsText] = useState('{file}')

  useEffect(() => {
    const bridge = getDesktopBridge()
    if (!isDesktop || !bridge?.listTools) return
    let stop = false
    void bridge
      .listTools()
      .then((list) => {
        if (!stop && Array.isArray(list)) setTools(list)
      })
      .catch(() => undefined)
    return () => {
      stop = true
    }
  }, [isDesktop])

  const persist = async (next: ExternalToolInfo[], message: string) => {
    const bridge = getDesktopBridge()
    if (!bridge?.saveTools) return
    setBusy(true)
    setError(null)
    setStatus(null)
    try {
      const res = await bridge.saveTools(next)
      if (!res.ok) {
        setError('Could not save external tools.')
        return
      }
      setTools(res.tools)
      setStatus(message)
    } catch {
      setError('Could not save external tools.')
    } finally {
      setBusy(false)
    }
  }

  const handleDetect = async () => {
    const bridge = getDesktopBridge()
    if (!bridge?.detectTools) return
    setBusy(true)
    setError(null)
    setStatus(null)
    try {
      const list = await bridge.detectTools()
      setDetected(Array.isArray(list) ? list : [])
      setDetectRan(true)
    } catch {
      setError('Could not check installed applications on this machine.')
    } finally {
      setBusy(false)
    }
  }

  const handleBrowse = async () => {
    const bridge = getDesktopBridge()
    if (!bridge?.pickExecutable) return
    const picked = await bridge.pickExecutable().catch(() => null)
    if (picked?.path) setExecPath(picked.path)
  }

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleanName = name.trim()
    const cleanPath = execPath.trim()
    const exts = normalizeClientExts(extensionsText)
    if (!cleanName || !cleanPath || exts.length === 0) {
      setError('Enter a tool name, full executable path, and at least one asset file extension (for example: blend, glb, fbx).')
      return
    }
    const argsTemplate = argsText
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const entry: ExternalToolInfo = {
      id: makeToolId(cleanName, tools),
      name: cleanName,
      execPath: cleanPath,
      extensions: exts,
      argsTemplate: argsTemplate.length > 0 ? argsTemplate : ['{file}'],
      enabled: true,
    }
    const next = [...tools, entry]
    await persist(next, `Added ${cleanName}.`)
    setName('')
    setExecPath('')
    setExtensionsText('')
    setArgsText('{file}')
  }

  const unconfiguredDetected = detected.filter(
    (d) => !tools.some((t) => t.execPath.toLowerCase() === d.execPath.toLowerCase()),
  )

  return (
    <section aria-labelledby="h-tools" data-testid="settings-tools">
      <Title order={3} size="h4" id="h-tools" mb={4}>
        My tools
      </Title>
      <Text size="xs" c="dimmed" mb="xs" data-testid="scope-note-tools">
        Stored on this computer for external launching. Code files, scripts and executables are never opened.
      </Text>

      {!isDesktop ? (
        <Alert color="blue" variant="light" data-testid="tools-browser-note">
          External tool launching runs in the GameGrid desktop app so executable paths stay local to this machine.
        </Alert>
      ) : (
        <Stack gap="md">
          <Group gap="xs" wrap="wrap">
            <Button size="compact-sm" variant="default" disabled={busy} onClick={() => void handleDetect()} data-testid="tools-detect">
              Detect installed tools
            </Button>
            {status ? (
              <Text size="xs" c="green" role="status" data-testid="tools-status">
                {status}
              </Text>
            ) : null}
          </Group>

          {error ? (
            <Alert color="red" role="alert" data-testid="tools-error">
              {error}
            </Alert>
          ) : null}

          {detectRan ? (
            <Paper withBorder p="xs" data-testid="tools-detected-list">
              <Text size="xs" fw={600} mb={6}>
                Detected on this computer
              </Text>
              {unconfiguredDetected.length === 0 ? (
                <Text size="xs" c="dimmed">
                  {detected.length === 0 ? 'No standard DCC or engine installs were found in default folders.' : 'All detected applications are already added below.'}
                </Text>
              ) : (
                <Group gap="xs" wrap="wrap">
                  {unconfiguredDetected.map((d) => (
                    <Button
                      key={d.execPath}
                      size="compact-xs"
                      variant="light"
                      disabled={busy}
                      data-testid="tools-add-detected"
                      onClick={() =>
                        void persist(
                          [...tools, { ...d, id: makeToolId(d.name, tools) }],
                          `Added ${d.name}.`,
                        )
                      }
                    >
                      + Add {d.name}
                    </Button>
                  ))}
                </Group>
              )}
            </Paper>
          ) : null}

          {tools.length > 0 ? (
            <Stack gap="xs" data-testid="tools-list">
              {tools.map((tool) => (
                <Paper key={tool.id} withBorder p="xs" data-testid={`tool-item-${tool.id}`}>
                  <Group justify="space-between" align="flex-start" wrap="wrap" gap="xs">
                    <div style={{ minWidth: 0, flex: '1 1 240px' }}>
                      <Group gap="xs" align="center" mb={4}>
                        <Text size="sm" fw={600}>
                          {tool.name}
                        </Text>
                        <Switch
                          size="xs"
                          aria-label={`Enable ${tool.name}`}
                          checked={tool.enabled}
                          disabled={busy}
                          onChange={(e) => {
                            const checked = e.currentTarget.checked
                            void persist(
                              tools.map((t) => (t.id === tool.id ? { ...t, enabled: checked } : t)),
                              `${checked ? 'Enabled' : 'Disabled'} ${tool.name}.`,
                            )
                          }}
                        />
                      </Group>
                      <Text size="xs" c="dimmed" ff="monospace" style={{ wordBreak: 'break-all' }}>
                        {tool.execPath}
                      </Text>
                      <Group gap={4} mt={6} wrap="wrap">
                        {tool.extensions.map((ext) => (
                          <Badge key={ext} size="xs" variant="default">
                            .{ext}
                          </Badge>
                        ))}
                      </Group>
                    </div>
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      color="red"
                      disabled={busy}
                      onClick={() =>
                        void persist(
                          tools.filter((t) => t.id !== tool.id),
                          `Removed ${tool.name}.`,
                        )
                      }
                    >
                      Remove
                    </Button>
                  </Group>
                </Paper>
              ))}
            </Stack>
          ) : (
            <Text size="xs" c="dimmed">
              No custom tools configured yet. Detect installed tools above or add one below.
            </Text>
          )}

          <form onSubmit={(e) => void handleAdd(e)} data-testid="tools-add-form">
            <Stack gap="xs">
              <Text size="sm" fw={600}>
                Add application
              </Text>
              <Group grow align="flex-end" wrap="wrap">
                <TextInput
                  label="Tool name"
                  placeholder="Blender 4.3"
                  value={name}
                  onChange={(e) => setName(e.currentTarget.value)}
                  data-testid="tools-input-name"
                />
                <TextInput
                  label="File extensions"
                  placeholder="blend, glb, fbx, obj"
                  value={extensionsText}
                  onChange={(e) => setExtensionsText(e.currentTarget.value)}
                  data-testid="tools-input-exts"
                />
              </Group>
              <Group align="flex-end" wrap="nowrap">
                <TextInput
                  style={{ flex: 1 }}
                  label="Executable path"
                  placeholder="C:\Program Files\Blender Foundation\Blender 4.3\blender.exe"
                  value={execPath}
                  onChange={(e) => setExecPath(e.currentTarget.value)}
                  data-testid="tools-input-path"
                />
                <Button variant="default" size="sm" onClick={() => void handleBrowse()} data-testid="tools-browse">
                  Browse&hellip;
                </Button>
              </Group>
              <Group align="flex-end" justify="space-between" wrap="wrap">
                <TextInput
                  style={{ flex: '1 1 220px' }}
                  label="Arguments"
                  description="Use {file} where the asset path goes."
                  value={argsText}
                  onChange={(e) => setArgsText(e.currentTarget.value)}
                  data-testid="tools-input-args"
                />
                <Button type="submit" size="sm" variant="filled" disabled={busy} data-testid="tools-submit">
                  Add tool
                </Button>
              </Group>
            </Stack>
          </form>
        </Stack>
      )}
    </section>
  )
}
