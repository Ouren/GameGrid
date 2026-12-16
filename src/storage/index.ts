// Public surface of the storage layer. Code outside src/storage imports from here only.
// toAbs is deliberately not exported: OS paths stay inside the adapter.
export type {
  FileStat, FolderSource, ListOptions, MountedRoot, OsKey, RelPath, StorageAdapter, WatchEvent, WatchEventType, WatchHandle, WatchOptions,
} from './types'
export { updateProjectSetting } from './projectSettings'
export type { SettingUpdater } from './projectSettings'
export { classify } from './classify'
export type { Classification, FileClass } from './classify'
export { buildIgnoreMatcher, DEFAULT_IGNORE, loadIgnoreMatcher } from './ignore'
export type { IgnoreMatcher } from './ignore'
export { assertRelPath, currentOs, identityKey, InvalidRelPathError, NoMappingError, OutsideRootError, windowsNameIssues } from './paths'
export {
  CodeFileRefusedError,
  DEFAULT_MAX_READ_BYTES,
  FileTooLargeError,
  localAdapter,
  NotAFileError,
  RootUnavailableError,
} from './local'
export {
  CodeFileExcludedError,
  createFileAccess,
  FileNotFoundError,
  OffLimitsRefError,
  resolveRef,
} from './fileAccess'
export type { FileAccess, FileDoc } from './fileAccess'
export { createCacheStore, InvalidCacheKeyError } from './cacheStore'
export type { CacheStore } from './cacheStore'
export { gitFs, LEDGER_BRANCH, LEDGER_REF } from './gitFs'
export type { GitFs } from './gitFs'
export type { WorktreeLink, WorktreeRefusal } from './types'
export { APP_DATA_MESSAGE, rootHoldsAppData } from './appData'
