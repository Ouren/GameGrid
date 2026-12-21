/**
 * Domain service for the opt-in Local Publish Vault.
 * Zero `node:fs` imports; delegates all filesystem I/O to `src/storage/publishVault.ts` and
 * `localAdapter`.
 */
import type { Payload } from 'payload'

import { isCodeFile } from '../lib/codeFiles'
import { localAdapter } from '../storage'
import { assertRelPath } from '../storage/paths'
import {
  getPublishVaultEntry,
  getPublishVaultStats,
  listPublishVaultEntries,
  MAX_VAULT_SINGLE_FILE_BYTES,
  prunePublishVault,
  readPublishVaultConfig,
  readVaultBlob,
  restoreVaultCopy,
  captureVaultBlob,
  writePublishVaultConfig,
  type PublishVaultConfig,
  type PublishVaultRecord,
  type PublishVaultStats,
  type RestoreVaultResult,
} from '../storage/publishVault'
import { toStorageSource } from './folderSources'

export type { PublishVaultConfig, PublishVaultRecord, PublishVaultStats, RestoreVaultResult }
export {
  getPublishVaultEntry,
  getPublishVaultStats,
  listPublishVaultEntries,
  prunePublishVault,
  readPublishVaultConfig,
  readVaultBlob,
  writePublishVaultConfig,
}

export interface VaultStatusItem {
  archived: boolean
  sizeBytes: number
  capturedAt: string
}

/**
 * Best-effort snapshot capture immediately after a publish succeeds.
 * Returns silently when the vault is disabled, the file is code, or the file exceeds the cap.
 */
export async function capturePublishSnapshotIfEnabled(
  payload: Payload,
  input: { publishId: string | number; versionId: string | number; fileId: string | number; checksumAtPublish?: string | null },
  opts?: { userDataDir?: string },
): Promise<{ captured: boolean; reason?: string }> {
  try {
    const config = readPublishVaultConfig(opts?.userDataDir)
    if (!config.enabled) return { captured: false, reason: 'disabled' }

    const file = await payload.findByID({ collection: 'files', id: input.fileId, depth: 0 }).catch(() => null)
    if (!file || file.status !== 'present' || file.class === 'code') return { captured: false, reason: 'ineligible' }
    if (isCodeFile(String(file.name ?? ''))) return { captured: false, reason: 'code-file' }

    const maxBytes = Math.min(config.maxBytes, MAX_VAULT_SINGLE_FILE_BYTES)
    if (Number(file.size ?? 0) > maxBytes) return { captured: false, reason: 'too-large' }

    const sourceDoc = await payload
      .findByID({ collection: 'folder-sources', id: Number(file.sourceId), depth: 0 })
      .catch(() => null)
    if (!sourceDoc) return { captured: false, reason: 'missing-source' }

    const root = await localAdapter.mount(toStorageSource(sourceDoc))
    let bytes: Uint8Array
    try {
      bytes = await root.readBytes(assertRelPath(String(file.relPath).replace(/\\/g, '/')), maxBytes)
    } finally {
      await root.unmount()
    }

    const res = captureVaultBlob(
      {
        publishId: String(input.publishId),
        versionId: String(input.versionId),
        fileId: String(file.id),
        sourceId: String(file.sourceId),
        relPath: String(file.relPath),
        fileName: String(file.name),
        sha256: input.checksumAtPublish ?? undefined,
        bytes,
      },
      opts?.userDataDir,
    )
    return { captured: res.captured, ...(res.reason ? { reason: res.reason } : {}) }
  } catch {
    return { captured: false, reason: 'error' }
  }
}

/** Restores an archived publish as a brand-new sibling copy inside its folder source. */
export async function restorePublishToCopy(
  payload: Payload,
  publishId: string,
  opts?: { userDataDir?: string },
): Promise<RestoreVaultResult> {
  const entry = getPublishVaultEntry(publishId, opts?.userDataDir)
  if (!entry) return { ok: false, error: 'Snapshot not found in Publish Vault.' }
  const sourceDoc = await payload
    .findByID({ collection: 'folder-sources', id: Number(entry.sourceId), depth: 0 })
    .catch(() => null)
  if (!sourceDoc) return { ok: false, error: 'Original folder source is no longer configured.' }
  return restoreVaultCopy(toStorageSource(sourceDoc), publishId, opts)
}

/** Lookup map of archived status keyed by publish ID. */
export function getVaultStatusForPublishes(
  publishIds: readonly (string | number)[],
  userDataDir?: string,
): Record<string, VaultStatusItem> {
  const wanted = new Set(publishIds.map(String))
  const out: Record<string, VaultStatusItem> = {}
  for (const e of listPublishVaultEntries(userDataDir)) {
    if (wanted.has(e.publishId)) {
      out[e.publishId] = { archived: true, sizeBytes: e.sizeBytes, capturedAt: e.capturedAt }
    }
  }
  return out
}
