/** Reads the app's own THIRD_PARTY_NOTICES.txt (check:fs-boundary). The name is fixed; the caller gives only the folder. */
import fs from 'node:fs/promises'
import path from 'node:path'

export const readAppNotices = (dir: string): Promise<string> =>
  fs.readFile(path.join(/*turbopackIgnore: true*/ dir, 'THIRD_PARTY_NOTICES.txt'), 'utf8')
