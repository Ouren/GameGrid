'use client'

import { Alert, Button, Group, NativeSelect, SegmentedControl, Slider, Stack, Switch, Text, Textarea, Title } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useEffect, useReducer, useState, useSyncExternalStore } from 'react'

import { AppVersion } from './AppVersion'
import { BudgetSettings } from './BudgetSettings'
import { DiagnosticsSettings } from './DiagnosticsSettings'
import { FieldDefinitionsSettings } from './FieldDefinitionsSettings'
import { GithubConnect } from './GithubConnect'
import { HighlightsSettings } from './HighlightsSettings'
import { LocalProfiles } from './LocalProfiles'
import { LocalProjects } from './LocalProjects'
import { announceProjectsChange } from './projectView'
import { ServiceTitle, TrackerMark } from './TrackerMark'
import { NamingSettings } from './NamingSettings'
import { QuakePaletteSettings } from './QuakePaletteSettings'
import { TaskSettings } from './TaskSettings'
import { TaskGithubSettings } from '../tasks/github/TaskGithubSettings'
import { ThirdPartyNotices } from './ThirdPartyNotices'
import { Tip } from './Tip'
import { getSkipPicker, setSkipPicker } from './ProfileGate'
import { readSettingsImport } from '@/prefs/importSettings'
import { usePrefs } from '@/prefs/PrefsProvider'
import { LENGTH_UNITS } from '@/prefs/schema'
import type { PrefsSection } from '@/prefs/schema'
import { LIGHTING_PRESETS, PRESET_LABELS, SHADOW_MODES, TONE_MAPPINGS, VIEW_MODES } from '@/preview/viewport'

function Section({ id, title, onReset, children }: { id: PrefsSection; title: string; onReset: () => void; children: React.ReactNode }) {
  return (
    <section aria-labelledby={`h-${id}`} data-testid={`settings-${id}`}>
      <Group justify="space-between" mb="xs">
        <Title order={2} size="h3" id={`h-${id}`}>
          {title}
        </Title>
        <Tip label="Put only this section back to its defaults">
          <Button size="compact-sm" variant="default" onClick={onReset} aria-label={`Reset ${title} to defaults`}>
            Reset
          </Button>
        </Tip>
      </Group>
      <Stack gap="sm" maw={560}>
        {children}
      </Stack>
    </section>
  )
}

/**
 * The settings, grouped by what they are for. Each item is [the id of the section's heading, its name]: the
 * left menu lists them, and the page keeps them in the same order, one card per section.
 */
const GROUPS = [
  {
    id: 'g-you',
    title: 'You',
    hint: 'How GameGrid looks and behaves for you. Saved for the profile you are using.',
    items: [
      ['h-prof', 'Local Profiles'],
      ['h-appearance', 'Appearance'],
      ['h-density', 'Density'],
      ['h-motion', 'Motion'],
      ['h-units', 'Units'],
    ],
  },
  {
    id: 'g-viewing',
    title: 'Files and 3D view',
    hint: 'How files are listed and how models are shown.',
    items: [
      ['h-fileBrowser', 'File browser'],
      ['h-viewport', '3D viewport'],
    ],
  },
  {
    id: 'g-project',
    title: 'This project',
    hint: 'Rules, fields and palettes that belong to the current project.',
    items: [
      ['h-projects', 'Local projects'],
      ['h-tasks', 'Tasks'],
      ['h-naming', 'Naming'],
      ['h-budgets', 'Game budgets'],
      ['h-quake-palette', 'Quake palette'],
      ['h-cf', 'Custom fields'],
      ['h-hl', 'Highlights'],
    ],
  },
  {
    id: 'g-connect',
    title: 'Connections',
    hint: 'Other services GameGrid can talk to.',
    items: [['h-gh', 'GitHub']],
  },
  {
    id: 'g-app',
    title: 'About and data',
    hint: 'Logs, your settings as a file, and credits.',
    items: [
      ['h-diag', 'Diagnostics'],
      ['h-io', 'Export and import'],
      ['h-setup', 'Setup wizard'],
      ['h-credits', 'Credits'],
    ],
  },
] as const

function SettingsGroup({ id, title, hint, children }: { id: string; title: string; hint: string; children: React.ReactNode }) {
  return (
    <section className="gg-set-group" id={id} aria-labelledby={`${id}-h`}>
      <header className="gg-set-grouphead">
        <h2 id={`${id}-h`}>{title}</h2>
        <p>{hint}</p>
      </header>
      <div className="gg-set-cards">{children}</div>
    </section>
  )
}

