/**
 * Server loader for active project game budgets: merges defaults <- repo `.gamegrid/budgets.json`
 * (read-only team baseline) <- `projects.settings.budgets` (local overrides).
 */
import type { Payload } from 'payload'

import { findProject, projectSources } from '../naming/active'
import { localAdapter, type StorageAdapter } from '../storage'
import { readRepoBudgets } from '../storage/projectConfig'
import { budgetsSchema, DEFAULT_BUDGETS, mergeBudgets, type BudgetsConfig, type PartialBudgets } from './budgets'
import { toStorageSource } from './folderSources'

export interface ActiveBudgets {
  active: BudgetsConfig
  repoBaseline: PartialBudgets | null
  localOverrides: PartialBudgets | null
  source: 'default' | 'repo' | 'local' | 'merged'
  repoError?: string
  appError?: string
}

export async function getActiveBudgets(
  payload: Payload,
  projectId: string | number,
  adapter: StorageAdapter = localAdapter,
): Promise<ActiveBudgets> {
  const project = await findProject(payload, projectId)
  const storedRaw = (project.settings as { budgets?: unknown } | null | undefined)?.budgets
  let localOverrides: PartialBudgets | null = null
  let appError: string | undefined
  if (storedRaw != null) {
    const parsed = budgetsSchema.safeParse(storedRaw)
    if (parsed.success) localOverrides = parsed.data
    else appError = `the saved budget settings are not valid: ${parsed.error.issues[0]?.path.join('.')} ${parsed.error.issues[0]?.message}`
  }

  let repoBaseline: PartialBudgets | null = null
  let repoError: string | undefined
  for (const doc of await projectSources(payload, projectId)) {
    let found
    try {
      const root = await adapter.mount(toStorageSource(doc))
      try {
        found = await readRepoBudgets(root)
      } finally {
        await root.unmount()
      }
    } catch {
      continue
    }
    if (found.status === 'absent') continue
    if (found.status === 'invalid') {
      repoError = found.error
      continue
    }
    const parsed = budgetsSchema.safeParse(found.json)
    if (parsed.success) {
      repoBaseline = parsed.data
      repoError = undefined
      break
    }
    repoError = `.gamegrid/budgets.json is not valid: ${parsed.error.issues[0]?.path.join('.')} ${parsed.error.issues[0]?.message}`
  }

  const withRepo = mergeBudgets(DEFAULT_BUDGETS, repoBaseline)
  const active = mergeBudgets(withRepo, localOverrides)
  const source: ActiveBudgets['source'] =
    repoBaseline && localOverrides ? 'merged' : repoBaseline ? 'repo' : localOverrides ? 'local' : 'default'

  return {
    active,
    repoBaseline,
    localOverrides,
    source,
    ...(repoError ? { repoError } : {}),
    ...(appError ? { appError } : {}),
  }
}
