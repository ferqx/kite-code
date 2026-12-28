import {
  createMacosHostShellJob,
  createShellJob,
  createWindowsShellJob,
} from '@kite-ai/agent/jobs/shell';
import type { MacosHostPaths } from '../jobs/host-preparation';
import type { DocumentPublication } from '../jobs/output-collection';
import type { WindowsShellOptions } from '../jobs/windows-shell';
import type { FileSelection } from '../permissions/direct-process';
import type { ShellAsset } from '../permissions/shell-assets';
import type { ShellConfigurationOptions } from '../permissions/shell-options';
import { defaultShellScope } from '../permissions/workspace-shell-read';
import type { ShellAccess } from '../shell-access';
import { hostFilesystemScope, type workerExecutionScopes } from './authority';
import { bindShellEnvironment } from './toolchain';

interface BackendBinding {
  options: ShellConfigurationOptions;
  jobOptions: Omit<Parameters<typeof createShellJob>[0], 'trustedWorkerLaunch'> & {
    supervisorPath: string;
    shellExecutable: string;
    scratch?: ShellConfigurationOptions['scratch'];
    trustedWorkerLaunch: (
      command: string,
    ) => ReturnType<NonNullable<Parameters<typeof createShellJob>[0]['trustedWorkerLaunch']>>;
  };
  supervisor: ShellAsset;
  bun: ShellAsset;
  searchAsset: ShellAsset;
  git?: ShellAsset;
  supervisorStamp?: string;
  nativeWorker?: WindowsShellOptions['nativeWorktreePowerShell'];
  native?: Parameters<typeof createWindowsShellJob>[2];
  configuredStagedRuntime?: Parameters<typeof createWindowsShellJob>[3];
  executionScope: ReturnType<typeof workerExecutionScopes>['executionScope'];
  readOnlyWindowsJobs: ReadonlyMap<
    string,
    ReturnType<NonNullable<WindowsShellOptions['readOnlyLaunch']>>
  >;
  managedWrites: ReadonlyMap<string, ReturnType<NonNullable<MacosHostPaths['managedWrites']>>>;
  signal?: AbortSignal;
}

interface BackendRequest {
  directory?: string;
  jobSignal?: AbortSignal;
  omitDesktop?: boolean;
  worktreeRoots?: MacosHostPaths['worktreeRoots'];
  checkout?: MacosHostPaths['checkout'];
  inspection?: MacosHostPaths['inspection'];
  checkoutMarkers?: MacosHostPaths['checkoutMarkers'];
  slotProof?: string;
  scratchOnly?: boolean;
  sessionReader?: {
    KITE_DOCUMENTS_BUN: string;
    KITE_DOCUMENTS_HELPER: string;
    KITE_DOCUMENTS_NODE?: string;
  };
  publicationTarget?: string;
  document?: DocumentPublication;
  workspaceReadOnly?: boolean;
  testView?: boolean | FileSelection;
  publicNetworkOnly?: boolean;
  access?: ShellAccess;
  accessParents?: MacosHostPaths['accessParents'];
}
export function createBackendFactory(binding: BackendBinding) {
  const {
    options,
    jobOptions,
    supervisor,
    bun,
    searchAsset,
    git,
    supervisorStamp,
    nativeWorker,
    native,
    configuredStagedRuntime,
    executionScope,
    readOnlyWindowsJobs,
    managedWrites,
    signal,
  } = binding;
  const { host } = options;
  const { cwd } = jobOptions;
  const environment = bindShellEnvironment(options, cwd, !!jobOptions.scratch, bun.digest);
  return async ({
    directory = cwd,
    jobSignal,
    omitDesktop = false,
    worktreeRoots,
    slotProof,
    checkout,
    inspection,
    checkoutMarkers,
    scratchOnly = false,
    sessionReader,
    publicationTarget,
    document,
    workspaceReadOnly = false,
    testView = false,
    publicNetworkOnly = false,
    access,
    accessParents,
  }: BackendRequest = {}) => {
    const env = environment(
      omitDesktop,
      scratchOnly || workspaceReadOnly || !!testView || publicNetworkOnly,
      publicationTarget,
    );
    if (scratchOnly && sessionReader) Object.assign(env, sessionReader);
    const launchOptions = {
      ...jobOptions,
      ...(document && jobOptions.outputCollection
        ? {
            outputCollection: {
              prepare: (context, identity, command) =>
                jobOptions.outputCollection!.prepare(context, identity, command, document),
            } satisfies NonNullable<ShellConfigurationOptions['outputCollection']>,
          }
        : {}),
      env,
      trustedWorkerLaunch: (command: string) => {
        const worker = jobOptions.trustedWorkerLaunch?.(command);
        return worker && slotProof
          ? { ...worker, env: { ...worker.env, KITE_WORKTREE_SLOT: slotProof } }
          : worker;
      },
    };
    return options.platform === 'win32' && options.windows && host
      ? await createWindowsShellJob(
          {
            ...launchOptions,
            ...options.windows,
            ...(native
              ? {
                  expectedNativeRuntimeIdentity: native.identity,
                  nativeWorktreePowerShell: nativeWorker,
                }
              : {}),
            cwd: directory,
            workspaceRoot: cwd,
            worktreeRoots,
            controlBase: host.controlBase,
            expectedSupervisorDigest: supervisor.digest,
            expectedSupervisorStamp: supervisorStamp,
            expectedRipgrep: searchAsset,
            expectedGit: git,
            readOnlyLaunch: (context) => readOnlyWindowsJobs.get(context.executionId),
            executionScope: (context) => {
              const read = readOnlyWindowsJobs.get(context.executionId);
              const scope = executionScope(context, !!read?.queryWorker);
              return defaultShellScope(scope) && read
                ? { filesystem: 'read_only', network: 'none' }
                : scope;
            },
          },
          jobSignal && signal ? AbortSignal.any([signal, jobSignal]) : (jobSignal ?? signal),
          native,
          configuredStagedRuntime,
        )
      : host
        ? createMacosHostShellJob({
            ...launchOptions,
            cwd: directory,
            ...host,
            ...(omitDesktop ? { desktopCli: undefined } : {}),
            workspaceRoot: inspection ? directory : cwd,
            inspection,
            scratchOnly,
            workspaceReadOnly,
            isolatedTest: testView === true,
            operands: typeof testView === 'object' ? testView : undefined,
            publicNetworkOnly,
            access,
            accessParents,
            publicationTarget,
            worktreeRoots,
            checkout,
            checkoutMarkers,
            managedWrites: (context) => managedWrites.get(context.executionId),
            filesystemScope: hostFilesystemScope,
            executionScope,
          })
        : createShellJob({ ...launchOptions, cwd: directory });
  };
}
