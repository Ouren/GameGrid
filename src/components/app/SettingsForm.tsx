'use client'

import { Alert, Button, Group, NativeSelect, SegmentedControl, Slider, Stack, Switch, Text, TextInput, Textarea, Title } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react'

import { AgentAccessSettings } from './AgentAccessSettings'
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
import { PublishVaultSettings } from './PublishVaultSettings'
import { QuakePaletteSettings } from './QuakePaletteSettings'
import { TaskSettings } from './TaskSettings'
import { TaskGithubSettings } from '../tasks/github/TaskGithubSettings'
import { TeamLedgerPanel } from './TeamLedgerPanel'
import { ThirdPartyNotices } from './ThirdPartyNotices'
import { ToolsSettings } from './ToolsSettings'
import { Tip } from './Tip'
import { getSkipPicker, setSkipPicker } from './ProfileGate'
import { readSettingsImport } from '@/prefs/importSettings'
import { usePrefs } from '@/prefs/PrefsProvider'
import {
  DEFAULT_TEXT_PREVIEW,
  LENGTH_UNITS,
  SYNTAX_THEMES,
  SYNTAX_THEME_LABELS,
  TEXT_FONT_SIZE_MAX,
  TEXT_FONT_SIZE_MIN,
  type PrefsSection,
  type SyntaxTheme,
  type TextTabSize,
} from '@/prefs/constants'
import { SyntaxCodeBlock } from '@/components/preview/TextDocumentViewer'
import type { TextLanguage } from '@/preview/textDocument'
import { LIGHTING_PRESETS, PRESET_LABELS, SHADOW_MODES, TONE_MAPPINGS, VIEW_MODE_LABELS, VIEW_MODES } from '@/preview/viewport'

function Section({ id, title, onReset, children }: { id: PrefsSection; title: string; onReset: () => void; children: React.ReactNode }) {
  return (
    <section aria-labelledby={`h-${id}`} data-testid={`settings-${id}`}>
      <Group justify="space-between" mb="xs">
        <Title order={3} size="h4" id={`h-${id}`}>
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
      ['h-tools', 'My tools'],
    ],
  },
  {
    id: 'g-viewing',
    title: 'Files and 3D view',
    hint: 'How files are listed, and how text and 3D previews are shown.',
    items: [
      ['h-fileBrowser', 'File browser'],
      ['h-textPreview', 'Text and syntax highlighting'],
      ['h-viewport', '3D viewport'],
    ],
  },
  {
    id: 'g-project',
    title: 'This project',
    hint: 'Rules, tasks and palettes for the current project, plus your project list, shared custom fields and profile highlights.',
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
    hint: 'Other services and team repositories GameGrid can sync with.',
    items: [
      ['h-gh', 'GitHub'],
      ['h-ledger', 'Team ledger'],
      ['h-agents', 'Local agents (MCP)'],
    ],
  },
  {
    id: 'g-app',
    title: 'About and data',
    hint: 'Logs, your settings as a file, and credits.',
    items: [
      ['h-diag', 'Diagnostics'],
      ['h-vault', 'Publish Vault'],
      ['h-io', 'Export and import'],
      ['h-setup', 'Setup wizard'],
      ['h-credits', 'Credits'],
    ],
  },
] as const

type GroupId = (typeof GROUPS)[number]['id']
type CategoryFilter = 'all' | GroupId
type SectionId = (typeof GROUPS)[number]['items'][number][0]

const CATEGORIES: readonly { id: CategoryFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  ...GROUPS.map((g) => ({ id: g.id, label: g.title })),
]

