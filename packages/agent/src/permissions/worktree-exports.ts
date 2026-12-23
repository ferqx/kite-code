export {
  inspectWorktreeSource,
  linkedGitWrites,
  parseWorktreeRootRequest,
  sameWorktreeRepositoryAnchor,
} from '../tools/git-worktree/execution-root';
export { worktreeCreateGitArguments } from '../tools/git-worktree/git';
export {
  identity as worktreePathIdentity,
  releaseRecordedWorktreeLock,
  removeOwnedEmptyWorktreeDirectory,
  sameIdentity as sameWorktreePathIdentity,
} from '../tools/git-worktree/paths';
export {
  digest as worktreeDigest,
  type GitWorktreeInput,
  parseGitWorktreeInput,
  resolveDefaultWorktreeTarget,
  resolveToolWorktreeTarget,
  validateFrame as validateWorktreeFrame,
  validatePlan as validateWorktreePlan,
  type WorktreeFrame,
  type WorktreePlan,
  worktreeContainerRoot,
} from '../tools/git-worktree/protocol';
export {
  disposeStartupWorktreeGate,
  fenceStartupWorktreeGate,
  initializeStartupWorktreeGate,
  isDesktopStartupWorktreeRoot,
  readStartupWorktreeGitProgress,
  requestStartupWorktreeStop,
  type StartupWorktreeCleanup,
  type StartupWorktreeGate,
  type StartupWorktreeGitResults,
  startupWorktreeGitOutputLimit,
  tryAcquireStartupWorktreeLease,
  verifyStartupWorktreePrivateDirectory,
} from '../tools/git-worktree/startup-gate';
export {
  captureTemporaryWorktreeRoots,
  inspectTemporaryWorktreeTarget,
} from './worktree-path-policy';
