import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AgentError,
  createAgentLoopScheduler,
  createRuntime,
  openAgentLoopThread,
  prepareOutputDirectory,
  prepareOutputStaging,
} from '@kite-ai/agent';
import { acquireArtifactAccess } from '@kite-ai/agent/artifact-access';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { verifyDocumentHelper, verifyDocumentNodeLauncher } from '@kite-ai/agent/documents';
import { createWorkingInputFiles } from '@kite-ai/agent/files';
import {
  bundledOfficeCliAsset,
  enableWindowsShellDiagnostics,
  recoverShellScratch,
  shellSupervisorAsset,
  windowsGuardStatus,
  windowsShellAssets,
  withBundledRipgrep,
} from '@kite-ai/agent/jobs/shell';
import {
  McpStdioPortError,
  mcpRegistryLocalLauncherAsset,
  mcpStdioGuardianAsset,
} from '@kite-ai/agent/mcp';
import { managedPluginMcpServerId } from '@kite-ai/agent/mcp-entry';
import { nodeFfiAsset } from '@kite-ai/agent/native-ffi';
import {
  createDesktopStartupWorktreeWorker,
  desktopStartupWorktreeHostAvailable,
} from '@kite-ai/agent/permissions/shell';
import { developmentWorkspaceLoader, electronFrameworks } from '@kite-ai/agent/platform-runtime';
import { type ProfileSelection, selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { bundledOfficeSkillDirectory } from '@kite-ai/agent/skills';
import {
  createSqliteConversationReaders,
  openSqliteStore,
  publishWithIdleSqliteStore,
  publishWithVerifiedSqliteStore,
} from '@kite-ai/agent/sqlite';
import type { DesktopShellPreference } from '@kite-ai/agent/storage';
import { readSessionLogs } from '@kite-ai/agent/storage';
import { createAgentPluginStore } from './agent-plugin-store';
import {
  type ConfigureProcessHost,
  isDesktopPairedStartup,
  type PrivateStartup,
  privateStartupSchema,
} from './bootstrap';
import { macComputerAccess } from './computer-access';
import { createDefaultProcessConfiguration, type ShellConfigurationOptions } from './configuration';
import { desktopModelHost } from './desktop-model-host';
import { createModelWorkerPool } from './desktop-model-pool';
import { desktopReplyPreviews } from './desktop-reply-preview';
import { desktopRuntime } from './desktop-runtime';
import { createDesktopShellEnvironments } from './desktop-shell';
import { createDesktopStartupWorktreeCoordinator } from './desktop-startup-worktree-coordinator';
import { desktopToolPaths } from './desktop-tool-paths';
import { createDesktopWorktreeSettings } from './desktop-worktree-settings';
import { desktopHistoryOptions } from './evaluation-profile';
import { startService } from './index';
import type { McpEnvironmentReader } from './mcp-launch-configuration';
import { windowsRuntimePinCloseUnknown } from './native-runtime-assets';
import { createOutputPreviews } from './output-previews';
import {
  createRegistryRuntime,
  type RegistryLauncherAssets,
  type RegistryRuntime,
} from './registry-python-runtime';
import {
  readRegistryRuntimeAssets,
  runtimeProtectionRoots,
  verifyRuntimeProtection,
} from './runtime-protection';
import { encodeServiceStartupDiagnostic } from './startup-diagnostic';
import { measureServiceStartup } from './startup-timing';
import { initializeSystemSkills } from './system-skills';
import {
  createProfileTraceRuntime,
  type ProfileTraceRuntime,
  selectTraceRuntimeAssetPaths,
  TraceRuntimeCleanupError,
} from './trace-runtime';
import { createTrajectorySource } from './trajectory';
import { userConfigurationPath } from './user-configuration-path';
import {
  accountPaths,
  desktopAccountEnvironment,
  desktopGitSearchPath,
  withWindowsProfile,
} from './windows-desktop-paths';
import {
  borrowWindowsPairedArtifact,
  retainWindowsPairedArtifact,
} from './windows-paired-artifact';

type ProcessResources = {
  runtime?: ReturnType<typeof createRuntime>;
  store?: Awaited<ReturnType<typeof openSqliteStore>>;
  artifacts?: ReturnType<typeof createArtifactStore>;
  workspaceSerialLocks?: ReturnType<typeof createWorkspaceSerialLocks>;
  runtimeAssetAccess?: { release(): void };
  trace?: ProfileTraceRuntime;
};

/** Trusted process marker; errors and retained owners must never become HTTP diagnostics. */
export class ProcessServiceCleanupError extends Error {
  readonly code = 'process_service_cleanup_unconfirmed';
  readonly phase: 'runtime_assembly' | 'http_assembly';

  constructor(
    phase: ProcessServiceCleanupError['phase'],
    originalError: unknown,
    cleanupError: unknown,
    resources: ProcessResources,
  ) {
    super('process_service_cleanup_unconfirmed', {
      cause: Object.freeze({
        originalError,
        cleanupError,
        resources: Object.freeze({ ...resources }),
      }),
    });
    this.name = 'ProcessServiceCleanupError';
    this.phase = phase;
  }

  toJSON() {
    return { code: this.code, phase: this.phase };
  }
}

export interface ProcessServiceOptions {
  /** Genuine same-process owner only; never accepted from private startup JSON. */
  windowsArtifact?: ReturnType<typeof retainWindowsPairedArtifact>;
  configure?: ConfigureProcessHost;
  /** Concrete host ports; never accepted from startup JSON, workspace configuration or HTTP. */
  mcpSources?: NonNullable<Parameters<typeof createDefaultProcessConfiguration>[0]['mcpSources']>;
  credentialBackend?: NonNullable<
    Parameters<typeof createDefaultProcessConfiguration>[0]['credentialBackend']
  >;
  /** Explicit embedded-host/fixture port. Private startup JSON cannot supply runtime paths. */
  registryRuntime?: {
    assets: RegistryLauncherAssets;
    environment?: McpEnvironmentReader;
    fetch?: typeof fetch;
    applicationLauncher?: string;
  };
  /** Trusted composition only; unavailable to startup JSON, configuration and HTTP callers. */
  decorateConfiguration?: (
    configuration: Awaited<ReturnType<ConfigureProcessHost>>,
  ) =>
    | Awaited<ReturnType<ConfigureProcessHost>>
    | Promise<Awaited<ReturnType<ConfigureProcessHost>>>;
  /** Trusted observer identity; never read from startup/configuration JSON. */
  subjectId?: string;
  beforeResourceClose?: () => Promise<void>;
  desktopWorkerEntrypoint?: URL;
  desktopEventWorkerEntrypoint?: URL;
  warmContextProjection?: () => void;
  onChildReader?: () => void;
  desktopReadHost?: ReturnType<typeof import('@kite-ai/agent/sqlite').createDesktopReadHost>;
}

/** Standard development hosts share one service module and protect both actual entries. */
function defaultRuntimeAssets(entrypoint: string | undefined): string[] {
  if (!entrypoint || !isAbsolute(entrypoint)) return [];
  const module = fileURLToPath(import.meta.url);
  const suffix = module.endsWith('.ts') ? '.ts' : '.js';
  const entries = ['main', 'daemon-main'].map((name) => join(dirname(module), name + suffix));
  if (!entries.includes(entrypoint)) return [entrypoint];
  for (const path of entries) {
    if (!existsSync(path)) return [entrypoint];
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || realpathSync(path) !== path) return [entrypoint];
  }
  return entries;
}

