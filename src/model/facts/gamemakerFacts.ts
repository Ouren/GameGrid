/**
 * Adapts stored `gamemaker` analysis into a unified, sanitized `FactsBlock`.
 * Uses `describeGameMakerView` directly (pure, zero index queries).
 */
import { describeGameMakerView } from '../gamemakerView'
import { cleanFactString } from './sanitize'
import type { FactsBlock } from './types'

// A Map: the resource type is text from the .yy, and a plain object would answer "__proto__" or "constructor".
const GM_KIND_TITLE = new Map<string, string>([
  ['sprite', 'GameMaker sprite'],
  ['object', 'GameMaker object'],
  ['room', 'GameMaker room'],
  ['project', 'GameMaker project'],
  ['tileset', 'GameMaker tileset'],
  ['sound', 'GameMaker sound'],
  ['font', 'GameMaker font'],
  ['path', 'GameMaker path'],
  ['animcurve', 'GameMaker animation curve'],
  ['sequence', 'GameMaker sequence'],
  ['particles', 'GameMaker particle system'],
  ['shader', 'GameMaker shader'],
  ['timeline', 'GameMaker timeline'],
  ['script', 'GameMaker script'],
  ['note', 'GameMaker note'],
  ['extension', 'GameMaker extension'],
])

export function gamemakerFacts(analyzer: string, data: unknown, relPath = ''): FactsBlock | null {
  if (analyzer !== 'gamemaker') return null
  const view = describeGameMakerView(relPath, data)
  if (!view) return null
  const title = GM_KIND_TITLE.get(view.resourceType) ?? 'GameMaker resource'
  const breadcrumbs = view.folder
    ? view.folder
        .split('/')
        .map((seg) => cleanFactString(seg))
        .filter(Boolean)
    : []

  return {
    testId: 'gm-card',
    title,
    ...(breadcrumbs.length
      ? {
          subtitle: {
            prefix: 'In the IDE folder',
            breadcrumbs,
            testId: 'gm-folder',
          },
        }
      : {}),
    rows: view.facts.map((r) => ({
      label: cleanFactString(r.label),
      value: cleanFactString(r.value),
    })),
    ...(view.sections.length
      ? {
          sections: view.sections.map((s) => ({
            heading: cleanFactString(s.heading),
            ariaLabel: cleanFactString(s.heading),
            items: (s.items ?? []).map((it) => cleanFactString(it)).filter(Boolean),
            scrollable: true,
            ...(s.more ? { more: cleanFactString(s.more) } : {}),
            testId: 'gm-section',
          })),
        }
      : {}),
    notes: view.notes.map((n) => cleanFactString(n)).filter(Boolean),
    warnings: [],
  }
}
