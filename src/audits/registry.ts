import { budgetsAudit } from './budgets'
import { duplicatesAudit } from './duplicates'
import { largeFilesAudit } from './largeFiles'
import { missingReferencesAudit } from './missingReferences'
import { namingAudit } from './naming'
import { portabilityAudit } from './portability'
import { possiblyUnusedAudit } from './possiblyUnused'
import { staleExportsAudit } from './staleExports'
import type { Audit } from './types'

export const AUDITS: readonly Audit<never>[] = [
  namingAudit,
  portabilityAudit,
  duplicatesAudit,
  largeFilesAudit,
  budgetsAudit,
  missingReferencesAudit,
  possiblyUnusedAudit,
  staleExportsAudit,
] as unknown as Audit<never>[]

export const findAudit = (id: string): Audit<never> | undefined => AUDITS.find((a) => a.id === id)
