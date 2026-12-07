/**
 * Decides which route Electron opens on startup (`/` vs `/setup`).
 * Must be called BEFORE the child server starts so fresh workspaces are detected
 * before SQLite initializes `gamegrid.db`.
 */
import { readSetupState, workspaceHasDatabase, writeSetupState } from '../src/storage/setupState'

export interface InitialRouteInput {
  userData: string
  argv: readonly string[]
  env: Record<string, string | undefined>
}

export function resolveInitialRoute({ userData, argv, env }: InitialRouteInput): '/' | '/setup' {
  if (env.GG_SMOKE_OUT || env.GG_SKIP_SETUP_WIZARD === '1') {
    return '/'
  }
  if (argv.includes('--setup-wizard')) {
    return '/setup'
  }
  const existing = readSetupState(userData)
  if (existing) {
    return existing.completed ? '/' : '/setup'
  }
  if (workspaceHasDatabase(userData)) {
    writeSetupState(
      {
        version: 1,
        completed: true,
        reason: 'existing-workspace',
        completedAt: new Date().toISOString(),
      },
      userData,
    )
    return '/'
  }
  writeSetupState(
    {
      version: 1,
      completed: false,
      createdAt: new Date().toISOString(),
    },
    userData,
  )
  return '/setup'
}
