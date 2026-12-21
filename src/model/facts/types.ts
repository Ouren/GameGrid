/**
 * Shared, React-free data shape for structured engine and asset Facts Blocks.
 * Consumed by `src/model/fileInspection.ts`, `src/components/app/FactsCard.tsx`,
 * and any future non-UI caller (such as the Local Agent Interface or CLI).
 */
export interface FactsRow {
  label: string
  value: string
  /** Optional validated hex color swatch displayed beside the value (only #rrggbb). */
  swatch?: string
}

export interface FactsSubtitle {
  /** Short lead-in text rendered before the breadcrumb segments. */
  prefix: string
  /** Untrusted path/folder segments separated visually by a chevron. */
  breadcrumbs: string[]
  testId?: string
}

export interface FactsSection {
  heading: string
  ariaLabel?: string
  items: string[]
  scrollable?: boolean
  /** Optional truncation message displayed beneath the section list. */
  more?: string
  testId?: string
}

export interface FactsBlock {
  testId: string
  title: string
  subtitle?: FactsSubtitle
  rows: FactsRow[]
  subTable?: { heading: string; rows: FactsRow[] }
  list?: { heading: string; ariaLabel?: string; items: string[]; scrollable?: boolean }
  sections?: FactsSection[]
  notes?: string[]
  warnings: string[]
  warningsHeading?: string
}
