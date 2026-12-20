import type { WizardStepIndex } from './SetupWizardShell'

export function welcomeMeta(step: WizardStepIndex, rerun: boolean, newProject = false): { title: string; subtitle?: string } {
  switch (step) {
    case 0:
      return {
        title: rerun ? 'GameGrid Setup Wizard' : 'Welcome to the GameGrid Setup Wizard',
      }
    case 1:
      return {
        title: 'Create your profile',
        subtitle: 'Choose your profile name and display preferences on this computer.',
      }
    case 2:
      return {
        title: newProject ? 'Create a new project' : rerun ? 'Manage your project' : 'Set up your project',
        subtitle: newProject
          ? 'Name your project and optionally attach its local game folders.'
          : rerun
            ? 'Update or create a project, and optionally attach local game folders.'
            : 'Name your first project and optionally attach a local game folder.',
      }
    case 3:
      return {
        title: newProject ? 'Connect GitHub issues (optional)' : 'Connect services (optional)',
        subtitle: newProject
          ? 'Link a repository so issues stay synced with Tasks automatically.'
          : 'Attach external services to your workspace, starting with GitHub.',
      }
    case 4:
      return {
        title: newProject ? 'Your new project is ready' : 'Completing the GameGrid Setup Wizard',
      }
  }
}