/** Searchable descriptions and keywords for each of the 19 settings sections. */
const SECTION_KEYWORDS: Record<SectionId, string> = {
  'h-prof': 'profiles people users switch launch picker who is using',
  'h-appearance': 'theme light dark system classic tournament unreal ut99 gold olive ice blue modern style panel layout sidebar reset',
  'h-density': 'compact comfortable spacious row height spacing files list',
  'h-motion': 'reduce animation sprite hover play loading',
  'h-units': 'model length meters centimeters millimeters inches feet file size kib mib kb mb iec si',
  'h-tools': 'tools launcher blender godot aseprite krita gimp audacity photoshop marmoset substance open with external app dcc',
  'h-fileBrowser': 'list grid thumbnail size folder tree engine files godot unity import meta dotfiles',
  'h-textPreview': 'syntax highlighting json xml yaml yml toml ini cfg csv markdown text document preview color theme font size line numbers word wrap tab size',
  'h-viewport': '3d orbit pan zoom speed invert grid axes view mode wireframe fov field of view exposure tone mapping lighting preset hdri sky blur brightness shadows ground plane',
  'h-projects': 'create rename delete switch projects machine workspace across all projects',
  'h-tasks': 'review labels milestones default',
  'h-naming': 'rules conventions schema presets audit regex pattern',
  'h-budgets': 'triangles mesh materials bones lods nanite texture width height vram power of two audio duration video size limits',
  'h-quake-palette': 'palette.lmp map wad colors colours automatic id1',
  'h-cf': 'field definitions metadata assets versions tasks shared across projects',
  'h-hl': 'rules badge icon color colour filter files list profile',
  'h-gh': 'sign in account client id repositories commits issues sync labels polling',
  'h-ledger': 'git team ledger gamegrid-state branch sync export import json conflicts waivers reviews',
  'h-agents': 'mcp ai agent local read-only cli token endpoint model context protocol claude cursor',
  'h-diag': 'logs debug logging folder copy server',
  'h-vault': 'publish vault archive snapshot backup restore disk cap deduplicate',
  'h-io': 'json backup restore reset everything preferences',
  'h-setup': 'rerun onboarding guided wizard folders',
  'h-credits': 'version license notices third party icons trademark brand copyright',
}

const SECTION_TO_GROUP: Record<string, GroupId> = {}
const SECTION_HAYSTACK: Record<SectionId, string> = {} as Record<SectionId, string>
let TOTAL_SECTIONS = 0
for (const g of GROUPS) {
  SECTION_TO_GROUP[g.id] = g.id
  for (const [id, title] of g.items) {
    SECTION_TO_GROUP[id] = g.id
    SECTION_HAYSTACK[id] = `${g.title} ${g.hint} ${title} ${SECTION_KEYWORDS[id]}`.toLowerCase()
    TOTAL_SECTIONS++
  }
}

