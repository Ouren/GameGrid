'use client'

import { Group, Radio, Stack, Text, TextInput } from '@mantine/core'
import React from 'react'

import { DENSITIES, THEMES, TOURNAMENT_PALETTES, UI_STYLES, type Prefs } from '@/prefs/constants'

type ThemeChoice = Prefs['appearance']['theme']
type StyleChoice = Prefs['appearance']['style']
type PaletteChoice = Prefs['appearance']['tournamentPalette']
type DensityChoice = Prefs['density']

const THEME_OPTIONS: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'Match system' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

const STYLE_OPTIONS: { value: StyleChoice; label: string }[] = [
  { value: 'classic', label: 'Classic (Default)' },
  { value: 'tournament', label: 'Tournament' },
  { value: 'modern', label: 'Modern' },
]

const PALETTE_OPTIONS: { value: PaletteChoice; label: string }[] = [
  { value: 'gold', label: 'Gold (Olive)' },
  { value: 'ice', label: 'Ice (Blue)' },
]

const DENSITY_OPTIONS: { value: DensityChoice; label: string }[] = [
  { value: 'compact', label: 'Compact' },
  { value: 'comfortable', label: 'Comfortable' },
  { value: 'spacious', label: 'Spacious' },
]

export function ProfileStep({
  showModeChoice,
  mode,
  onModeChange,
  currentProfileName,
  profileName,
  onProfileNameChange,
  theme,
  onThemeChange,
  style,
  onStyleChange,
  tournamentPalette = 'gold',
  onTournamentPaletteChange,
  density,
  onDensityChange,
  error,
}: {
  showModeChoice: boolean
  mode: 'rename' | 'create'
  onModeChange: (mode: 'rename' | 'create') => void
  currentProfileName: string
  profileName: string
  onProfileNameChange: (name: string) => void
  theme: ThemeChoice
  onThemeChange: (theme: ThemeChoice) => void
  style: StyleChoice
  onStyleChange: (style: StyleChoice) => void
  tournamentPalette?: PaletteChoice
  onTournamentPaletteChange?: (palette: PaletteChoice) => void
  density: DensityChoice
  onDensityChange: (density: DensityChoice) => void
  error: string | null
}) {
  return (
    <div data-testid="setup-step-profile" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Text size="sm" style={{ color: 'var(--gg-wiz-ink)' }}>
        A local profile stores your name, display settings, and saved views on this computer. Profiles have no passwords.
      </Text>

      {showModeChoice ? (
        <Radio.Group
          value={mode}
          onChange={(v) => onModeChange(v === 'create' ? 'create' : 'rename')}
          name="setup-profile-mode"
          label="Profile action"
        >
          <Stack gap={6} mt={4}>
            <Radio value="rename" label={`Keep or rename current profile (“${currentProfileName}”)`} data-testid="setup-profile-mode-rename" />
            <Radio value="create" label="Create a new local profile" data-testid="setup-profile-mode-new" />
          </Stack>
        </Radio.Group>
      ) : null}

      <TextInput
        label={mode === 'create' ? 'New profile name' : 'Your profile name'}
        description={mode === 'create' ? 'Give the new profile a short name (up to 60 characters).' : `Leave blank to keep “${currentProfileName}”. You can change or add profiles later in Settings.`}
        placeholder="e.g. Alex, Producer, Environment Lead"
        value={profileName}
        maxLength={60}
        onChange={(e) => onProfileNameChange(e.currentTarget.value)}
        data-testid="setup-profile-name"
      />

      <fieldset className="gg-wiz-group">
        <legend>Display</legend>
        <Stack gap="sm">
          <Radio.Group
            value={theme}
            onChange={(v) => {
              if ((THEMES as readonly string[]).includes(v)) onThemeChange(v as ThemeChoice)
            }}
            name="setup-theme"
            label="Theme"
          >
            <Group gap="md" mt={4}>
              {THEME_OPTIONS.map((opt) => (
                <Radio key={opt.value} value={opt.value} label={opt.label} data-testid={`setup-theme-${opt.value}`} />
              ))}
            </Group>
          </Radio.Group>

          <Radio.Group
            value={style}
            onChange={(v) => {
              if ((UI_STYLES as readonly string[]).includes(v)) onStyleChange(v as StyleChoice)
            }}
            name="setup-style"
            label="Style"
          >
            <Group gap="md" mt={4}>
              {STYLE_OPTIONS.map((opt) => (
                <Radio key={opt.value} value={opt.value} label={opt.label} data-testid={`setup-style-${opt.value}`} />
              ))}
            </Group>
          </Radio.Group>

          {style === 'tournament' && onTournamentPaletteChange ? (
            <Radio.Group
              value={tournamentPalette}
              onChange={(v) => {
                if ((TOURNAMENT_PALETTES as readonly string[]).includes(v)) onTournamentPaletteChange(v as PaletteChoice)
              }}
              name="setup-tournament-palette"
              label="Tournament color set"
            >
              <Group gap="md" mt={4}>
                {PALETTE_OPTIONS.map((opt) => (
                  <Radio key={opt.value} value={opt.value} label={opt.label} data-testid={`setup-tournament-palette-${opt.value}`} />
                ))}
              </Group>
            </Radio.Group>
          ) : null}

          <Radio.Group
            value={density}
            onChange={(v) => {
              if ((DENSITIES as readonly string[]).includes(v)) onDensityChange(v as DensityChoice)
            }}
            name="setup-density"
            label="Layout density"
          >
            <Group gap="md" mt={4}>
              {DENSITY_OPTIONS.map((opt) => (
                <Radio key={opt.value} value={opt.value} label={opt.label} data-testid={`setup-density-${opt.value}`} />
              ))}
            </Group>
          </Radio.Group>
        </Stack>
      </fieldset>

      {error ? (
        <Text size="sm" role="alert" style={{ color: 'var(--mantine-color-error)' }} data-testid="setup-profile-error">
          {error}
        </Text>
      ) : null}
    </div>
  )
}
