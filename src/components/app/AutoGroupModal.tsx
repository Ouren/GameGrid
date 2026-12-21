'use client'

import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Divider,
  Group,
  Modal,
  NativeSelect,
  ScrollArea,
  Stack,
  Text,
  TextInput,
} from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useCallback, useState } from 'react'

import type { ApplyAutoGroupResult, AutoGroupPlan, AutoGroupProposal } from '@/model/autoGroup'
import { ASSET_TYPES, type AssetType } from '@/naming/assetFromFiles'

const TYPE_OPTIONS = ASSET_TYPES.map((t) => ({ value: t, label: t }))

interface DraftEdit {
  name: string
  assetType: AssetType
}

export function AutoGroupButton({
  label = 'Auto-group files',
  folder,
  sourceId,
  variant = 'default',
  testId = 'auto-group-open',
}: {
  label?: string
  folder?: string
  sourceId?: string
  variant?: 'default' | 'light' | 'filled'
  testId?: string
}) {
  const router = useRouter()
  const [opened, setOpened] = useState(false)
  const [includeSingles, setIncludeSingles] = useState(false)
  const [loading, setLoading] = useState(false)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [plan, setPlan] = useState<AutoGroupPlan | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [edits, setEdits] = useState<Record<string, DraftEdit>>({})
  const [result, setResult] = useState<ApplyAutoGroupResult | null>(null)

  const loadPlan = useCallback(
    async (withSingles: boolean) => {
      setLoading(true)
      setError(null)
      setResult(null)
      try {
        const params = new URLSearchParams()
        if (sourceId) params.set('sourceId', sourceId)
        if (folder) params.set('folder', folder)
        if (withSingles) params.set('includeSingles', '1')
        const qs = params.toString()
        const res = await fetch(qs ? `/runtime/auto-group?${qs}` : '/runtime/auto-group', {
          cache: 'no-store',
        })
        if (!res.ok) {
          const data = (await res.json().catch(() => null)) as { error?: string } | null
          setError(data?.error ?? 'Could not analyze files for grouping.')
          return
        }
        const data = (await res.json()) as AutoGroupPlan
        setPlan(data)
        setSelected(new Set(data.proposals.map((p) => p.key)))
        const nextEdits: Record<string, DraftEdit> = {}
        for (const p of data.proposals) {
          nextEdits[p.key] = { name: p.name, assetType: p.assetType }
        }
        setEdits(nextEdits)
      } catch {
        setError('Could not load auto-group proposals.')
      } finally {
        setLoading(false)
      }
    },
    [folder, sourceId],
  )

  const handleOpen = () => {
    setOpened(true)
    void loadPlan(includeSingles)
  }

  const toggleSingleMode = (checked: boolean) => {
    setIncludeSingles(checked)
    void loadPlan(checked)
  }

  const toggleKey = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const updateEdit = (key: string, patch: Partial<DraftEdit>, fallback: AutoGroupProposal) => {
    setEdits((prev) => {
      const curr = prev[key] ?? { name: fallback.name, assetType: fallback.assetType }
      return { ...prev, [key]: { ...curr, ...patch } }
    })
  }

  const applySelected = async () => {
    if (!plan) return
    const chosen = plan.proposals.filter((p) => selected.has(p.key))
    if (!chosen.length) return
    setApplying(true)
    setError(null)
    try {
      const res = await fetch('/runtime/auto-group', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          proposals: chosen.map((p) => {
            const edit = edits[p.key]
            return {
              name: (edit?.name ?? p.name).trim() || p.name,
              assetType: edit?.assetType ?? p.assetType,
              action: p.action,
              existingAssetId: p.existingAssetId,
              versions: p.versions.map((v) => ({ label: v.label, fileIds: v.fileIds })),
              sharedFileIds: p.sharedFiles.map((f) => f.fileId),
            }
          }),
        }),
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null
        setError(data?.error ?? 'Could not apply asset groups.')
        return
      }
      const data = (await res.json()) as ApplyAutoGroupResult
      setResult(data)
      router.refresh()
    } catch {
      setError('Could not apply asset groups.')
    } finally {
      setApplying(false)
    }
  }

  const selectedCount = plan ? plan.proposals.filter((p) => selected.has(p.key)).length : 0

  return (
    <>
      <Button size="compact-sm" variant={variant} data-testid={testId} onClick={handleOpen}>
        {label}
      </Button>
      <Modal
        opened={opened}
        onClose={() => setOpened(false)}
        title="Auto-group files into assets"
        size="xl"
        data-testid="auto-group-modal"
      >
        <Stack gap="sm">
          {result ? (
            <Stack gap="sm" data-testid="auto-group-result">
              <Alert color={result.errors.length ? 'orange' : 'green'} variant="light">
                Created {result.createdAssets} asset{result.createdAssets === 1 ? '' : 's'}
                {result.updatedAssets > 0
                  ? `, updated ${result.updatedAssets} existing asset${result.updatedAssets === 1 ? '' : 's'}`
                  : ''}
                , and added {result.createdVersions} version{result.createdVersions === 1 ? '' : 's'}.
              </Alert>
              {result.errors.length > 0 ? (
                <Stack gap={4}>
                  {result.errors.map((msg, idx) => (
                    <Text key={idx} size="xs" c="orange">
                      {msg}
                    </Text>
                  ))}
                </Stack>
              ) : null}
              <Group justify="flex-end">
                <Button size="compact-sm" onClick={() => setOpened(false)}>
                  Done
                </Button>
              </Group>
            </Stack>
          ) : (
            <>
              <Group justify="space-between" wrap="wrap" gap="sm">
                <Text size="sm" c="dimmed">
                  {loading
                    ? 'Scanning indexed files…'
                    : plan
                      ? `Scanned ${plan.scannedFiles.toLocaleString('en-US')} files (${plan.alreadyTrackedFiles.toLocaleString('en-US')} already tracked) · ${plan.proposals.length} group${plan.proposals.length === 1 ? '' : 's'} proposed${plan.truncated ? ' (capped)' : ''}`
                      : 'No results yet.'}
                </Text>
                <Group gap="xs">
                  <Checkbox
                    size="xs"
                    label="Include single ungrouped files"
                    checked={includeSingles}
                    onChange={(e) => toggleSingleMode(e.currentTarget.checked)}
                    disabled={loading || applying}
                  />
                  <Button
                    size="compact-xs"
                    variant="default"
                    disabled={!plan?.proposals.length || applying}
                    onClick={() => setSelected(new Set(plan?.proposals.map((p) => p.key) ?? []))}
                  >
                    Select all
                  </Button>
                  <Button
                    size="compact-xs"
                    variant="default"
                    disabled={!selectedCount || applying}
                    onClick={() => setSelected(new Set())}
                  >
                    Clear
                  </Button>
                </Group>
              </Group>

              {error ? (
                <Alert color="red" variant="light">
                  {error}
                </Alert>
              ) : null}

              {!loading && plan && plan.proposals.length === 0 ? (
                <Text size="sm" c="dimmed">
                  No new multi-file groups, version chains, PBR texture sets, or source-export pairs were found.
                </Text>
              ) : (
                <ScrollArea.Autosize mah={420} type="auto" data-testid="auto-group-list">
                  <Stack gap="xs" pr="xs">
                    {(plan?.proposals ?? []).map((p) => {
                      const checked = selected.has(p.key)
                      const edit = edits[p.key] ?? { name: p.name, assetType: p.assetType }
                      const pbrFiles = [
                        ...p.sharedFiles.filter((f) => f.role === 'pbr'),
                        ...p.versions.flatMap((v) => v.files.filter((f) => f.role === 'pbr')),
                      ]
                      return (
                        <Stack
                          key={p.key}
                          gap={6}
                          p="xs"
                          data-testid="auto-group-row"
                          style={{
                            border: '1px solid var(--mantine-color-default-border)',
                            borderRadius: 'var(--mantine-radius-sm)',
                            opacity: checked ? 1 : 0.72,
                          }}
                        >
                          <Group gap="sm" align="center" wrap="wrap">
                            <Checkbox
                              checked={checked}
                              aria-label={`Select group ${p.name}`}
                              onChange={() => toggleKey(p.key)}
                              disabled={applying}
                            />
                            <TextInput
                              size="xs"
                              aria-label={`Asset name for ${p.name}`}
                              value={edit.name}
                              onChange={(e) => updateEdit(p.key, { name: e.currentTarget.value }, p)}
                              disabled={applying || p.action === 'append-versions'}
                              style={{ flex: '1 1 180px', minWidth: 160 }}
                            />
                            <NativeSelect
                              size="xs"
                              aria-label={`Asset type for ${p.name}`}
                              data={TYPE_OPTIONS}
                              value={edit.assetType}
                              onChange={(e) =>
                                updateEdit(p.key, { assetType: e.currentTarget.value as AssetType }, p)
                              }
                              disabled={applying || p.action === 'append-versions'}
                              style={{ width: 140 }}
                            />
                            <Badge
                              size="xs"
                              variant="light"
                              color={p.action === 'append-versions' ? 'blue' : 'gray'}
                            >
                              {p.action === 'append-versions' ? 'Add versions' : 'New asset'}
                            </Badge>
                          </Group>

                          <Group gap="xs" wrap="wrap">
                            <Text size="xs" c="dimmed">
                              {p.folder || '(root)'}
                            </Text>
                            <Text size="xs" c="dimmed">
                              · {p.allFileIds.length} file{p.allFileIds.length === 1 ? '' : 's'}
                            </Text>
                            <Text size="xs" c="dimmed">
                              · {p.reasons.join(', ')}
                            </Text>
                          </Group>

                          <Stack gap={2}>
                            <Text size="xs">
                              Versions: {p.versions.map((v) => v.label).join(' → ')}
                            </Text>
                            {pbrFiles.length > 0 ? (
                              <Text size="xs" c="dimmed">
                                PBR maps: {pbrFiles.map((f) => f.channel ?? f.name).join(', ')}
                              </Text>
                            ) : null}
                            {p.sourceLinks.length > 0 ? (
                              <Text size="xs" c="dimmed">
                                Source links:{' '}
                                {p.sourceLinks
                                  .slice(0, 3)
                                  .map((l) => `${l.sourceName} → ${l.exportName}`)
                                  .join(', ')}
                                {p.sourceLinks.length > 3 ? ` (+${p.sourceLinks.length - 3} more)` : ''}
                              </Text>
                            ) : null}
                          </Stack>
                        </Stack>
                      )
                    })}
                  </Stack>
                </ScrollArea.Autosize>
              )}

              <Divider />
              <Group justify="flex-end" gap="sm">
                <Button size="compact-sm" variant="default" onClick={() => setOpened(false)} disabled={applying}>
                  Cancel
                </Button>
                <Button
                  size="compact-sm"
                  data-testid="auto-group-apply"
                  loading={applying}
                  disabled={loading || selectedCount === 0}
                  onClick={() => void applySelected()}
                >
                  Apply {selectedCount} group{selectedCount === 1 ? '' : 's'}
                </Button>
              </Group>
            </>
          )}
        </Stack>
      </Modal>
    </>
  )
}