const seg = (values: readonly string[], labels?: Record<string, string>) =>
  values.map((v) => ({ value: v, label: labels?.[v] ?? v.charAt(0).toUpperCase() + v.slice(1) }))

export function SettingsForm({ debugForced = false, project }: { debugForced?: boolean; project?: { id: number; name: string; hasFolders?: boolean } }) {
  const router = useRouter()
  const { prefs, set, reset, replaceAll, saveError, ready } = usePrefs()
  const [importText, setImportText] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const [confirmingReset, setConfirmingReset] = useState(false)
  const v = prefs.viewport
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const skipPicker = useSyncExternalStore(() => () => undefined, getSkipPicker, () => false)
  // The menu marks the group that is in view.
  const [active, setActive] = useState<string>(GROUPS[0].id)
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return
    const seen = new Map<string, number>()
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id, e.isIntersecting ? e.intersectionRatio : 0)
        let best = ''
        let top = 0
        for (const [id, r] of seen) {
          if (r > top) {
            top = r
            best = id
          }
        }
        if (best) setActive(best)
      },
      { threshold: [0, 0.1, 0.25, 0.5, 0.75, 1] },
    )
    document.querySelectorAll('.gg-set-group').forEach((el) => io.observe(el))
    return () => io.disconnect()
  }, [])

  const setVp = (patch: Record<string, unknown>) => set('viewport', patch as never)
  const setLight = (patch: Record<string, unknown>) => set('viewport', { lighting: { ...v.lighting, ...patch } } as never)
  const syncAfterReplaceAll = async () => {
    const flush = (window as Window & { ggFlushPrefs?: () => Promise<void> }).ggFlushPrefs
    if (flush) await flush()
    announceProjectsChange()
    router.refresh()
  }

  return (
    <div className="gg-settings">
      <nav aria-label="Settings sections" data-testid="settings-jump" className="gg-settings-nav">
        {GROUPS.map((g) => (
          <div key={g.id} className="gg-settings-navgroup">
            <a className={`gg-settings-navhead${active === g.id ? ' gg-settings-navhead-on' : ''}`} href={`#${g.id}`} aria-current={active === g.id ? 'true' : undefined}>
              {g.title}
            </a>
            <ul>
              {g.items.map(([id, label]) => (
                <li key={id}>
                  <a className="gg-settings-navlink" href={`#${id}`}>
                    {id === 'h-gh' ? (
                      <>
                        <TrackerMark size={14} />{' '}
                      </>
                    ) : null}
                    {label}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
    <Stack gap="xl" className="gg-settings-body">
      <Text size="sm" c="dimmed">
        Changes apply immediately.
      </Text>
      {!ready ? <Text role="status">Loading your settings&hellip;</Text> : null}
      {saveError ? (
        <Alert color="orange" role="alert" title="Could not save">
          Your change is kept for this session. It will be retried on the next change.
        </Alert>
      ) : null}

      <SettingsGroup id="g-you" title="You" hint="How GameGrid looks and behaves for you. Saved for the profile you are using.">
      <section aria-labelledby="h-prof" data-testid="settings-profiles">
        <Title order={2} size="h3" id="h-prof" mb="xs">
          Local Profiles
        </Title>
        <LocalProfiles />
        <Switch
          mt="md"
          label="Ask who is using GameGrid at launch"
          description="Only asks when there are two or more profiles."
          checked={!skipPicker}
          data-testid="pref-ask-profile"
          onChange={(e) => {
            setSkipPicker(!e.currentTarget.checked)
            rerender()
          }}
        />
      </section>

      <Section id="appearance" title="Appearance" onReset={() => reset('appearance')}>
        <div>
          <Text id="lbl-theme" size="sm" fw={500} mb={4}>
            Theme
          </Text>
          <SegmentedControl
            aria-labelledby="lbl-theme"
            data-testid="pref-theme"
            value={prefs.appearance.theme}
            onChange={(x) => set('appearance', { theme: x as 'light' | 'dark' | 'system' })}
            data={seg(['system', 'light', 'dark'])}
          />
        </div>
        <div>
          <Text size="sm" fw={500} mb={4}>
            Panel layout
          </Text>
          <Text size="xs" c="dimmed" mb={4}>
            Panels can be dragged to resize, collapsed to a thin rail, and open as drawers in a narrow window. Press [ for the sidebar and ] for the side panel.
          </Text>
          <Button
            variant="default"
            data-testid="layout-reset"
            onClick={() => {
              reset('layout')
              setNote('Panel layout reset to the defaults.')
            }}
          >
            Reset layout
          </Button>
        </div>
      </Section>

      <Section id="density" title="Density" onReset={() => reset('density')}>
        <SegmentedControl
          aria-label="Density"
          data-testid="pref-density"
          value={prefs.density}
          onChange={(x) => set('density', x as typeof prefs.density)}
          data={seg(['compact', 'comfortable', 'spacious'])}
        />
        <Text size="xs" c="dimmed">
          Sets how tall and closely spaced the rows are in the Files list.
        </Text>
      </Section>

      <Section id="motion" title="Motion" onReset={() => reset('motion')}>
        <SegmentedControl
          aria-label="Motion"
          data-testid="pref-motion"
          value={prefs.motion}
          onChange={(x) => set('motion', x as typeof prefs.motion)}
          data={seg(['system', 'reduce', 'allow'], { system: 'Follow system', reduce: 'Reduce', allow: 'Allow' })}
        />
        <Text size="xs" c="dimmed">
          Reduce stops sprite hover-play and animated loading effects. Play buttons always work.
        </Text>
      </Section>

      <Section id="units" title="Units" onReset={() => reset('units')}>
        <NativeSelect label="Model length" data={[...LENGTH_UNITS]} value={prefs.units.length} onChange={(e) => set('units', { length: e.currentTarget.value as (typeof LENGTH_UNITS)[number] })} />
        <NativeSelect
          label="File sizes"
          data={[
            { value: 'iec', label: 'KiB / MiB (1024)' },
            { value: 'si', label: 'kB / MB (1000)' },
          ]}
          value={prefs.units.fileSize}
          onChange={(e) => set('units', { fileSize: e.currentTarget.value as 'iec' | 'si' })}
        />
      </Section>
      </SettingsGroup>

      <SettingsGroup id="g-viewing" title="Files and 3D view" hint="How files are listed and how models are shown.">
      <Section id="fileBrowser" title="File browser" onReset={() => reset('fileBrowser')}>
        <SegmentedControl aria-label="Default layout" value={prefs.fileBrowser.layout} onChange={(x) => set('fileBrowser', { layout: x as 'grid' | 'list' })} data={seg(['list', 'grid'])} />
        <div>
          <Text id="lbl-thumb" size="sm" fw={500}>
            Thumbnail size: {prefs.fileBrowser.thumbSize}px
          </Text>
          <Slider aria-labelledby="lbl-thumb" min={96} max={320} step={16} value={prefs.fileBrowser.thumbSize} onChange={(n) => set('fileBrowser', { thumbSize: n })} />
        </div>
        <Switch label="Show the folder tree" checked={prefs.fileBrowser.showTree} onChange={(e) => set('fileBrowser', { showTree: e.currentTarget.checked })} />
        <Switch
          label="Show engine files"
          description="Files an engine writes by itself (Godot .import, .uid, .gdignore and dotfiles, Unity .meta and its Library folder) are left out of Files, counts, Overview, Recent changes and audits. They stay indexed."
          checked={prefs.fileBrowser.showEngineFiles}
          onChange={(e) => set('fileBrowser', { showEngineFiles: e.currentTarget.checked })}
        />
      </Section>

      <Section id="viewport" title="3D viewport" onReset={() => reset('viewport')}>
        {(['orbitSpeed', 'panSpeed', 'zoomSpeed'] as const).map((k) => (
          <div key={k}>
            <Text id={`lbl-${k}`} size="sm" fw={500}>
              {k === 'orbitSpeed' ? 'Orbit speed' : k === 'panSpeed' ? 'Pan speed' : 'Zoom speed'}: {v[k].toFixed(1)}
            </Text>
            <Slider aria-labelledby={`lbl-${k}`} min={0.1} max={5} step={0.1} value={v[k]} onChange={(n) => setVp({ [k]: n })} />
          </div>
        ))}
        <Group>
          <Switch label="Invert orbit" checked={v.invertOrbit} onChange={(e) => setVp({ invertOrbit: e.currentTarget.checked })} />
          <Switch label="Invert pan" checked={v.invertPan} onChange={(e) => setVp({ invertPan: e.currentTarget.checked })} />
          <Switch label="Invert zoom" checked={v.invertZoom} onChange={(e) => setVp({ invertZoom: e.currentTarget.checked })} />
        </Group>
        <Group>
          <Switch label="Grid" checked={v.grid} onChange={(e) => setVp({ grid: e.currentTarget.checked })} />
          <Switch label="Axes" checked={v.axes} onChange={(e) => setVp({ axes: e.currentTarget.checked })} />
        </Group>
        <NativeSelect label="View mode" data={[...VIEW_MODES]} value={v.viewMode} onChange={(e) => setVp({ viewMode: e.currentTarget.value })} />
        <div>
          <Text id="lbl-fov" size="sm" fw={500}>
            Field of view: {v.fov}&deg;
          </Text>
          <Slider aria-labelledby="lbl-fov" min={15} max={100} step={1} value={v.fov} onChange={(n) => setVp({ fov: n })} />
        </div>
        <div>
          <Text id="lbl-exp" size="sm" fw={500}>
            Exposure: {v.exposure.toFixed(1)}
          </Text>
          <Slider aria-labelledby="lbl-exp" min={0.1} max={4} step={0.1} value={v.exposure} onChange={(n) => setVp({ exposure: n })} />
        </div>
        <NativeSelect label="Tone mapping" description="How bright colours are fitted to what the screen can show." data={[...TONE_MAPPINGS]} value={v.toneMapping} onChange={(e) => setVp({ toneMapping: e.currentTarget.value })} />
        <NativeSelect
          label="Lighting preset"
          data={LIGHTING_PRESETS.map((p) => ({ value: p, label: PRESET_LABELS[p] }))}
          value={v.lighting.preset}
          onChange={(e) => setLight({ preset: e.currentTarget.value })}
        />
        <NativeSelect label="Shadows" data={[...SHADOW_MODES]} value={v.lighting.shadows} onChange={(e) => setLight({ shadows: e.currentTarget.value })} />
        <Switch label="Ground plane" checked={v.lighting.ground} onChange={(e) => setLight({ ground: e.currentTarget.checked })} />
      </Section>
      </SettingsGroup>

      <SettingsGroup id="g-project" title="This project" hint="Rules, fields and palettes that belong to the current project.">
      <section aria-labelledby="h-projects" data-testid="settings-projects">
        <Title order={2} size="h3" id="h-projects" mb="xs">
          Local projects
        </Title>
        <LocalProjects />
      </section>

      {project ? <TaskSettings key={`tasks-${project.id}`} projectId={project.id} projectName={project.name} /> : null}

      {project ? <NamingSettings key={project.id} projectId={project.id} projectName={project.name} hasFolders={project.hasFolders} /> : null}

      {project ? <BudgetSettings key={`budgets-${project.id}`} projectId={project.id} projectName={project.name} /> : null}

      {project ? <QuakePaletteSettings project={project} /> : null}

      <FieldDefinitionsSettings />

      <HighlightsSettings />
      </SettingsGroup>

      <SettingsGroup id="g-connect" title="Connections" hint="Other services GameGrid can talk to.">
      <section aria-labelledby="h-gh" data-testid="settings-github">
        <Title order={2} size="h3" id="h-gh" mb="xs">
          <ServiceTitle>GitHub</ServiceTitle>
        </Title>
        <Text size="sm" c="dimmed" mb="xs" maw={560}>
          Lets GameGrid check linked repositories on GitHub for new commits. You link a folder to a repository on the{' '}
          <a className="gg-link" href="/sources">
            Sources page
          </a>
          .
        </Text>
        <GithubConnect />
        <div className="gg-set-sub">
          {project ? (
            <TaskGithubSettings key={`gh-${project.id}`} projectId={project.id} projectName={project.name} />
          ) : (
            <Text size="sm" c="dimmed" maw={560} data-testid="tgh-no-project">
              Open a project to connect it to GitHub issues.
            </Text>
          )}
          <Text size="sm" c="dimmed" mt="sm" maw={560} data-testid="tgh-labels-link">
            Labels are added on a task’s page, in its Labels box: open a task from the{' '}
            <Link className="gg-link" href="/tasks">
              Tasks page
            </Link>
            . A label the repository doesn’t have yet is created on GitHub when you press Send.
          </Text>
        </div>
      </section>
      </SettingsGroup>

      <SettingsGroup id="g-app" title="About and data" hint="Logs, your settings as a file, and credits.">
      <DiagnosticsSettings debugForced={debugForced} />

      <section aria-labelledby="h-io">
        <Title order={2} size="h3" id="h-io" mb="xs">
          Export and import
        </Title>
        <Stack gap="sm" maw={560}>
          <Textarea label="Settings as JSON" description="Your current preferences. Copy this text to keep it or move it to another profile." readOnly autosize minRows={3} maxRows={8} value={JSON.stringify(prefs, null, 2)} />
          <Textarea label="Paste settings to import" description="Importing replaces your current preferences." autosize minRows={3} maxRows={8} value={importText} onChange={(e) => {
            setImportText(e.currentTarget.value)
            setRefused(null)
          }} />
          {refused ? (
            <Alert color="red" role="alert" title="Not imported" data-testid="import-refused">
              {refused} Nothing was changed.
            </Alert>
          ) : null}
          <Group>
            <Button
              disabled={!importText.trim()}
              onClick={async () => {
                const read = readSettingsImport(importText)
                setNote(null)
                if (!read.ok) {
                  setRefused(read.reason)
                  return
                }
                replaceAll(read.prefs)
                setImportText('')
                setNote('Imported. Anything invalid was replaced by its default.')
                await syncAfterReplaceAll()
              }}
            >
              Import
            </Button>
            <Tip label="Puts all your preferences back to their defaults, after asking you to confirm">
              <Button
                variant="default"
                color="red"
                onClick={() => {
                  setNote(null)
                  setConfirmingReset(true)
                }}
              >
                Reset everything
              </Button>
            </Tip>
          </Group>
          {confirmingReset ? (
            <Alert color="red" role="alertdialog" aria-label="Confirm reset of all settings" title="Reset all your settings?" data-testid="reset-confirm">
              <Text size="sm" mb="xs">
                All preferences of this profile go back to their defaults, including saved views, naming presets and highlights. This cannot be undone. To keep a copy, first copy the text in &ldquo;Settings as JSON&rdquo;.
              </Text>
              <Group>
                <Button
                  size="compact-sm"
                  color="red"
                  onClick={async () => {
                    replaceAll({})
                    setConfirmingReset(false)
                    setNote('All settings reset to defaults.')
                    await syncAfterReplaceAll()
                  }}
                >
                  Yes, reset everything
                </Button>
                <Button size="compact-sm" variant="default" onClick={() => setConfirmingReset(false)}>
                  Cancel
                </Button>
              </Group>
            </Alert>
          ) : null}
          {note ? (
            <Text size="sm" role="status">
              {note}
            </Text>
          ) : null}
        </Stack>
      </section>

      <section aria-labelledby="h-setup">
        <Title order={2} size="h3" id="h-setup" mb="xs">
          Setup wizard
        </Title>
        <Text size="sm" c="dimmed" mb="xs" maw={560}>
          Run the guided Setup Wizard again to update your profile, create or configure a project, attach local folders, or connect GitHub.
        </Text>
        <Button component={Link} href="/setup?rerun=1" variant="default" data-testid="settings-rerun-setup">
          Run Setup Wizard…
        </Button>
      </section>

      <section aria-labelledby="h-credits" data-testid="settings-credits">
        <Title order={2} size="h3" id="h-credits" mb="xs">
          Credits
        </Title>
        <AppVersion />
        <Text size="sm" maw={560} mb="xs">
          GameGrid logo © the owner, all rights reserved
        </Text>
        <Text size="sm" maw={560}>
          Icons made by Delapouite, Lorc, Sbed and Guard13007, from{' '}
          <a className="gg-link" href="https://game-icons.net" target="_blank" rel="noopener noreferrer">
            game-icons.net
          </a>
          , used under{' '}
          <a className="gg-link" href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noopener noreferrer">
            Creative Commons Attribution 3.0
          </a>
          .
        </Text>
        <Text size="sm" maw={560} mt="xs" data-testid="credits-github-mark">
          The GitHub mark is from GitHub’s Octicons, used under the MIT license, © GitHub Inc. The GitHub name and mark are GitHub’s trademarks; GameGrid is not affiliated with, endorsed by or sponsored by GitHub.
        </Text>
        <ThirdPartyNotices />
      </section>
      </SettingsGroup>
    </Stack>
    </div>
  )
}
