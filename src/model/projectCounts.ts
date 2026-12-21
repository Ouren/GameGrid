/**
 * Counts of records belonging to a project, shared between `src/model/entityLifecycle.ts`
 * and UI formatting (`src/components/app/projectView.ts`).
 */
export interface ProjectCounts {
  assets: number
  versions: number
  folders: number
  tasks: number
  milestones: number
  labels: number
  /** A GitHub connection (0 or 1). */
  connections: number
  /** Tags that belong to this project. */
  tags: number
}

export const NO_COUNTS: ProjectCounts = {
  assets: 0,
  versions: 0,
  folders: 0,
  tasks: 0,
  milestones: 0,
  labels: 0,
  connections: 0,
  tags: 0,
}
