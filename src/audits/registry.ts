import { duplicatesAudit } from './duplicates'
import { largeFilesAudit } from './largeFiles'
import { namingAudit } from './naming'
import { portabilityAudit } from './portability'
import type { Audit } from './types'

export const AUDITS: readonly Audit<never>[] = [namingAudit, portabilityAudit, duplicatesAudit, largeFilesAudit] as unknown as Audit<never>[]

export const findAudit = (id: string): Audit<never> | undefined => AUDITS.find((a) => a.id === id)
