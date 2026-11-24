/**
 * Hard limits on what a profile may store (contract §3). They are checked on the raw input,
 * BEFORE the preferences schema normalizes it, because normalizing resets or drops what it does
 * not accept and a limit must never be applied that way: over the limit means refused.
 */
import { ValidationError } from 'payload'

import { MAX_FILTER_CLAUSES } from './filterSchema'

export const MAX_SAVED_VIEWS = 50

/** A profile was refused because it holds too many saved views, or a saved view has too many filter conditions. */
export class ViewLimitError extends ValidationError {
  readonly code: 'too-many-views' | 'too-many-clauses'
  constructor(code: 'too-many-views' | 'too-many-clauses', message: string) {
    super({ collection: 'profiles', errors: [{ path: 'preferences.fileBrowser.savedViews', message }] })
    this.code = code
    this.message = message
  }
}

/**
 * Throws ViewLimitError when `preferences.fileBrowser.savedViews` has more than 50 views, or any
 * view's filter has more than 20 conditions. Anything else (unknown shapes, missing parts) is left
 * for the preferences schema to deal with.
 */
export function assertViewLimits(preferences: unknown): void {
  const views = (preferences as { fileBrowser?: { savedViews?: unknown } } | null)?.fileBrowser?.savedViews
  if (!Array.isArray(views)) return
  if (views.length > MAX_SAVED_VIEWS) {
    throw new ViewLimitError('too-many-views', `A profile can keep at most ${MAX_SAVED_VIEWS} saved views (this one has ${views.length}).`)
  }
  for (const v of views) {
    const clauses = (v as { filters?: { clauses?: unknown } } | null)?.filters?.clauses
    if (Array.isArray(clauses) && clauses.length > MAX_FILTER_CLAUSES) {
      throw new ViewLimitError('too-many-clauses', `A filter can have at most ${MAX_FILTER_CLAUSES} conditions (a saved view has ${clauses.length}).`)
    }
  }
}