/** One selected profile, Runtime and HTTP listener; the caller owns process liveness. */
export async function assembleProcessService(
  input: PrivateStartup,
  options: ProcessServiceOptions = {},
): Promise<Awaited<ReturnType<typeof startService>>> {
  const startup = privateStartupSchema.parse(input);
  const configure = options.configure;
  const subjectId = options.subjectId ?? 'local-user';
  if (typeof subjectId !== 'string' || !subjectId || subjectId.length > 256)
    throw new AgentError('invalid_subject');
  const hostContext = Object.freeze({ subjectId });
  const beforeResourceClose = options.beforeResourceClose;
  const entrypoint = process.argv[1];
  const selected = selectProfile({
    dataRoot: startup.profile.dataRoot,
    profile: startup.profile.profile,
  });
  if (
    selected.dataRoot !== startup.profile.dataRoot ||
    selected.profileAccessKey !== startup.profile.profileAccessKey
  )
    throw new Error('profile_identity_mismatch');
  let runtimeAssetAccess: { release(): void } | undefined;
  let runtimeAssets = startup.runtimeProtection
    ? []
    : [
        ...defaultRuntimeAssets(entrypoint),
        ...[options.desktopWorkerEntrypoint, options.desktopEventWorkerEntrypoint]
          .filter((workerEntry): workerEntry is URL => workerEntry?.protocol === 'file:')
          .map((workerEntry) => fileURLToPath(workerEntry)),
        ...Object.values(selectTraceRuntimeAssetPaths()),
      ];
  if (startup.runtimeProtection && process.platform === 'win32') {
    try {
      const actual = {
        entrypoint: entrypoint ?? '',
        executable: process.execPath,
        buildId: startup.buildId,
      };
      const access = options.windowsArtifact
        ? borrowWindowsPairedArtifact(options.windowsArtifact, startup.runtimeProtection, actual)
        : retainWindowsPairedArtifact(startup.runtimeProtection, actual);
      runtimeAssetAccess = access;
      runtimeAssets = [...runtimeProtectionRoots(startup.runtimeProtection)];
    } catch (error) {
      if (
        windowsRuntimePinCloseUnknown(error) ||
        (error instanceof Error && error.message === 'paired_artifact_close_unknown')
      )
        throw new ProcessServiceCleanupError('runtime_assembly', error, error, {
          runtimeAssetAccess,
        });
      throw error;
    }
  } else if (startup.runtimeProtection) {
    const leases: ReturnType<typeof acquireArtifactAccess>[] = [];
    runtimeAssetAccess = {
      release() {
        for (;;) {
          const lease = leases.at(-1);
          if (!lease) return;
          lease.release();
          leases.pop();
        }
      },
    };
    try {
      for (const root of runtimeProtectionRoots(startup.runtimeProtection))
        leases.push(acquireArtifactAccess({ root: realpathSync(root), mode: 'shared' }));
      runtimeAssets = [
        ...verifyRuntimeProtection(startup.runtimeProtection, {
          entrypoint: entrypoint ?? '',
          executable: process.execPath,
          buildId: startup.buildId,
        }),
      ];
    } catch (error) {
      if (windowsRuntimePinCloseUnknown(error))
        throw new ProcessServiceCleanupError('runtime_assembly', error, error, {
          runtimeAssetAccess,
        });
      try {
        runtimeAssetAccess.release();
      } catch (cleanupError) {
        throw new ProcessServiceCleanupError('runtime_assembly', error, cleanupError, {
          runtimeAssetAccess,
        });
      }
      throw error;
    }
  }
  let configuration: Awaited<ReturnType<ConfigureProcessHost>>;
  let registryRuntime: RegistryRuntime | undefined;
  let store: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  let desktopShell: ReturnType<typeof createDesktopShellEnvironments> | undefined;
  let shell: Awaited<ReturnType<typeof packagedShellAssets>>;
  const windowsDesktop =
    !configure && startup.windowsDesktop && process.platform === 'win32' && process.arch === 'x64';
  try {
    // Capture the user's sandbox switch before serving any session or tool.
    if (process.platform === 'win32' && !configure) await windowsGuardStatus();
    const registryAssets =
      options.registryRuntime?.assets ??
      (startup.runtimeProtection && isDesktopPairedStartup(startup)
        ? readRegistryRuntimeAssets(startup.runtimeProtection, selected.profilePath)
        : undefined);
    if (registryAssets)
      registryRuntime = createRegistryRuntime(
        selected.profilePath,
        registryAssets,
        options.registryRuntime?.environment,
        {
          fetch: options.registryRuntime?.fetch,
          applicationLauncher:
            options.registryRuntime?.applicationLauncher ?? packagedRegistryLauncher(),
        },
      );
    const deadline = windowsDesktop ? AbortSignal.timeout(2500) : undefined;
    const account = windowsDesktop ? accountPaths() : undefined;
    const macosTools =
      process.platform === 'darwin' && process.versions.electron && isDesktopPairedStartup(startup)
        ? { aliases: new Map<string, string>(), conflicts: [] }
        : undefined;
    shell = configure
      ? undefined
      : await measureServiceStartup('shell_runtime', () =>
          packagedShellAssets(
            selected,
            windowsDesktop ||
              startup.runtimeProtection?.kind === 'native.candidate' ||
              startup.desktopBrowser !== undefined
              ? 'auto'
              : 'git-bash',
            macosTools,
            account,
            deadline,
          ),
        );
    if (windowsDesktop) {
      const baseline = shell;
      shell = await withWindowsProfile(baseline, undefined, deadline, account);
      desktopShell = createDesktopShellEnvironments(async (backend) => {
        const signal = AbortSignal.timeout(2500);
        const currentAccount = accountPaths();
        return withWindowsProfile(
          await packagedShellAssets(selected, backend, undefined, currentAccount, signal, baseline),
          undefined,
          signal,
          currentAccount,
        );
      });
    }
    configuration = await measureServiceStartup('configuration', async () => {
      const configured = configure
        ? await configure(startup, hostContext)
        : createDefaultProcessConfiguration({
            ordinaryHostTools: true,
            macosTools,
            systemSkills: await initializeSystemSkills(
              dirname(userConfigurationPath(homedir())),
              startup.buildId,
            ),
            computerAccess:
              process.platform === 'darwin' && isDesktopPairedStartup(startup)
                ? () => macComputerAccess(shell?.env.KITE_AGENT_DESKTOP)
                : undefined,
            allowedToolCapabilities:
              shell?.host?.desktopCli && windowsDesktop
                ? ['computer.execute', 'shell.execute']
                : shell?.env.KITE_AGENT_DESKTOP
                  ? ['shell.execute']
                  : [],
            profile: selected,
            observerSubjectId: subjectId,
            hostConfiguration: startup.hostConfiguration,
            desktopBrowser: startup.desktopBrowser,
            desktopVisuals: isDesktopPairedStartup(startup),
            mcpSources: { ...packagedMcpSourceAssets(), ...options.mcpSources },
            ...(options.credentialBackend ? { credentialBackend: options.credentialBackend } : {}),
            runtimeAssets,
            registryRuntime,
            shell,
            ...(desktopShell
              ? {
                  shellForSession(rootSessionId: string) {
                    if (!store) throw new AgentError('desktop_shell_state_unavailable');
                    return desktopShell!.forSession(store, rootSessionId);
                  },
                }
              : {}),
          });
      return options.decorateConfiguration
        ? await options.decorateConfiguration(configured)
        : configured;
    });
  } catch (error) {
    try {
      runtimeAssetAccess?.release();
    } catch (cleanupError) {
      throw new ProcessServiceCleanupError('runtime_assembly', error, cleanupError, {
        runtimeAssetAccess,
      });
    }
    throw error;
  }
  const {
    configurationManagement,
    webSearchTest,
    permissionManagement,
    diagnosticSource,
    readyPluginMcp,
    skillCatalogue,
    userMcpManagement,
    googleWorkspace,
    registryMcpCredential,
    registryPackageConfiguration,
    registryPython,
    reserveManagedMcpPublication,
    pluginCatalogue,
    pluginAuthorization,
    bindWorkspaceSerialLocks,
    ...runtimeConfiguration
  } = configuration;
  const loopScheduler =
    process.platform === 'win32' && !process.versions.bun && isDesktopPairedStartup(startup)
      ? createAgentLoopScheduler()
      : undefined;
  const modelPool =
    options.desktopWorkerEntrypoint &&
    process.platform === 'win32' &&
    !process.versions.bun &&
    isDesktopPairedStartup(startup)
      ? createModelWorkerPool(options.desktopWorkerEntrypoint)
      : undefined;
  const replyPreviews = isDesktopPairedStartup(startup) ? desktopReplyPreviews() : undefined;
  let runtime: ReturnType<typeof createRuntime> | undefined;
  let startupWorktree: ReturnType<typeof createDesktopStartupWorktreeCoordinator> | undefined;
  let scratchRecovery: Promise<unknown> | undefined;
  let closeShellDiagnostics: (() => void) | undefined;
  const compactDesktopHistory =
    startup.runtimeProtection?.kind === 'native.candidate' && isDesktopPairedStartup(startup);
  let artifacts: ReturnType<typeof createArtifactStore> | undefined;
  let workspaceSerialLocks: ReturnType<typeof createWorkspaceSerialLocks> | undefined;
  let trace: ProfileTraceRuntime | undefined;
  try {
    store = await measureServiceStartup('store', () =>
      openSqliteStore({
        dataRoot: selected.dataRoot,
        profile: selected.profile,
        ...desktopHistoryOptions(compactDesktopHistory, selected.dataRoot),
      }),
    );
  } catch {
    // Safe diagnostic HTTP survives Store failure; no replacement empty Store.
    process.stderr.write(`${JSON.stringify({ code: 'data_unavailable' })}\n`);
    process.stderr.write(
      encodeServiceStartupDiagnostic({ code: 'data_unavailable', stage: 'opening_store' }),
    );
  }
  if (store) {
    try {
      await measureServiceStartup('runtime', () => {
        try {
          artifacts = createArtifactStore({
            profile: selected,
            store,
            compactModelBodies: compactDesktopHistory,
            runFileWorkers: isDesktopPairedStartup(startup) && process.platform === 'win32',
          });
        } catch (error) {
          if (!(error instanceof AgentError) || error.code !== 'artifact_platform_unsupported')
            throw error;
          process.stderr.write(`${JSON.stringify({ code: 'artifact_platform_unsupported' })}\n`);
        }
        if (!runtimeConfiguration.workspaceSerialLocks)
          workspaceSerialLocks = createWorkspaceSerialLocks(selected);
        bindWorkspaceSerialLocks?.(
          (runtimeConfiguration.workspaceSerialLocks ?? workspaceSerialLocks)!,
        );
        runtime = createRuntime({
          ...runtimeConfiguration,
          workspaceSerialLocks: runtimeConfiguration.workspaceSerialLocks ?? workspaceSerialLocks,
          artifacts,
          workingInputFiles: createWorkingInputFiles({
            protectedPaths: [selected.profilePath, selected.coordinationPath, ...runtimeAssets],
          }),
          outputCollections: runtimeConfiguration.outputCollections ?? {
            prepare: (context, identity) => prepareOutputDirectory(runtime!, context, identity),
          },
          store,
          ...(isDesktopPairedStartup(startup)
            ? {
                openReplyPreview: replyPreviews?.open,
                warmContextProjection: options.warmContextProjection,
                openRunLoop: loopScheduler
                  ? () => {
                      options.warmContextProjection?.();
                      return loopScheduler.open();
                    }
                  : openAgentLoopThread,
                deferTurnContext: process.platform === 'win32',
                ...(modelPool ? { openModelStream: desktopModelHost(modelPool, store!) } : {}),
                conversationReads: createSqliteConversationReaders(
                  store!,
                  {
                    dataRoot: selected.dataRoot,
                    profile: selected.profile,
                  },
                  process.platform === 'win32' && !process.versions.bun
                    ? options.onChildReader
                    : undefined,
                  undefined,
                  options.desktopReadHost,
                ),
              }
            : {}),
          instanceId: startup.instanceId,
          permissions: configuration.permissions ?? {
            async authorize() {
              return { allowed: false, revision: 'unconfigured' };
            },
          },
        });
      });
    } catch (error) {
      try {
        await workspaceSerialLocks?.close();
        await artifacts?.close();
        await store.close();
        runtimeAssetAccess?.release();
      } catch (cleanupError) {
        throw new ProcessServiceCleanupError('runtime_assembly', error, cleanupError, {
          store,
          artifacts,
          workspaceSerialLocks,
          runtimeAssetAccess,
        });
      }
      throw error;
    }
  }
  const trajectory = store
    ? createTrajectorySource(
        store,
        runtime ? (input) => runtime!.readTrajectoryEvidence(input) : undefined,
      )
    : undefined;
  try {
    if (trajectory) {
      try {
        trace = createProfileTraceRuntime({
          profile: selected,
          source: trajectory,
          subjectId,
          ...(options.credentialBackend ? { credentialBackend: options.credentialBackend } : {}),
        });
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'trace_unavailable')
          throw error;
        process.stderr.write(`${JSON.stringify({ code: 'trace_unavailable' })}\n`);
      }
    }
    const desktopPair = runtime && isDesktopPairedStartup(startup);
    const permissions = permissionManagement?.(runtime);
    const desktopShellSettings = runtime && store && desktopShell?.settings(store);
    const desktopWorktreeSettings =
      desktopPair && store && permissions && desktopStartupWorktreeHostAvailable(shell)
        ? createDesktopWorktreeSettings(store, [
            selected.profilePath,
            selected.coordinationPath,
            ...runtimeAssets,
            ...shell!.host!.protectedRoots,
          ])
        : undefined;
    if (desktopWorktreeSettings && runtime && permissions) {
      const qualifiedShell = shell!;
      startupWorktree = createDesktopStartupWorktreeCoordinator({
        runtime,
        subjectId,
        controlDirectory: selected.coordinationPath,
        permissions,
        shellSelection: desktopShellSettings ? desktopShellSettings.selection : undefined,
        readCustomRoot: desktopWorktreeSettings.readCustomRoot,
        worker: (input) =>
          createDesktopStartupWorktreeWorker({ ...input, options: qualifiedShell }),
      });
    }
    const userMcpOwner = userMcpManagement?.(runtime);
    const marketplaceStore = desktopPair ? createAgentPluginStore(selected.profilePath) : undefined;
    const service = await measureServiceStartup('http', () =>
      startService({
        subjectId,
        runtime,
        replyPreviews,
        desktopPaired: !!desktopPair,
        inlineEditor: desktopPair ? configuration.inlineEditor : undefined,
        outputPreviews: runtime
          ? createOutputPreviews(runtime, selected.profilePath, subjectId)
          : undefined,
        beforeResourceClose: async () => {
          await Promise.all([modelPool?.close(), loopScheduler?.close()]);
          await scratchRecovery;
          await startupWorktree?.close();
          await registryRuntime?.close();
          await trace?.close();
          registryRuntime?.releasePreparedAssets();
          await beforeResourceClose?.();
          await workspaceSerialLocks?.close();
        },
        afterResourceClose: async () => {
          closeShellDiagnostics?.();
          runtimeAssetAccess?.release();
        },
        configurationManagement: configurationManagement?.(runtime),
        webSearchTest: runtime ? webSearchTest?.(runtime) : undefined,
        permissionManagement: permissions,
        startupWorktree: startupWorktree?.port,
        desktopWorktreeSettings,
        diagnosticSource,
        readyPluginMcp,
        skillCatalogue,
        ...(desktopPair ? { userSkillEnablement: skillCatalogue?.setUserEnabled } : {}),
        userMcpManagement: userMcpOwner,
        googleWorkspace:
          desktopPair && runtime && userMcpOwner
            ? googleWorkspace?.(runtime, userMcpOwner)
            : undefined,
        ...(desktopPair
          ? {
              registryMcpCredential,
              registryPackageConfiguration,
              registryPython,
              pluginCatalogue,
              pluginAuthorization,
            }
          : {}),
        ...(marketplaceStore
          ? {
              async marketplacePublication({ expectedStoreId, ...publication }, signal) {
                if ((await runtime!.getMetadata()).storeId !== expectedStoreId)
                  throw new AgentError('store_identity_mismatch');
                signal.throwIfAborted();
                const enablement =
                  publication.kind === 'disable' || publication.kind === 'component';
                const removal = publication.kind === 'remove';
                const publish =
                  enablement || removal
                    ? marketplaceStore.prepareMarketplaceWithdrawal(publication)
                    : await marketplaceStore.prepareMarketplacePublicationAsync(
                        publication,
                        signal,
                      );
                const profile = { dataRoot: selected.dataRoot, profile: selected.profile };
                let reservation:
                  | ReturnType<NonNullable<typeof reserveManagedMcpPublication>>
                  | undefined;
                let attempted = false;
                let published = false;
                const retirePrevious = async () => {
                  if (!reservation) return;
                  const code = enablement
                    ? 'plugin_disabled_connection_unconfirmed'
                    : removal
                      ? 'plugin_change_connection_unconfirmed'
                      : 'plugin_update_previous_connection_unconfirmed';
                  const result = await reservation
                    .retire(({ executionId }) => runtime!.getExecution(executionId), signal)
                    .catch((cause) => {
                      throw new AgentError(code, undefined, false, { cause });
                    });
                  if (result !== 'ended') throw new AgentError(code);
                };
                const write = () => {
                  publish(() => {
                    attempted = true;
                  });
                  published = true;
                  return undefined;
                };
                try {
                  if (removal) {
                    const removeScope = { expectedStoreId, signal, waitForWriter: true } as const;
                    await publishWithVerifiedSqliteStore(profile, removeScope, () => {
                      if (publish.readPublication() !== 'unchanged')
                        throw new AgentError('plugin_update_changed');
                      reservation = reserveManagedMcpPublication?.({
                        storeId: expectedStoreId,
                        pluginId: publication.pluginId,
                        matchesCurrent: publish.matchesCurrentSource,
                        removal: true,
                      });
                      return undefined;
                    });
                    // The target can hold its package directory. Stop it outside the writer
                    // and keep the admission fence until the exact installation is withdrawn.
                    await retirePrevious();
                    await publishWithVerifiedSqliteStore(profile, removeScope, write);
                  } else if (enablement) {
                    const targetServerId =
                      publication.kind === 'disable'
                        ? undefined
                        : publication.component === 'mcp' && !publication.enabled
                          ? managedPluginMcpServerId(publication.pluginId, publication.name)
                          : null;
                    await publishWithVerifiedSqliteStore(
                      profile,
                      { expectedStoreId, signal },
                      () => {
                        if (targetServerId !== null)
                          reservation = reserveManagedMcpPublication?.({
                            storeId: expectedStoreId,
                            pluginId: publication.pluginId,
                            targetServerId,
                            matchesCurrent: publish.matchesCurrentSource,
                            withdrawActive: true,
                          });
                        return write();
                      },
                    );
                  } else {
                    await publishWithIdleSqliteStore(
                      profile,
                      {
                        expectedStoreId,
                        signal,
                        ...(reserveManagedMcpPublication
                          ? {
                              readIdleMcpCarriers() {
                                reservation = reserveManagedMcpPublication({
                                  storeId: expectedStoreId,
                                  pluginId: publication.pluginId,
                                  matchesCurrent: publish.matchesCurrentSource,
                                });
                                return reservation.carriers;
                              },
                            }
                          : {}),
                      },
                      write,
                    );
                  }
                } catch (error) {
                  if (!removal && reservation) {
                    const result = published
                      ? 'published'
                      : attempted
                        ? publish.readPublication()
                        : 'unchanged';
                    if (result === 'unchanged') reservation.release();
                    else if (result === 'published') await retirePrevious();
                  }
                  throw error;
                } finally {
                  if (removal) reservation?.release();
                }
                if (!removal) await retirePrevious();
                await pluginAuthorization?.connections.reconcile(publication.pluginId);
              },
            }
          : {}),
        ...(desktopShellSettings ? { desktopShell: desktopShellSettings } : {}),
        sessionLogs: store
          ? (query, observer) => readSessionLogs(store!, query, observer)
          : undefined,
        trajectory,
        traceHost: trace?.host,
        buildId: startup.buildId,
        instanceId: startup.instanceId,
        token: startup.token,
        capabilities: startup.capabilities,
        profile: {
          dataRoot: selected.dataRoot,
          name: selected.profile,
          accessKey: selected.profileAccessKey,
        },
      }),
    );
    if (isDesktopPairedStartup(startup)) runtime?.startDesktopRecovery(subjectId);
    startupWorktree?.start();
    if (store && runtime) {
      const currentStore = store;
      scratchRecovery = recoverShellScratch(selected.coordinationPath, (id) =>
        currentStore.getExecution(id),
      ).catch(() => {
        process.stderr.write('shell_scratch_recovery_deferred\n');
      });
    }
    const windows = shell?.windows;
    // Start the other backend without delaying readiness. A failed probe can retry on demand.
    if (desktopShell && shell) void desktopShell.warm(shell).catch(() => {});
    if (desktopPair && windows)
      closeShellDiagnostics = enableWindowsShellDiagnostics(windows.stateRoot);
    return service;
  } catch (error) {
    try {
      await trace?.close();
      await startupWorktree?.close();
      await runtime?.close();
      await Promise.all([modelPool?.close(), loopScheduler?.close()]);
      await workspaceSerialLocks?.close();
      runtimeAssetAccess?.release();
    } catch (cleanupError) {
      throw new ProcessServiceCleanupError('http_assembly', error, cleanupError, {
        runtime,
        store,
        artifacts,
        workspaceSerialLocks,
        runtimeAssetAccess,
        trace,
      });
    }
    if (error instanceof TraceRuntimeCleanupError)
      throw new ProcessServiceCleanupError('http_assembly', error, error, {
        runtime,
        store,
        artifacts,
        workspaceSerialLocks,
        runtimeAssetAccess,
        trace,
      });
    throw error;
  }
}

