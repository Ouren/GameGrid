/**
 * True inside a Web Worker. Do NOT use `typeof window` for this: Next replaces it at build time in
 * client code, workers included, so the usual guard takes the browser branch inside a worker and then
 * throws on first use (observed in the packaged app, Quake step 0). Neither test below is rewritten.
 */
export function isWorkerScope(scope: object = globalThis): boolean {
  return 'WorkerGlobalScope' in scope && !('document' in scope)
}
