import type { WizardStepIndex } from './SetupWizardShell'

export function welcomeMeta(step: WizardStepIndex, rerun: boolean): { title: string; subtitle?: string } {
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
        title: rerun ? 'Manage your project' : 'Set up your project',
        subtitle: rerun
          ? 'Update or create a project, and optionally attach local game folders.'
          : 'Name your first project and optionally attach a local game folder.',
      }
    case 3:
      return {
        title: 'Connect services (optional)',
        subtitle: 'Attach external services to your workspace, starting with GitHub.',
      }
    case 4:
      return {
        title: 'Completing the GameGrid Setup Wizard',
      }
  }
}