/** Process assembly selects only this built package's finite assets; no .ts fallback. */
function packagedMcpSourceAssets() {
  try {
    return {
      stdio: {
        guardianPath: mcpStdioGuardianAsset(),
        bunExecutable: process.execPath,
      },
    };
  } catch (error) {
    if (!(error instanceof McpStdioPortError) || error.code !== 'mcp_stdio_asset_unavailable')
      throw error;
    return {};
  }
}

function packagedRegistryLauncher() {
  try {
    return mcpRegistryLocalLauncherAsset();
  } catch (error) {
    if (!(error instanceof McpStdioPortError) || error.code !== 'mcp_stdio_asset_unavailable')
      throw error;
    return undefined;
  }
}

// Finder does not normally inherit the terminal's extended search path.
// Keep the caller's selected tools first. Never source a user's shell scripts.
function macosSearchPath(inherited: string | undefined) {
  const dirs = new Set((inherited ?? '').split(':').filter(Boolean));
  // Finder can omit installer registrations used by path_helper. Read data
  // only, without sourcing shell init files or evaluating generated code.
  const files = ['/etc/paths'];
  try {
    for (const entry of readdirSync('/etc/paths.d').sort()) files.push(join('/etc/paths.d', entry));
  } catch {
    /* Optional on managed machines. */
  }
  for (const file of files) {
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.uid !== 0 || stat.mode & 0o022 || stat.size > 65536) continue;
      for (const entry of readFileSync(file, 'utf8').split(/\r?\n/)) {
        if (isAbsolute(entry) && !entry.includes(':') && !entry.includes('\0') && existsSync(entry))
          dirs.add(entry);
      }
    } catch {
      /* An unavailable registration cannot disable the host Shell. */
    }
  }
  const home = homedir();
  for (const path of [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/opt/local/bin',
    join(home, '.local/bin'),
    join(home, '.bun/bin'),
    join(home, '.cargo/bin'),
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ]) {
    if (existsSync(path)) dirs.add(path);
  }
  return [...dirs].join(':');
}

