/**
 * Unified, pure, React-free Facts Block module (`src/model/facts`).
 * Owns the `FactsBlock` data shape, shared untrusted-text sanitization, all 8 engine formatters,
 * and `deriveEnginePathHint` so `File Inspection`, UI renderers, and non-UI callers cross one seam.
 */
import type { EnginePathHint } from '@/lib/enginePaths'

import { alembicFacts } from './alembicFacts'
import { audioMiddlewareFacts } from './audioMiddlewareFacts'
import { bbmodelFacts } from './bbmodelFacts'
import { blenderFacts, type GenericFactsView } from './blenderFacts'
import { gamemakerFacts } from './gamemakerFacts'
import { godotFacts } from './godotFacts'
import { ldtkFacts } from './ldtkFacts'
import { localizationFacts } from './localizationFacts'
import { productionImageFacts } from './productionImageFacts'
import { quakeFacts } from './quakeFacts'
import { cleanFactString, cleanFactText, FACT_CONTROL_RE, FACT_MAX_TEXT } from './sanitize'
import { spineFacts } from './spineFacts'
import { tiledFacts } from './tiledFacts'
import type { FactsBlock, FactsRow, FactsSection, FactsSubtitle } from './types'
import { unityFacts } from './unityFacts'
import { unrealFacts, unrealSubtypeAndKind } from './unrealFacts'
import { usdFacts } from './usdFacts'
import { voxFacts } from './voxFacts'

export type { FactsBlock, FactsRow, FactsSection, FactsSubtitle, GenericFactsView }
export {
  audioMiddlewareFacts,
  bbmodelFacts,
  blenderFacts,
  cleanFactString,
  cleanFactText,
  FACT_CONTROL_RE,
  FACT_MAX_TEXT,
  gamemakerFacts,
  godotFacts,
  ldtkFacts,
  productionImageFacts,
  quakeFacts,
  spineFacts,
  tiledFacts,
  unityFacts,
  unrealFacts,
  unrealSubtypeAndKind,
  usdFacts,
  voxFacts,
}

function fromGeneric(testId: string, view: GenericFactsView): FactsBlock {
  return {
    testId,
    title: view.title,
    rows: view.rows,
    ...(view.listHeading && view.items.length
      ? { list: { heading: view.listHeading, items: view.items, scrollable: true } }
      : {}),
    warnings: view.warnings,
  }
}

/**
 * Formats any stored analyzer metadata record into a browser-safe `FactsBlock`, or returns `null`
 * when the analyzer either has no structured card view or produced unrecognised data.
 */
export function formatFactsBlock(
  analyzer: string,
  data: unknown,
  ctx: { relPath?: string } = {},
): FactsBlock | null {
  const q = quakeFacts(analyzer, data)
  if (q) {
    return {
      testId: 'quake-facts',
      title: q.title,
      rows: q.rows,
      notes: q.notes,
      warnings: q.warnings,
      warningsHeading: 'Warnings',
    }
  }

  const g = godotFacts(analyzer, data)
  if (g) {
    return {
      testId: 'godot-facts',
      title: g.title,
      rows: g.rows,
      ...(g.subList ? { subTable: { heading: g.subList.heading, rows: g.subList.items } } : {}),
      ...(g.nodeTypes.length
        ? { list: { heading: 'Most common node types', ariaLabel: 'Node types', items: g.nodeTypes, scrollable: false } }
        : {}),
      warnings: g.warnings,
    }
  }

  const gm = gamemakerFacts(analyzer, data, ctx.relPath ?? '')
  if (gm) return gm

  const ue = unrealFacts(analyzer, data)
  if (ue) return fromGeneric('unreal-facts', ue)

  const un = unityFacts(analyzer, data)
  if (un) return fromGeneric('unity-facts', un)

  const bl = blenderFacts(analyzer, data)
  if (bl) return fromGeneric('blender-facts', bl)

  const usd = usdFacts(analyzer, data)
  if (usd) return fromGeneric('usd-facts', usd)

  const mw = audioMiddlewareFacts(analyzer, data)
  if (mw) return fromGeneric('audio-middleware-facts', mw)

  const abc = alembicFacts(analyzer, data)
  if (abc) return fromGeneric('alembic-facts', abc)

  const loc = localizationFacts(analyzer, data)
  if (loc) return fromGeneric('localization-facts', loc)

  const vox = voxFacts(analyzer, data)
  if (vox) return fromGeneric('vox-facts', vox)

  const bb = bbmodelFacts(analyzer, data)
  if (bb) return fromGeneric('bbmodel-facts', bb)

  const prodImg = productionImageFacts(analyzer, data)
  if (prodImg) {
    const id = prodImg.title.startsWith('Aseprite') ? 'aseprite-facts' : 'psd-facts'
    return fromGeneric(id, prodImg)
  }

  const tiled = tiledFacts(analyzer, data)
  if (tiled) return fromGeneric('tiled-facts', tiled)

  const ldtk = ldtkFacts(analyzer, data)
  if (ldtk) return fromGeneric('ldtk-facts', ldtk)

  const spine = spineFacts(analyzer, data)
  if (spine) return fromGeneric('spine-facts', spine)

  return null
}

/** Derives the engine reveal/copy-path hint consistently across File Detail and Split Inspector. */
export function deriveEnginePathHint(
  metaMap: ReadonlyMap<string, Record<string, unknown>>,
  opts: { hasGodotImport?: boolean; hasUnityMeta?: boolean; hasGameMakerView?: boolean } = {},
): EnginePathHint | null {
  if (opts.hasGodotImport || metaMap.has('godot') || metaMap.has('godot-shader') || metaMap.has('godot-sidecar')) {
    return 'godot'
  }
  if (opts.hasUnityMeta || metaMap.has('unity') || metaMap.has('unity-meta') || metaMap.has('unity-project')) {
    return 'unity'
  }
  if (metaMap.has('unreal')) return 'unreal'
  if (opts.hasGameMakerView || metaMap.has('gamemaker')) return 'gamemaker'
  return null
}
