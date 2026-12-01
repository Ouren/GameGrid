// Worker-thread entry for main's content check on a GitHub write (src/desktop/githubContent.ts):
// one request in, one answer out. Pure CPU: no file access, no network. Main ends it past its time
// limit (src/desktop/githubContentCheck.ts). Bundled by scripts/build-electron.mjs.
import { parentPort } from 'node:worker_threads'

import { checkContent } from '../../desktop/githubContent'
import type { WriteRequest } from '../../github/writeOps'

parentPort?.once('message', (request: WriteRequest) => parentPort?.postMessage(checkContent(request)))