function resolveLocationTarget(hash: string, search: string): { elementId: string; groupId: GroupId } | null {
  const rawHash = hash.replace(/^#/, '')
  if (rawHash) {
    let decoded = rawHash
    try {
      decoded = decodeURIComponent(rawHash)
    } catch {
      // keep raw hash if malformed
    }
    const groupId = SECTION_TO_GROUP[decoded]
    if (groupId) return { elementId: decoded, groupId }
  }
  if (search && new URLSearchParams(search).has('palette')) {
    return { elementId: 'h-quake-palette', groupId: 'g-project' }
  }
  return null
}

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

const SYNTAX_PREVIEW_SAMPLES: Record<'json' | 'xml' | 'yaml', string> = {
  json: '{\n  // Game manifest settings\n  "name": "DungeonForge",\n  "version": 1.42,\n  "hdr": true,\n  "tags": ["rpg", null]\n}',
  xml: '<!-- Level config -->\n<scene id="arena_01" enabled="true">\n  <lighting exposure="1.25" />\n  <spawn x="0" y="64" />\n</scene>',
  yaml: '# Pipeline preset\nscene: arena_01\nstreaming: true\nlods:\n  - distance: 25\n    budget: "medium"',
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
  const [sampleLang, setSampleLang] = useState<'json' | 'xml' | 'yaml'>('json')
  const v = prefs.viewport
  const tp = prefs.textPreview ?? DEFAULT_TEXT_PREVIEW
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const skipPicker = useSyncExternalStore(() => () => undefined, getSkipPicker, () => false)
  const [category, setCategory] = useState<CategoryFilter>('all')
  const [query, setQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)
  const pendingScrollId = useRef<string | null>(null)
  const filterRef = useRef<{ category: CategoryFilter; query: string }>({ category: 'all', query: '' })
  useEffect(() => {
    filterRef.current = { category, query }
  }, [category, query])

  const trimmedQuery = query.trim().toLowerCase()
  const queryTokens = useMemo(() => (trimmedQuery ? trimmedQuery.split(/\s+/) : []), [trimmedQuery])

  const visibleIds = useMemo(() => {
    const out = new Set<SectionId>()
    for (const g of GROUPS) {
      if (category !== 'all' && g.id !== category) continue
      for (const [id] of g.items) {
        if (queryTokens.length === 0 || queryTokens.every((tok) => SECTION_HAYSTACK[id].includes(tok))) {
          out.add(id)
        }
      }
    }
    return out
  }, [category, queryTokens])

  const showSection = (id: SectionId) => visibleIds.has(id)
  const showGroup = (id: GroupId) => GROUPS.find((g) => g.id === id)!.items.some(([itemId]) => visibleIds.has(itemId))

  const filteredNavGroups = useMemo(
    () =>
      GROUPS.map((g) => ({
        ...g,
        items: g.items.filter(([id]) => visibleIds.has(id)),
      })).filter((g) => g.items.length > 0),
    [visibleIds],
  )

  const syncLocation = useCallback(() => {
    if (typeof window === 'undefined') return
    const target = resolveLocationTarget(window.location.hash, window.location.search)
    if (!target) return
    const cur = filterRef.current
    const needsClear = cur.query.trim() !== ''
    const needsCategoryReset = cur.category !== 'all' && cur.category !== target.groupId
    if (needsClear || needsCategoryReset) pendingScrollId.current = target.elementId
    setQuery((prev) => (prev ? '' : prev))
    setCategory((prev) => (prev !== 'all' && prev !== target.groupId ? 'all' : prev))
  }, [])

  useEffect(() => {
    // Initial state defaults to category 'all' and empty query so mount-time hash/query anchors
    // (#h-*, ?palette=...) are already mounted; subscribe for in-page navigation changes.
    window.addEventListener('hashchange', syncLocation)
    window.addEventListener('popstate', syncLocation)
    return () => {
      window.removeEventListener('hashchange', syncLocation)
      window.removeEventListener('popstate', syncLocation)
    }
  }, [syncLocation])

  useEffect(() => {
    const id = pendingScrollId.current
    if (!id) return
    const el = document.getElementById(id)
    if (!el) return
    pendingScrollId.current = null
    // QuakePaletteSettings runs its own arrival scroll and focus for #h-quake-palette.
    if (id !== 'h-quake-palette') el.scrollIntoView?.({ block: 'start' })
  }, [category, query])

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
  }, [category, trimmedQuery])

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
        <div style={{ flex: '1 0 100%', marginBottom: 12 }}>
          <TextInput
            ref={searchInputRef}
            size="xs"
            aria-label="Filter settings"
            placeholder="Filter settings…"
            data-testid="settings-search"
            value={query}
            onChange={(e) => {
              const next = e.currentTarget.value
              setQuery(next)
              if (next.trim() !== '') setCategory('all')
            }}
            rightSectionWidth={query ? 48 : undefined}
            rightSection={
              query ? (
                <Button
                  size="compact-xs"
                  variant="subtle"
                  px={6}
                  data-testid="settings-search-clear"
                  aria-label="Clear settings filter"
                  onClick={() => {
                    setQuery('')
                    searchInputRef.current?.focus()
                  }}
                >
                  Clear
                </Button>
              ) : null
            }
          />
          <Group gap={4} mt="xs" role="group" aria-label="Settings categories">
            {CATEGORIES.map((cat) => {
              const selected = category === cat.id
              return (
                <Button
                  key={cat.id}
                  size="compact-xs"
                  variant={selected ? 'filled' : 'default'}
                  aria-pressed={selected}
                  data-testid={`settings-cat-${cat.id}`}
                  onClick={() => {
                    setCategory(cat.id)
                    setQuery('')
                  }}
                >
                  {cat.label}
                </Button>
              )
            })}
          </Group>
        </div>
        {filteredNavGroups.map((g) => (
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
      <Text size="sm" c="dimmed" data-testid="settings-save-note">
        Profile preferences save automatically. Project rules, tasks, and palette choices save when you press Save in that card.
      </Text>
      {trimmedQuery && visibleIds.size > 0 ? (
        <Text size="xs" c="dimmed" role="status" data-testid="settings-filter-count">
          Showing {visibleIds.size} of {TOTAL_SECTIONS} settings.
        </Text>
      ) : null}
      {visibleIds.size === 0 ? (
        <Stack gap="xs" data-testid="settings-empty" role="status">
          <Text size="sm" c="dimmed">
            No settings match &ldquo;{query.trim()}&rdquo;.
          </Text>
          <div>
            <Button
              size="compact-sm"
              variant="default"
              data-testid="settings-empty-clear"
              onClick={() => {
                setQuery('')
                setCategory('all')
                searchInputRef.current?.focus()
              }}
            >
              Clear filter
            </Button>
          </div>
        </Stack>
      ) : null}
      {!ready ? <Text role="status">Loading your settings&hellip;</Text> : null}
      {saveError ? (
        <Alert color="orange" role="alert" title="Could not save">
          Your change is kept for this session. It will be retried on the next change.
        </Alert>
      ) : null}

      {showGroup('g-you') ? (
      <SettingsGroup id="g-you" title="You" hint="How GameGrid looks and behaves for you. Saved for the profile you are using.">
      {showSection('h-prof') ? (
      <section aria-labelledby="h-prof" data-testid="settings-profiles">
        <Title order={3} size="h4" id="h-prof" mb="xs">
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
      ) : null}

      {showSection('h-appearance') ? (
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
          <Text id="lbl-style" size="sm" fw={500} mb={4}>
            Style
          </Text>
          <SegmentedControl
            aria-labelledby="lbl-style"
            data-testid="pref-style"
            value={prefs.appearance.style ?? 'classic'}
            onChange={(x) => set('appearance', { style: x as 'classic' | 'tournament' | 'modern' })}
            data={[
              { value: 'classic', label: 'Classic' },
              { value: 'tournament', label: 'Tournament' },
              { value: 'modern', label: 'Modern' },
            ]}
          />
          <Text size="xs" c="dimmed" mt={4}>
            Classic uses the beveled 2000s desktop look. Tournament uses Unreal Tournament &rsquo;99 metallic chrome in Gold (Olive) or Ice (Blue). Modern uses the flat layout.
          </Text>
        </div>
        {(prefs.appearance.style ?? 'classic') === 'tournament' ? (
          <div>
            <Text id="lbl-tournament-palette" size="sm" fw={500} mb={4}>
              Tournament color set
            </Text>
            <SegmentedControl
              aria-labelledby="lbl-tournament-palette"
              data-testid="pref-tournament-palette"
              value={prefs.appearance.tournamentPalette ?? 'gold'}
              onChange={(x) => set('appearance', { tournamentPalette: x as 'gold' | 'ice' })}
              data={[
                { value: 'gold', label: 'Gold (Olive)' },
                { value: 'ice', label: 'Ice (Blue)' },
              ]}
            />
            <Text size="xs" c="dimmed" mt={4}>
              Gold uses UT99 Metal olive panels with warm gold chrome. Ice uses periwinkle panels with steel-blue chrome.
            </Text>
          </div>
        ) : null}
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
      ) : null}

      {showSection('h-density') ? (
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
      ) : null}

      {showSection('h-motion') ? (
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
      ) : null}

      {showSection('h-units') ? (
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
      ) : null}

      {showSection('h-tools') ? <ToolsSettings /> : null}
      </SettingsGroup>
      ) : null}

      {showGroup('g-viewing') ? (
      <SettingsGroup id="g-viewing" title="Files and 3D view" hint="How files are listed, and how text and 3D previews are shown.">
      {showSection('h-fileBrowser') ? (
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
      ) : null}

      {showSection('h-textPreview') ? (
      <Section id="textPreview" title="Text and syntax highlighting" onReset={() => reset('textPreview')}>
        <Switch
          label="Enable syntax highlighting"
          description="Applies color tokens when previewing JSON, XML, YAML, TOML, INI, CSV, Markdown, and engine text files."
          data-testid="pref-syntax-enabled"
          checked={tp.syntaxHighlighting}
          onChange={(e) => set('textPreview', { syntaxHighlighting: e.currentTarget.checked })}
        />
        <NativeSelect
          label="Color theme"
          data-testid="pref-syntax-theme"
          data={SYNTAX_THEMES.map((t) => ({ value: t, label: SYNTAX_THEME_LABELS[t] }))}
          value={tp.theme}
          onChange={(e) => set('textPreview', { theme: e.currentTarget.value as SyntaxTheme })}
        />
        <div>
          <Text id="lbl-text-font-size" size="sm" fw={500}>
            Font size: {tp.fontSize}px
          </Text>
          <Slider
            aria-labelledby="lbl-text-font-size"
            data-testid="pref-syntax-fontsize"
            min={TEXT_FONT_SIZE_MIN}
            max={TEXT_FONT_SIZE_MAX}
            step={1}
            value={tp.fontSize}
            onChange={(n) => set('textPreview', { fontSize: n })}
          />
        </div>
        <Group>
          <Switch
            label="Show line numbers"
            data-testid="pref-syntax-linenumbers"
            checked={tp.lineNumbers}
            onChange={(e) => set('textPreview', { lineNumbers: e.currentTarget.checked })}
          />
          <Switch
            label="Wrap long lines"
            data-testid="pref-syntax-wordwrap"
            checked={tp.wordWrap}
            onChange={(e) => set('textPreview', { wordWrap: e.currentTarget.checked })}
          />
        </Group>
        <div>
          <Text id="lbl-text-tab-size" size="sm" fw={500} mb={4}>
            Indent size
          </Text>
          <SegmentedControl
            aria-labelledby="lbl-text-tab-size"
            data-testid="pref-syntax-tabsize"
            value={String(tp.tabSize)}
            onChange={(x) => set('textPreview', { tabSize: (x === '4' ? 4 : 2) as TextTabSize })}
            data={[
              { value: '2', label: '2 spaces' },
              { value: '4', label: '4 spaces' },
            ]}
          />
        </div>
        <div>
          <Group justify="space-between" mb={4}>
            <Text size="sm" fw={500}>
              Live sample
            </Text>
            <SegmentedControl
              size="xs"
              aria-label="Sample format"
              data-testid="pref-syntax-sample-lang"
              value={sampleLang}
              onChange={(x) => setSampleLang(x as 'json' | 'xml' | 'yaml')}
              data={[
                { value: 'json', label: 'JSON' },
                { value: 'xml', label: 'XML' },
                { value: 'yaml', label: 'YAML' },
              ]}
            />
          </Group>
          <SyntaxCodeBlock
            text={SYNTAX_PREVIEW_SAMPLES[sampleLang]}
            language={sampleLang as TextLanguage}
            prefs={tp}
            compact
            testId="pref-syntax-sample"
          />
        </div>
      </Section>
      ) : null}

      {showSection('h-viewport') ? (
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
        <NativeSelect
          label="View mode"
          data={VIEW_MODES.map((m) => ({ value: m, label: VIEW_MODE_LABELS[m] }))}
          value={v.viewMode}
          onChange={(e) => setVp({ viewMode: e.currentTarget.value })}
        />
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
        <NativeSelect
          label="Environment source"
          data={[
            { value: 'hdri', label: 'HDRI (CC0)' },
            { value: 'studio', label: 'Procedural studio' },
          ]}
          value={v.lighting.source ?? 'hdri'}
          onChange={(e) => setLight({ source: e.currentTarget.value })}
        />
        <div>
          <Text id="lbl-sky-intensity" size="sm" fw={500}>
            Sky brightness: {(v.lighting.envIntensity ?? 1).toFixed(1)}&times;
          </Text>
          <Slider aria-labelledby="lbl-sky-intensity" min={0.1} max={3} step={0.1} value={v.lighting.envIntensity ?? 1} onChange={(n) => setLight({ envIntensity: n })} />
        </div>
        <div>
          <Text id="lbl-sky-blur" size="sm" fw={500}>
            Sky blur: {Math.round((v.lighting.backgroundBlur ?? 0.15) * 100)}%
          </Text>
          <Slider aria-labelledby="lbl-sky-blur" min={0} max={1} step={0.05} value={v.lighting.backgroundBlur ?? 0.15} onChange={(n) => setLight({ backgroundBlur: n })} />
        </div>
        <NativeSelect label="Shadows" data={[...SHADOW_MODES]} value={v.lighting.shadows} onChange={(e) => setLight({ shadows: e.currentTarget.value })} />
        <Switch label="Ground plane" checked={v.lighting.ground} onChange={(e) => setLight({ ground: e.currentTarget.checked })} />
      </Section>
      ) : null}
      </SettingsGroup>
      ) : null}

      {showGroup('g-project') ? (
      <SettingsGroup id="g-project" title="This project" hint="Rules, tasks and palettes for the current project, plus your project list, shared custom fields and profile highlights.">
      {showSection('h-projects') ? (
      <section aria-labelledby="h-projects" data-testid="settings-projects">
        <Title order={3} size="h4" id="h-projects" mb={4}>
          Local projects
        </Title>
        <Text size="xs" c="dimmed" mb="xs" data-testid="scope-note-projects">
          Applies across all projects on this machine.
        </Text>
        <LocalProjects />
      </section>
      ) : null}

      {project && showSection('h-tasks') ? <TaskSettings key={`tasks-${project.id}`} projectId={project.id} projectName={project.name} /> : null}

      {project && showSection('h-naming') ? <NamingSettings key={project.id} projectId={project.id} projectName={project.name} hasFolders={project.hasFolders} /> : null}

      {project && showSection('h-budgets') ? <BudgetSettings key={`budgets-${project.id}`} projectId={project.id} projectName={project.name} /> : null}

      {project && showSection('h-quake-palette') ? <QuakePaletteSettings project={project} /> : null}

      {showSection('h-cf') ? (
        <>
          <Text size="xs" c="dimmed" data-testid="scope-note-cf" style={{ marginBottom: -10, paddingLeft: 2 }}>
            Custom fields are shared across all projects.
          </Text>
          <FieldDefinitionsSettings />
        </>
      ) : null}

      {showSection('h-hl') ? (
        <>
          <Text size="xs" c="dimmed" data-testid="scope-note-hl" style={{ marginBottom: -10, paddingLeft: 2 }}>
            Highlight rules are saved per profile, not per project.
          </Text>
          <HighlightsSettings />
        </>
      ) : null}
      </SettingsGroup>
      ) : null}

      {showGroup('g-connect') ? (
      <SettingsGroup id="g-connect" title="Connections" hint="Other services GameGrid can talk to.">
      {showSection('h-gh') ? (
      <section aria-labelledby="h-gh" data-testid="settings-github">
        <Title order={3} size="h4" id="h-gh" mb="xs">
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
            <Link prefetch={false} className="gg-link" href="/tasks">
              Tasks page
            </Link>
            . A label the repository doesn’t have yet is created on GitHub when you press Send.
          </Text>
        </div>
      </section>
      ) : null}
      {showSection('h-ledger') ? <TeamLedgerPanel project={project ?? null} /> : null}
      {showSection('h-agents') ? <AgentAccessSettings /> : null}
      </SettingsGroup>
      ) : null}

      {showGroup('g-app') ? (
      <SettingsGroup id="g-app" title="About and data" hint="Logs, your settings as a file, and credits.">
      {showSection('h-diag') ? <DiagnosticsSettings debugForced={debugForced} /> : null}
      {showSection('h-vault') ? <PublishVaultSettings /> : null}

      {showSection('h-io') ? (
      <section aria-labelledby="h-io">
        <Title order={3} size="h4" id="h-io" mb="xs">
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
      ) : null}

      {showSection('h-setup') ? (
      <section aria-labelledby="h-setup">
        <Title order={3} size="h4" id="h-setup" mb="xs">
          Setup wizard
        </Title>
        <Text size="sm" c="dimmed" mb="xs" maw={560}>
          Run the guided Setup Wizard again to update your profile, create or configure a project, attach local folders, or connect GitHub.
        </Text>
        <Button component={Link} prefetch={false} href="/setup?rerun=1" variant="default" data-testid="settings-rerun-setup">
          Run Setup Wizard…
        </Button>
      </section>
      ) : null}

      {showSection('h-credits') ? (
      <section aria-labelledby="h-credits" data-testid="settings-credits">
        <Title order={3} size="h4" id="h-credits" mb="xs">
          Credits
        </Title>
        <AppVersion />
        <Text size="sm" maw={560} mb="xs" data-testid="credits-brand-notice">
          The GameGrid name and logo are reserved trademarks, not covered by the MIT license; forks must replace them.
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
      ) : null}
      </SettingsGroup>
      ) : null}
    </Stack>
    </div>
  )
}
