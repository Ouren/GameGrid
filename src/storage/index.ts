// Public surface of the storage layer. Code outside src/storage imports from here only.
// toAbs is deliberately not exported: OS paths stay inside the adapter.
export type { FileStat, FolderSource, ListOptions, MountedRoot, OsKey, RelPath, StorageAdapter } from './types'
export { assertRelPath, currentOs, identityKey, InvalidRelPathError, NoMappingError, OutsideRootError, windowsNameIssues } from './paths'
export {
  CodeFileRefusedError,
  DEFAULT_MAX_READ_BYTES,
  FileTooLargeError,
  localAdapter,
  NotAFileError,
  RootUnavailableError,
} from './local'
