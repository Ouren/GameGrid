/**
 * The clip names Godot gave a model's animations, read from the text of its `.glb.import` file. Godot can
 * save each imported clip to its own `.anim` resource and records where under
 * `_subresources` > `animations` > `<clip>` > `save_to_file/fallback_path`; the resource's file name is the
 * name the project uses for the clip ("grunt_melee_swing" for a clip the file calls "Take 001|BaseLayer").
 * Only text is read: no `.anim` or `.res` is opened. The input is untrusted and bounded.
 */

export const MAX_IMPORT_BYTES = 1024 * 1024
const MAX_CLIPS = 64
const MAX_NAME = 64

/** The clip names in the file, mapped to the name Godot saved them under. Clips saved nowhere are left out. */
export function glbImportClipNames(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (text.length > MAX_IMPORT_BYTES) return out
  let inAnimations = false
  let clip: string | null = null
  let enabled = false
  let path = ''
  const close = () => {
    if (clip !== null && enabled && path) {
      const stem = path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '').slice(0, MAX_NAME)
      if (stem && Object.keys(out).length < MAX_CLIPS) out[clip.slice(0, 200)] = stem
    }
    clip = null
    enabled = false
    path = ''
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!inAnimations) {
      if (line === '"animations": {') inAnimations = true
      continue
    }
    if (clip === null) {
      const open = /^("(?:[^"\\]|\\.)*"): \{$/.exec(line)
      if (open) {
        try {
          clip = JSON.parse(open[1]) as string
        } catch {
          clip = null
        }
        enabled = false
        path = ''
      } else if (line.startsWith('}')) {
        break // the end of "animations"
      }
      continue
    }
    if (line.startsWith('}')) {
      close()
    } else if (line.startsWith('"save_to_file/enabled":')) {
      enabled = /true/.test(line)
    } else if (line.startsWith('"save_to_file/fallback_path":')) {
      const m = /^"save_to_file\/fallback_path": ("(?:[^"\\]|\\.)*")/.exec(line)
      try {
        path = m ? (JSON.parse(m[1]) as string) : ''
      } catch {
        path = ''
      }
    }
  }
  return out
}
