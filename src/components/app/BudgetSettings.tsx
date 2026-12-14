'use client'

import { Alert, Badge, Button, Group, NumberInput, Stack, Switch, Text, Title } from '@mantine/core'
import React, { useEffect, useState, useTransition } from 'react'

import type { ActiveBudgets } from '@/model/budgetsActive'
import { DEFAULT_BUDGETS, type BudgetsConfig, type PartialBudgets } from '@/model/budgets'

import { loadProjectBudgets, saveProjectBudgets } from './budgetActions'
import { Hint } from './PageHeader'

const SOURCE_LABEL: Record<ActiveBudgets['source'], string> = {
  default: 'Built-in defaults',
  repo: 'Repo baseline (.gamegrid/budgets.json)',
  local: 'Local overrides',
  merged: 'Repo baseline + local overrides',
}

function posOrUndef(v: string | number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return undefined
  return Math.round(v)
}

export function BudgetSettings({ projectId, projectName }: { projectId: number; projectName: string }) {
  const [state, setState] = useState<ActiveBudgets | null>(null)
  const [draft, setDraft] = useState<BudgetsConfig>(DEFAULT_BUDGETS)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [pending, start] = useTransition()

  useEffect(() => {
    let stop = false
    void loadProjectBudgets(projectId).then((res) => {
      if (stop) return
      setState(res)
      setDraft(res.active)
    })
    return () => {
      stop = true
    }
  }, [projectId])

  const save = () =>
    start(async () => {
      setMsg(null)
      const localByAssetType = state?.localOverrides?.byAssetType
      const override: PartialBudgets = {
        schema: 1,
        mesh: {
          maxTriangles: draft.mesh.maxTriangles,
          maxMaterials: draft.mesh.maxMaterials,
          maxBones: draft.mesh.maxBones,
          requireLodsAboveTriangles: draft.mesh.requireLodsAboveTriangles,
          exemptNanite: draft.mesh.exemptNanite,
        },
        texture: {
          maxWidth: draft.texture.maxWidth,
          maxHeight: draft.texture.maxHeight,
          maxVramBytes: draft.texture.maxVramBytes,
          requirePowerOfTwo: draft.texture.requirePowerOfTwo,
          gmTexturePageSize: draft.texture.gmTexturePageSize,
        },
        audio: {
          maxDurationS: draft.audio.maxDurationS,
          maxFileBytes: draft.audio.maxFileBytes,
        },
        video: {
          maxFileBytes: draft.video.maxFileBytes,
        },
        // The form has no per-asset-type controls: keep the ones already saved locally.
        ...(localByAssetType && Object.keys(localByAssetType).length ? { byAssetType: localByAssetType } : {}),
      }
      const r = await saveProjectBudgets(projectId, override)
      if (!r.ok) return setMsg({ text: r.error, bad: true })
      setState(r.state)
      setDraft(r.state.active)
      setMsg({ text: 'Game budget overrides saved.', bad: false })
    })

  const clearLocal = () =>
    start(async () => {
      setMsg(null)
      const r = await saveProjectBudgets(projectId, null)
      if (!r.ok) return setMsg({ text: r.error, bad: true })
      setState(r.state)
      setDraft(r.state.active)
      setMsg({ text: 'Local budget overrides cleared.', bad: false })
    })

  const vramMb = Math.max(1, Math.round(draft.texture.maxVramBytes / (1024 * 1024)))
  const audioMb = Math.max(1, Math.round(draft.audio.maxFileBytes / (1024 * 1024)))

  return (
    <section aria-labelledby="h-budgets" data-testid="settings-budgets">
      <Group justify="space-between" mb="xs" wrap="wrap">
        <Title order={2} size="h3" id="h-budgets">
          Game budgets
        </Title>
        {state ? (
          <Badge variant="light" color="gray" size="sm" data-testid="budgets-source">
            {SOURCE_LABEL[state.source]}
          </Badge>
        ) : null}
      </Group>
      <Hint>
        Soft limits for {projectName}: exceeding a budget warns in Review, Publish, File specs, and the waiveable Game budgets audit without blocking approval or publishing. Commit{' '}
        <code>.gamegrid/budgets.json</code> in a project folder as your team baseline.
      </Hint>
      {state?.repoError ? (
        <Alert color="orange" mb="xs" title="Repo budget config warning">
          {state.repoError}
        </Alert>
      ) : null}

      <Stack gap="sm" maw={560} mt="xs">
        <Group grow>
          <NumberInput
            label="Max triangles"
            min={1}
            value={draft.mesh.maxTriangles}
            onChange={(n) => {
              const v = posOrUndef(n)
              if (v) setDraft((d) => ({ ...d, mesh: { ...d.mesh, maxTriangles: v } }))
            }}
          />
          <NumberInput
            label="Require LODs above tris"
            min={1}
            value={draft.mesh.requireLodsAboveTriangles}
            onChange={(n) => {
              const v = posOrUndef(n)
              if (v) setDraft((d) => ({ ...d, mesh: { ...d.mesh, requireLodsAboveTriangles: v } }))
            }}
          />
        </Group>
        <Group grow>
          <NumberInput
            label="Max material slots"
            min={1}
            value={draft.mesh.maxMaterials}
            onChange={(n) => {
              const v = posOrUndef(n)
              if (v) setDraft((d) => ({ ...d, mesh: { ...d.mesh, maxMaterials: v } }))
            }}
          />
          <NumberInput
            label="Max bones"
            min={1}
            value={draft.mesh.maxBones}
            onChange={(n) => {
              const v = posOrUndef(n)
              if (v) setDraft((d) => ({ ...d, mesh: { ...d.mesh, maxBones: v } }))
            }}
          />
        </Group>
        <Switch
          label="Exempt Unreal Nanite meshes from triangle & LOD limits"
          checked={draft.mesh.exemptNanite}
          onChange={(e) => setDraft((d) => ({ ...d, mesh: { ...d.mesh, exemptNanite: e.currentTarget.checked } }))}
        />

        <Group grow>
          <NumberInput
            label="Max texture width (px)"
            min={1}
            value={draft.texture.maxWidth}
            onChange={(n) => {
              const v = posOrUndef(n)
              if (v) setDraft((d) => ({ ...d, texture: { ...d.texture, maxWidth: v } }))
            }}
          />
          <NumberInput
            label="Max texture height (px)"
            min={1}
            value={draft.texture.maxHeight}
            onChange={(n) => {
              const v = posOrUndef(n)
              if (v) setDraft((d) => ({ ...d, texture: { ...d.texture, maxHeight: v } }))
            }}
          />
        </Group>
        <Group grow>
          <NumberInput
            label="Max est. VRAM (MB)"
            min={1}
            value={vramMb}
            onChange={(n) => {
              const v = posOrUndef(n)
              if (v) setDraft((d) => ({ ...d, texture: { ...d.texture, maxVramBytes: v * 1024 * 1024 } }))
            }}
          />
          <NumberInput
            label="GM texture page size (px)"
            min={64}
            value={draft.texture.gmTexturePageSize}
            onChange={(n) => {
              const v = posOrUndef(n)
              if (v) setDraft((d) => ({ ...d, texture: { ...d.texture, gmTexturePageSize: v } }))
            }}
          />
        </Group>
        <Switch
          label="Require power-of-two texture dimensions"
          checked={draft.texture.requirePowerOfTwo}
          onChange={(e) => setDraft((d) => ({ ...d, texture: { ...d.texture, requirePowerOfTwo: e.currentTarget.checked } }))}
        />

        <Group grow>
          <NumberInput
            label="Max audio duration (s)"
            min={1}
            value={draft.audio.maxDurationS}
            onChange={(n) => {
              const v = posOrUndef(n)
              if (v) setDraft((d) => ({ ...d, audio: { ...d.audio, maxDurationS: v } }))
            }}
          />
          <NumberInput
            label="Max audio file size (MB)"
            min={1}
            value={audioMb}
            onChange={(n) => {
              const v = posOrUndef(n)
              if (v) setDraft((d) => ({ ...d, audio: { ...d.audio, maxFileBytes: v * 1024 * 1024 } }))
            }}
          />
        </Group>

        <Group gap="xs">
          <Button type="button" size="sm" loading={pending} data-testid="budgets-save" onClick={save}>
            Save budget overrides
          </Button>
          {state?.localOverrides ? (
            <Button type="button" size="sm" variant="default" disabled={pending} data-testid="budgets-clear" onClick={clearLocal}>
              Reset to {state.repoBaseline ? 'repo baseline' : 'defaults'}
            </Button>
          ) : null}
        </Group>
        {msg ? (
          <Text size="sm" c={msg.bad ? 'red' : 'green'} role={msg.bad ? 'alert' : 'status'} data-testid="budgets-message">
            {msg.text}
          </Text>
        ) : null}
      </Stack>
    </section>
  )
}
