/**
 * How a face is drawn (docs/engines/quake.md §2.7): decided from the texture name first, then from the
 * owning entity's classname. Names are compared ignoring case. Both are untrusted text.
 */
import { SURFACE, type Surface } from './geometryTypes'

const TOOL_NAMES: ReadonlySet<string> = new Set(['clip', 'skip', 'trigger', 'hint', 'hintskip', 'origin'])
const MOVERS: ReadonlySet<string> = new Set([
  'func_door',
  'func_door_secret',
  'func_plat',
  'func_button',
  'func_train',
  'func_rotating',
])

/** The class the texture name alone decides, or undefined when the entity decides. */
export function textureSurface(textureName: string): Surface | undefined {
  const name = textureName.toLowerCase()
  const last = name.slice(name.lastIndexOf('/') + 1)
  // The length test keeps very long untrusted strings from being hashed.
  if (isTool(name) || isTool(last)) return SURFACE.tool
  if (name === '__tb_empty') return SURFACE.untextured
  if (name.startsWith('*') || name.startsWith('!')) return SURFACE.liquid
  if (name.startsWith('sky')) return SURFACE.sky
  if (name.startsWith('{') || last.startsWith('{')) return SURFACE.cutout
  return undefined
}

function isTool(name: string): boolean {
  return name.length <= 8 && TOOL_NAMES.has(name)
}

/** The class a brush of this entity has when its texture does not decide. */
export function entitySurface(classname: string | undefined): Surface {
  if (classname === undefined) return SURFACE.normal
  const name = classname.toLowerCase()
  if (name.startsWith('trigger_')) return SURFACE.trigger
  // 16 is longer than every mover name.
  return name.length <= 16 && MOVERS.has(name) ? SURFACE.moving : SURFACE.normal
}

export function surfaceFor(textureName: string, classname: string | undefined): Surface {
  return textureSurface(textureName) ?? entitySurface(classname)
}
