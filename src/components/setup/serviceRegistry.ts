import type { Tracker } from '@/components/app/TrackerMark'

export interface SetupServiceDefinition {
  id: 'github'
  name: string
  tagline: string
  tracker: Tracker
  available: boolean
  order: number
}

/** Services available in the Setup Wizard, ordered for display. */
export const SETUP_SERVICES: readonly SetupServiceDefinition[] = [
  {
    id: 'github',
    name: 'GitHub',
    tagline: 'Sync issues, pull requests, and commits with your project.',
    tracker: 'github',
    available: true,
    order: 1,
  },
] as const

export type SetupServiceId = SetupServiceDefinition['id']

export function availableServices(): SetupServiceDefinition[] {
  return [...SETUP_SERVICES].filter((s) => s.available).sort((a, b) => a.order - b.order)
}

export function defaultSelectedServices(initialSelected: readonly SetupServiceId[] = []): SetupServiceId[] {
  const valid = new Set(availableServices().map((s) => s.id))
  return [...new Set(initialSelected)].filter((id): id is SetupServiceId => valid.has(id))
}
