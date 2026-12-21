'use client'

import { Button, Group, Radio, Stack, Text, TextInput, Textarea } from '@mantine/core'
import React, { useState, useSyncExternalStore } from 'react'

import { getDesktopBridge } from '@/lib/desktopBridge'

export interface WizardFolderRow {
  id: number | string
  name: string
}

const subscribe = () => () => undefined
const hasNativePicker = () => typeof getDesktopBridge()?.pickFolder === 'function'

export function ProjectStep({
  showModeChoice,
  mode,
  onModeChange,
  currentProjectName,
  projectName,
  onProjectNameChange,
  projectDescription,
  onProjectDescriptionChange,
  folders,
  onAddFolder,
  error,
}: {
  showModeChoice: boolean
  mode: 'update' | 'create'
  onModeChange: (mode: 'update' | 'create') => void
  currentProjectName: string
  projectName: string
  onProjectNameChange: (value: string) => void
  projectDescription: string
  onProjectDescriptionChange: (value: string) => void
  folders: WizardFolderRow[]
  onAddFolder: (folderName: string, folderPath: string) => Promise<string | null>
  error: string | null
}) {
  const canPick = useSyncExternalStore(subscribe, hasNativePicker, () => false)
  const [folderPath, setFolderPath] = useState('')
  const [folderName, setFolderName] = useState('')
  const [folderBusy, setFolderBusy] = useState(false)
  const [folderError, setFolderError] = useState<string | null>(null)
  const [folderNote, setFolderNote] = useState<string | null>(null)

  async function browseFolder() {
    setFolderError(null)
    try {
      const picked = await getDesktopBridge()?.pickFolder?.()
      if (picked?.path) {
        setFolderPath(picked.path)
        if (!folderName.trim()) {
          setFolderName(picked.path.split(/[\\/]/).filter(Boolean).pop() ?? '')
        }
      }
    } catch {
      setFolderError('Could not open the folder picker. Type the folder path instead.')
    }
  }

  async function submitFolder() {
    const cleanPath = folderPath.trim()
    const cleanName = folderName.trim() || (cleanPath.split(/[\\/]/).filter(Boolean).pop() ?? '')
    if (!cleanPath || !cleanName) {
      setFolderError('Enter both a folder name and path.')
      return
    }
    setFolderBusy(true)
    setFolderError(null)
    setFolderNote(null)
    const err = await onAddFolder(cleanName, cleanPath)
    setFolderBusy(false)
    if (err) {
      setFolderError(err)
      return
    }
    setFolderNote(`Added “${cleanName}”. Indexing runs after setup.`)
    setFolderPath('')
    setFolderName('')
  }

  return (
    <div data-testid="setup-step-project" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {showModeChoice ? (
        <Radio.Group
          value={mode}
          onChange={(v) => onModeChange(v === 'create' ? 'create' : 'update')}
          name="setup-project-mode"
          label="Project action"
        >
          <Group gap="lg" mt={4}>
            <Radio value="update" label={`Use current project (“${currentProjectName}”)`} data-testid="setup-project-mode-update" />
            <Radio value="create" label="Create a new project" data-testid="setup-project-mode-new" />
          </Group>
        </Radio.Group>
      ) : null}

      <TextInput
        label={mode === 'create' ? 'New project name' : 'Project name'}
        description={mode === 'create' ? 'Tasks, folders, and reviews stay organized per project.' : `Leave blank to keep “${currentProjectName}”.`}
        placeholder="e.g. Starforge, Project Meadow"
        value={projectName}
        maxLength={100}
        onChange={(e) => onProjectNameChange(e.currentTarget.value)}
        data-testid="setup-project-name"
      />

      <Textarea
        label="Description (optional)"
        placeholder="Short summary of the game or milestone focus"
        value={projectDescription}
        maxLength={500}
        minRows={1}
        autosize
        maxRows={3}
        onChange={(e) => onProjectDescriptionChange(e.currentTarget.value)}
        data-testid="setup-project-desc"
      />

      <fieldset className="gg-wiz-group">
        <legend>Attach a local folder (optional)</legend>
        <Stack gap="xs">
          <Text size="xs" style={{ color: 'var(--gg-wiz-muted)' }}>
            Read-only: GameGrid scans files in this folder without editing, renaming, or moving anything on disk.
          </Text>
          <Group gap="xs" align="flex-end" wrap="nowrap">
            <TextInput
              size="xs"
              label="Folder path"
              placeholder="C:\\Games\\MyProject\\Assets"
              value={folderPath}
              onChange={(e) => {
                const next = e.currentTarget.value
                setFolderPath(next)
                if (!folderName.trim() && next.trim()) {
                  setFolderName(next.trim().split(/[\\/]/).filter(Boolean).pop() ?? '')
                }
              }}
              style={{ flex: 1, minWidth: 0 }}
              data-testid="setup-folder-path"
            />
            <Button
              type="button"
              size="compact-md"
              variant="default"
              disabled={!canPick}
              onClick={() => void browseFolder()}
              data-testid="setup-folder-pick"
            >
              Browse…
            </Button>
          </Group>
          <Group gap="xs" align="flex-end">
            <TextInput
              size="xs"
              label="Label in GameGrid"
              placeholder="Assets"
              value={folderName}
              maxLength={80}
              onChange={(e) => setFolderName(e.currentTarget.value)}
              style={{ flex: 1, minWidth: 160 }}
              data-testid="setup-folder-name"
            />
            <Button
              type="button"
              size="compact-md"
              variant="default"
              loading={folderBusy}
              disabled={!folderPath.trim()}
              onClick={() => void submitFolder()}
              data-testid="setup-folder-add"
            >
              Add folder
            </Button>
          </Group>
          {folderError ? (
            <Text size="xs" role="alert" style={{ color: 'var(--mantine-color-error)' }} data-testid="setup-folder-error">
              {folderError}
            </Text>
          ) : null}
          {folderNote ? (
            <Text size="xs" role="status" style={{ color: 'var(--gg-wiz-ink)' }} data-testid="setup-folder-status">
              {folderNote}
            </Text>
          ) : null}
          {folders.length > 0 ? (
            <div className="gg-wiz-sunken" data-testid="setup-folder-list">
              <Text size="xs" fw={700} mb={4}>
                Attached to this project:
              </Text>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
                {folders.map((f) => (
                  <li key={String(f.id)}>{f.name}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </Stack>
      </fieldset>

      {error ? (
        <Text size="sm" role="alert" style={{ color: 'var(--mantine-color-error)' }} data-testid="setup-project-error">
          {error}
        </Text>
      ) : null}
    </div>
  )
}
