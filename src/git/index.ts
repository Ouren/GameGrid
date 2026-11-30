// Public surface of src/git. Local, read-only git via isomorphic-git; the fs comes from src/storage.
export { detectRepos, locateGit } from './repo'
export { explicitRefs, GitReadError, readRefs, readRepo } from './scan'
export { fileIdsForPaths, linkCommitsToVersions, linkGithubRepo, parseGithubRemote, syncRepo, syncSource } from './sync'
export type { SyncResult, VersionCommitLink } from './sync'
export type { GitFsHandle, GitLimits, RepoLocation, RepoSnapshot, ScannedCommit } from './types'
export { DEFAULT_GIT_LIMITS, GIT_JOB_TIMEOUT_MS, MAX_REFS } from './types'
export { gitHandle } from './handle'
export { syncSourceDoc } from './runtime'