async function packagedShellAssets(
  profile: ProfileSelection,
  preference: DesktopShellPreference,
  macosTools?: import('./macos-tool-directories').MacToolDiscovery,
  account?: Record<string, string>,
  deadline?: AbortSignal,
  initial?: ShellConfigurationOptions,
): Promise<ShellConfigurationOptions | undefined> {
  if (!['darwin', 'win32'].includes(process.platform)) return;
  const macosGui = !!macosTools;
  const ownedKeys = new Set([
    'KITE_WORKSPACE_DIR',
    'KITE_SCRATCH_DIR',
    'KITE_OUTPUT_DIR',
    'KITE_DOCUMENTS_BUN',
    'KITE_DOCUMENTS_HELPER',
    'KITE_DOCUMENTS_NODE',
    'KITE_DOCUMENTS_NODE_SHA256',
    'KITE_OFFICE_SKILLS_DIR',
    'KITE_OFFICE_CLI',
    'KITE_AGENT_DESKTOP',
    'ELECTRON_RUN_AS_NODE',
  ]);
  const parentEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === 'string' && !ownedKeys.has(entry[0].toUpperCase()),
    ),
  );
  const windowsDesktop = !!account;
  const inherited = windowsDesktop
    ? desktopAccountEnvironment(
        parentEnv,
        Object.fromEntries(
          Object.entries(account).filter(([key]) => !ownedKeys.has(key.toUpperCase())),
        ),
      )
    : parentEnv;
  let supervisorPath: string;
  let windows: Awaited<ReturnType<typeof windowsShellAssets>> | undefined;
  try {
    if (process.platform === 'win32')
      windows = await windowsShellAssets(
        join(profile.profilePath, 'windows-sandbox'),
        preference,
        deadline ? await desktopGitSearchPath(inherited.PATH ?? '', deadline) : undefined,
      );
    supervisorPath = windows?.runner ?? shellSupervisorAsset();
  } catch (error) {
    if (
      !(error instanceof Error) ||
      ![
        'shell_supervisor_asset_unavailable',
        'windows_shell_asset_unavailable',
        'windows_git_bash_unavailable',
        'windows_powershell_unavailable',
        'windows_powershell7_unavailable',
      ].includes(error.message)
    )
      throw error;
    return;
  }
  // Retain verified helpers, but rebuild PATH from the process and this
  // discovery's account snapshot. A removed registration must not linger.
  if (windows && initial) {
    const helpers = Object.fromEntries(
      Object.entries(initial.env).filter(([key]) => ownedKeys.has(key.toUpperCase())),
    );
    return {
      ...initial,
      env: { ...withBundledRipgrep(inherited).env, ...helpers },
      configurationId:
        windows.windows.kind === 'powershell'
          ? 'default.windows-powershell'
          : 'default.windows-host-shell-v1',
      supervisorPath,
      shellExecutable: windows.shell,
      windows: windows.windows,
    };
  }
  const helper = await verifyDocumentHelper().catch(() => undefined);
  const documentRuntime = process.versions.electron
    ? await verifyDocumentNodeLauncher().catch(() => undefined)
    : process.execPath;
  const officeSkills = bundledOfficeSkillDirectory();
  const officeCli = bundledOfficeCliAsset();
  const desktopAssets = desktopRuntime();
  const frameworks = electronFrameworks(process.execPath);
  // Standalone macOS helpers load the add-on from their own Service generation.
  // The development workspace loader would resolve a different node_modules copy.
  const helperFfi = frameworks
    ? developmentWorkspaceLoader
      ? join(dirname(fileURLToPath(developmentWorkspaceLoader)), 'assets/ffi/koffi.node')
      : nodeFfiAsset()
    : undefined;
  if (macosGui && !windows) {
    try {
      const discovered = await desktopToolPaths(
        homedir(),
        userInfo().shell ?? '',
        inherited.PATH ?? '',
        inherited,
        macosTools,
      );
      for (const [key, value] of Object.entries(discovered))
        if (key === 'PATH' || !Object.hasOwn(inherited, key)) inherited[key] = value;
    } catch {
      // Optional desktop discovery must not prevent a Service from starting.
    }
  }
  const ripgrep = withBundledRipgrep(inherited);
  const env = {
    ...ripgrep.env,
    ...(!windows ? { PATH: macosSearchPath(ripgrep.env.PATH) } : {}),
    ...(helper && documentRuntime
      ? {
          KITE_DOCUMENTS_BUN: documentRuntime,
          KITE_DOCUMENTS_HELPER: helper,
          ...(process.versions.electron ? { KITE_DOCUMENTS_NODE: process.execPath } : {}),
        }
      : {}),
    ...(officeSkills ? { KITE_OFFICE_SKILLS_DIR: officeSkills } : {}),
    ...(officeCli ? { KITE_OFFICE_CLI: officeCli } : {}),
    ...(!windows && desktopAssets?.desktopCli
      ? { KITE_AGENT_DESKTOP: desktopAssets.desktopCli }
      : {}),
  };
  // Only this default host knows the provenance of the bundled runtime.
  // Deployment-specific restrictions stay in the separate host lists.
  const runtimeRoots = [
    ...(frameworks ? [frameworks] : []),
    ...(officeCli ? [dirname(officeCli)] : []),
    ...(desktopAssets ? [desktopAssets.root] : []),
    ...(helper ? [dirname(helper)] : []),
    ...(officeSkills ? [officeSkills] : []),
  ];
  return {
    platform: process.platform as 'darwin' | 'win32',
    configurationId: windows
      ? windows.windows.kind === 'powershell'
        ? 'default.windows-powershell'
        : 'default.windows-host-shell-v1'
      : 'default.macos-host-shell-v1',
    env,
    supervisorPath,
    bunExecutable: process.execPath,
    shellExecutable: windows?.shell ?? '/bin/sh',
    ...(windows ? { windows: windows.windows } : {}),
    host: {
      controlBase: profile.coordinationPath,
      ...(macosGui ? { macosGui: true as const } : {}),
      ...((macosGui || windowsDesktop) && desktopAssets?.desktopCli
        ? {
            desktopCli: desktopAssets.desktopCli,
            ...(windowsDesktop
              ? {
                  desktopCliDigest: desktopAssets.desktopCliDigest,
                  desktopDisclosureDigest: desktopAssets.desktopDisclosureDigest,
                }
              : {}),
          }
        : {}),
      temporaryRoot: prepareOutputStaging(join(profile.coordinationPath, 'shell-staging')),
      trustedExecutables: [],
      protectedRoots: [],
      readonlyAssets: [],
      runtimeReadOnlyRoots: windows ? runtimeRoots : [],
      ...(!windows
        ? { bundledRuntime: { assets: helperFfi ? [helperFfi] : [], roots: runtimeRoots } }
        : {}),
    },
  };
}
