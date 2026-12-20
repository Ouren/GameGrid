'use client'

import { useRouter } from 'next/navigation'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { connectState } from '@/components/app/githubView'
import { createProfile, flushPendingPrefs, markPicked, renameProfile, switchProfile, announceProfileChange } from '@/components/app/profileApi'
import { createProject, updateProjectDetails } from '@/components/app/projectActions'
import { announceProjectsChange, projectNameProblem } from '@/components/app/projectView'
import { useGithubStatus } from '@/components/app/useGithubStatus'
import { usePrefs } from '@/prefs/PrefsProvider'
import type { Prefs } from '@/prefs/schema'
import { savePrefs } from '@/prefs/storage'

import { FinishStep, type WizardSummary } from './FinishStep'
import type { GithubSetupSummary } from './GithubServicePanel'
import { ProfileStep } from './ProfileStep'
import { ProjectStep, type WizardFolderRow } from './ProjectStep'
import { ServicesStep } from './ServicesStep'
import { SetupWizardShell, type WizardStepIndex } from './SetupWizardShell'
import { defaultSelectedServices, type SetupServiceId } from './serviceRegistry'
import { welcomeMeta } from './wizardCopy'
import { WelcomeStep } from './WelcomeStep'

export interface SetupWizardProps {
  rerun: boolean
  mode?: 'new-project' | 'project-setup'
  os: string
  appVersion: string
  initialProfile: { id: string; name: string }
  profilesCount: number
  initialProject: { id: number; name: string; description: string }
  existingProjectNames: string[]
  initialFolders: WizardFolderRow[]
}

