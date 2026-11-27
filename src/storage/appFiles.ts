/** Files that ship with the app itself: never the user's folders. */
import fs from 'node:fs'

/** The first of these paths that exists, if any. */
export const firstExisting = (paths: readonly string[]): string | undefined => paths.find((p) => fs.existsSync(p))
