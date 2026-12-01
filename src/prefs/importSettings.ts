/**
 * Reading pasted settings text (Settings, "Export and import"). Importing replaces every preference, and
 * `parsePrefs` answers anything it cannot use with the defaults. So text that is not a settings document
 * is refused here, before it can reset them. Pure module, like the schema.
 */
import { MAX_PREFS_BYTES, parsePrefs, prefsSchema } from './schema'
import type { Prefs } from './schema'

export const MAX_IMPORT_CHARS = 200_000

export type SettingsImport = { ok: true; prefs: Prefs } | { ok: false; reason: string }

const refuse = (reason: string): SettingsImport => ({ ok: false, reason })
const NOT_SETTINGS = 'This is not GameGrid settings. Paste the text from "Settings as JSON".'

export function readSettingsImport(text: string): SettingsImport {
  if (text.length > MAX_IMPORT_CHARS) return refuse(`The text is too long (${MAX_IMPORT_CHARS.toLocaleString('en-US')} characters at most).`)
  let value: unknown
  try {
    value = JSON.parse(text.trim())
  } catch {
    return refuse('The text is not valid JSON. It may be cut off or incomplete.')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return refuse(NOT_SETTINGS)
  // `version` alone says nothing: other kinds of JSON have it too.
  const known = Object.keys(prefsSchema.shape).filter((k) => k !== 'version')
  if (!known.some((k) => Object.hasOwn(value, k))) return refuse(NOT_SETTINGS)
  const prefs = parsePrefs(value)
  // More than the profile can store would apply now and be lost at the next launch.
  if (JSON.stringify(prefs).length > MAX_PREFS_BYTES) return refuse('These settings are too large to be saved (64 KB at most).')
  return { ok: true, prefs }
}
