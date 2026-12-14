import { audioHygieneAudit } from './audioHygiene'
import { budgetsAudit } from './budgets'
import { meshHygieneAudit } from './meshHygiene'
import { duplicatesAudit } from './duplicates'
import { largeFilesAudit } from './largeFiles'
import { missingReferencesAudit } from './missingReferences'
import { namingAudit } from './naming'
import { portabilityAudit } from './portability'
import { possiblyUnusedAudit } from './possiblyUnused'
import { sceneBreakdownAudit } from './sceneBreakdown'
import { staleExportsAudit } from './staleExports'
import { textureHygieneAudit } from './textureHygiene'
import type { Audit } from './types'

export const AUDITS: readonly Audit<never>[] = [
  namingAudit,
  portabilityAudit,
  duplicatesAudit,
  largeFilesAudit,
  budgetsAudit,
  textureHygieneAudit,
  audioHygieneAudit,
  meshHygieneAudit,
  missingReferencesAudit,
  possiblyUnusedAudit,
  staleExportsAudit,
  sceneBreakdownAudit,
] as unknown as Audit<never>[]

export const findAudit = (id: string): Audit<never> | undefined => AUDITS.find((a) => a.id === id)