export function SetupWizard(props: SetupWizardProps) {
  const isNewProject = props.mode === 'new-project'
  const isProjectFlow = props.mode === 'new-project' || props.mode === 'project-setup'
  const router = useRouter()
  const { prefs, set, syncCurrentProject } = usePrefs()
  const { status: githubStatus } = useGithubStatus()
  const [step, setStep] = useState<WizardStepIndex>(isProjectFlow ? 2 : 0)
  const [busy, setBusy] = useState(false)

  // Step 2 — Profile state
  const freshDefaultProfile = !props.rerun && props.profilesCount === 1 && props.initialProfile.name === 'Default'
  const [activeProfile, setActiveProfile] = useState(props.initialProfile)
  const [profileMode, setProfileMode] = useState<'rename' | 'create'>('rename')
  const [profileDraft, setProfileDraft] = useState(freshDefaultProfile ? '' : props.initialProfile.name)
  const [profileError, setProfileError] = useState<string | null>(null)
  const [profileActionableRerun, setProfileActionableRerun] = useState(!freshDefaultProfile)

  // Step 3 — Project + optional folders state
  const freshDefaultProject = !props.rerun && !isNewProject && props.existingProjectNames.length === 1 && props.initialProject.name === 'My project'
  const [activeProject, setActiveProject] = useState({ id: props.initialProject.id, name: props.initialProject.name })
  const [projectNames, setProjectNames] = useState<string[]>(props.existingProjectNames)
  const [projectMode, setProjectMode] = useState<'update' | 'create'>(isNewProject ? 'create' : 'update')
  const [projectDraft, setProjectDraft] = useState(isNewProject || freshDefaultProject ? '' : props.initialProject.name)
  const [projectDesc, setProjectDesc] = useState(isNewProject ? '' : props.initialProject.description)
  const [folders, setFolders] = useState<WizardFolderRow[]>(isNewProject ? [] : props.initialFolders)
  const [projectError, setProjectError] = useState<string | null>(null)
  const [projectActionableRerun, setProjectActionableRerun] = useState(isNewProject ? false : !freshDefaultProject)

  // Step 4 — Services state
  const [selectedServices, setSelectedServices] = useState<SetupServiceId[]>(() => defaultSelectedServices([]))
  const [githubTouched, setGithubTouched] = useState(false)
  const [githubSummary, setGithubSummary] = useState<GithubSetupSummary>({ signedIn: false, repos: [] })
  const githubCommitRef = useRef<(() => Promise<boolean>) | null>(null)
  const githubSignedInNow = githubStatus ? connectState(githubStatus) === 'signed-in' : false
  useEffect(() => {
    if (step !== 3 || githubTouched || !githubSignedInNow) return
    const t = setTimeout(() => {
      setSelectedServices((prev) => (prev.includes('github') ? prev : [...prev, 'github']))
    }, 0)
    return () => clearTimeout(t)
  }, [step, githubTouched, githubSignedInNow])

  // Step 5 — Finish error
  const [finishError, setFinishError] = useState<string | null>(null)

  const handleGithubSummaryChange = useCallback((summary: GithubSetupSummary) => {
    setGithubSummary(summary)
  }, [])

  const onProfileModeChange = (nextMode: 'rename' | 'create') => {
    setProfileMode(nextMode)
    setProfileError(null)
    if (nextMode === 'create') {
      setProfileDraft('')
    } else if (!profileDraft.trim()) {
      setProfileDraft(activeProfile.name)
    }
  }

  const onProjectModeChange = (nextMode: 'update' | 'create') => {
    setProjectMode(nextMode)
    setProjectError(null)
    if (nextMode === 'create') {
      setProjectDraft('')
      setProjectDesc('')
      setFolders([])
    } else if (!projectDraft.trim()) {
      setProjectDraft(activeProject.name)
    }
  }

  const commitProfileStep = async (): Promise<boolean> => {
    setProfileError(null)
    const trimmed = profileDraft.trim()
    if (trimmed.length > 60) {
      setProfileError('Use at most 60 characters for the profile name.')
      return false
    }
    if (profileMode === 'create') {
      if (!trimmed) {
        setProfileError('Give the new profile a name.')
        return false
      }
      const created = await createProfile(trimmed)
      if (!created) {
        setProfileError('Could not create that profile. Try a different name.')
        return false
      }
      const switched = await switchProfile(created.id)
      if (!switched) {
        setProfileError('Profile was created, but switching to it failed.')
        return false
      }
      markPicked()
      const newId = String(created.id)
      await savePrefs(newId, { ...prefs, currentProject: activeProject.id })
      setActiveProfile({ id: newId, name: String(created.name) })
      setProfileMode('rename')
      setProfileDraft(String(created.name))
      setProfileActionableRerun(true)
      announceProfileChange()
      router.refresh()
      return true
    }

    const targetName = trimmed || activeProfile.name
    if (targetName !== activeProfile.name) {
      const ok = await renameProfile(activeProfile.id, targetName)
      if (!ok) {
        setProfileError('Could not rename the profile. Try another name.')
        return false
      }
      setActiveProfile({ id: activeProfile.id, name: targetName })
      setProfileActionableRerun(true)
      announceProfileChange()
    }
    return true
  }

  const commitProjectStep = async (): Promise<{ ok: true; projectId: number } | { ok: false }> => {
    setProjectError(null)
    const trimmedName = projectDraft.trim()
    const trimmedDesc = projectDesc.trim()
    if (trimmedDesc.length > 500) {
      setProjectError('Use at most 500 characters for the description.')
      return { ok: false }
    }

    if (projectMode === 'create') {
      const problem = projectNameProblem(trimmedName, projectNames)
      if (problem) {
        setProjectError(problem)
        return { ok: false }
      }
      const created = await createProject(trimmedName)
      if (!created.ok) {
        setProjectError(created.error)
        return { ok: false }
      }
      if (trimmedDesc) {
        const descRes = await updateProjectDetails(created.id, { description: trimmedDesc })
        if (!descRes.ok) {
          setProjectError(descRes.error)
          return { ok: false }
        }
      }
      syncCurrentProject(created.id)
      setActiveProject({ id: created.id, name: trimmedName })
      setProjectNames((prev) => [...prev, trimmedName])
      setProjectMode('update')
      setProjectDraft(trimmedName)
      setProjectActionableRerun(true)
      announceProjectsChange('settings')
      return { ok: true, projectId: created.id }
    }

    const effectiveName = trimmedName || activeProject.name
    if (effectiveName !== activeProject.name) {
      const others = projectNames.filter((n) => n !== activeProject.name)
      const problem = projectNameProblem(effectiveName, others)
      if (problem) {
        setProjectError(problem)
        return { ok: false }
      }
    }
    if (effectiveName !== activeProject.name || trimmedDesc !== props.initialProject.description) {
      const updated = await updateProjectDetails(activeProject.id, {
        ...(effectiveName !== activeProject.name ? { name: effectiveName } : {}),
        description: trimmedDesc,
      })
      if (!updated.ok) {
        setProjectError(updated.error)
        return { ok: false }
      }
      setProjectNames((prev) => [...prev.filter((n) => n !== activeProject.name), effectiveName])
      setActiveProject({ id: activeProject.id, name: effectiveName })
      setProjectActionableRerun(true)
      announceProjectsChange('settings')
    }
    return { ok: true, projectId: activeProject.id }
  }

  const handleAddFolder = async (folderName: string, folderPath: string): Promise<string | null> => {
    const ensured = await commitProjectStep()
    if (!ensured.ok) {
      return 'Fix the project details above before adding a folder.'
    }
    try {
      const res = await fetch('/api/folder-sources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: folderName, mappings: { [props.os]: folderPath }, project: ensured.projectId }),
      })
      const body = (await res.json().catch(() => ({}))) as { doc?: { id?: number | string; name?: string }; errors?: { message?: string }[] }
      if (!res.ok) {
        return body.errors?.[0]?.message ?? 'Could not add the folder.'
      }
      setFolders((prev) => [...prev, { id: body.doc?.id ?? `${Date.now()}`, name: body.doc?.name ?? folderName }])
      return null
    } catch {
      return 'Could not reach the app. Try again.'
    }
  }

  const cancelProjectFlow = async () => {
    setBusy(true)
    if (selectedServices.includes('github') && !githubSummary.signedIn) {
      await fetch('/git/github/sign-in-cancel', { method: 'POST', cache: 'no-store' }).catch(() => undefined)
    }
    await flushPendingPrefs()
    announceProjectsChange('settings')
    router.push('/')
    router.refresh()
  }

  const completeAndExit = async (skipped: boolean, destination = '/') => {
    if (skipped && isProjectFlow) {
      await cancelProjectFlow()
      return
    }
    setBusy(true)
    setFinishError(null)
    if (skipped && selectedServices.includes('github') && !githubSummary.signedIn) {
      await fetch('/git/github/sign-in-cancel', { method: 'POST', cache: 'no-store' }).catch(() => undefined)
    }
    if (!isProjectFlow) {
      try {
        const res = await fetch('/runtime/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ skipped }),
        })
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null
          setFinishError(body?.error ?? 'Could not save setup completion. Try again.')
          setBusy(false)
          return
        }
      } catch {
        setFinishError('Could not save setup completion. Try again.')
        setBusy(false)
        return
      }
    }
    await flushPendingPrefs()
    announceProfileChange()
    announceProjectsChange('settings')
    router.push(destination)
    router.refresh()
  }

  const handleNext = async () => {
    if (step === 0) {
      setStep(1)
      return
    }
    if (step === 1) {
      setBusy(true)
      const ok = await commitProfileStep()
      setBusy(false)
      if (ok) setStep(2)
      return
    }
    if (step === 2) {
      setBusy(true)
      const res = await commitProjectStep()
      setBusy(false)
      if (res.ok) setStep(3)
      return
    }
    if (step === 3) {
      if (selectedServices.includes('github')) {
        if (githubCommitRef.current) {
          setBusy(true)
          const saved = await githubCommitRef.current()
          setBusy(false)
          if (!saved) return
        }
        if (!githubSummary.signedIn) {
          await fetch('/git/github/sign-in-cancel', { method: 'POST', cache: 'no-store' }).catch(() => undefined)
        }
      }
      setStep(4)
      return
    }
    if (step === 4) {
      await completeAndExit(false)
    }
  }

  const handleBack = () => {
    const minStep = isProjectFlow ? 2 : 0
    if (step > minStep) setStep((s) => (s - 1) as WizardStepIndex)
  }

  const meta = welcomeMeta(step, props.rerun, isNewProject)
  const summary: WizardSummary = {
    profileName: activeProfile.name,
    theme: prefs.appearance.theme,
    style: prefs.appearance.style ?? 'classic',
    density: prefs.density,
    projectName: projectDraft.trim() || activeProject.name,
    projectDescription: projectDesc.trim(),
    folders,
    githubEnabled: selectedServices.includes('github'),
    githubSignedIn: githubSummary.signedIn,
    githubLogin: githubSummary.login,
    githubRepos: githubSummary.repos,
    githubAutoImport: githubSummary.autoImport,
    githubImportedCount: githubSummary.importedCount,
  }

  return (
    <SetupWizardShell
      step={step}
      displayStep={isProjectFlow ? step - 1 : undefined}
      displayTotalSteps={isProjectFlow ? 3 : undefined}
      windowTitle={isNewProject ? 'New Project Wizard' : props.mode === 'project-setup' ? 'Project Setup Wizard' : undefined}
      skipLabel={isProjectFlow ? 'Cancel' : undefined}
      exterior={step === 0 || step === 4}
      title={meta.title}
      subtitle={meta.subtitle}
      appVersion={props.appVersion}
      busy={busy}
      canBack={!isProjectFlow || step > 2}
      nextLabel={step === 4 ? 'Finish' : 'Next >'}
      onBack={handleBack}
      onNext={() => void handleNext()}
      onSkip={() => void completeAndExit(true)}
    >
      {step === 0 ? <WelcomeStep rerun={props.rerun} /> : null}
      {step === 1 ? (
        <ProfileStep
          showModeChoice={profileActionableRerun}
          mode={profileMode}
          onModeChange={onProfileModeChange}
          currentProfileName={activeProfile.name}
          profileName={profileDraft}
          onProfileNameChange={setProfileDraft}
          theme={prefs.appearance.theme}
          onThemeChange={(next: Prefs['appearance']['theme']) => set('appearance', { theme: next })}
          style={prefs.appearance.style ?? 'classic'}
          onStyleChange={(next: Prefs['appearance']['style']) => set('appearance', { style: next })}
          tournamentPalette={prefs.appearance.tournamentPalette ?? 'gold'}
          onTournamentPaletteChange={(next: Prefs['appearance']['tournamentPalette']) =>
            set('appearance', { tournamentPalette: next })
          }
          density={prefs.density}
          onDensityChange={(next: Prefs['density']) => set('density', next)}
          error={profileError}
        />
      ) : null}
      {step === 2 ? (
        <ProjectStep
          showModeChoice={projectActionableRerun}
          mode={projectMode}
          onModeChange={onProjectModeChange}
          currentProjectName={activeProject.name}
          projectName={projectDraft}
          onProjectNameChange={setProjectDraft}
          projectDescription={projectDesc}
          onProjectDescriptionChange={setProjectDesc}
          folders={folders}
          onAddFolder={handleAddFolder}
          error={projectError}
        />
      ) : null}
      {step === 3 ? (
        <ServicesStep
          selected={selectedServices}
          onToggle={(id, checked) => {
            if (id === 'github') setGithubTouched(true)
            setSelectedServices((prev) => (checked ? [...new Set([...prev, id])] : prev.filter((x) => x !== id)))
          }}
          projectId={activeProject.id}
          projectName={activeProject.name}
          onGithubSummaryChange={handleGithubSummaryChange}
          githubCommitRef={githubCommitRef}
        />
      ) : null}
      {step === 4 ? <FinishStep summary={summary} error={finishError} busy={busy} onOpenTasks={() => void completeAndExit(false, '/tasks')} /> : null}
    </SetupWizardShell>
  )
}
