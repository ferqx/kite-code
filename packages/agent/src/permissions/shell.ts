import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createShellExtension } from '@kite-ai/agent/shell';
import { ExecutionRuntime } from '../execution-runtime';
import {
  acceptedScopeLeaves,
  hostExecutionScope,
  verifyShellDigest,
  verifyShellRisk,
  workerExecutionScopes,
} from '../execution-runtime/authority';
import { createBackendFactory, requireWindowsSandbox } from '../execution-runtime/backends';
import { detectCapabilities } from '../execution-runtime/capabilities';
import { captureRecoveryInputs, verifyUnchangedWorkspace } from '../execution-runtime/grants';
import { processNetwork } from '../execution-runtime/network-scope';
import { readSeatbeltEvents } from '../execution-runtime/seatbelt-events';
import type { AuthorizationRequest, Extension } from '../extensions';
import { JobStartError } from '../extensions';
import { windowsSandboxEnabled } from '../files-native-binding';
import {
  desktopProof,
  desktopRiskMaterial,
  desktopTarget,
  graphicalJob,
} from '../jobs/desktop-application';
import { type DesktopPreview, DesktopPreviewJobs } from '../jobs/desktop-preview';
import { bundledOfficeCliBinding } from '../jobs/officecli-runtime';
import { bundledRipgrepPath, verifyRipgrepDigest } from '../jobs/ripgrep';
import { creationParents } from '../jobs/shell-access';
import { startCode } from '../jobs/shell-start';
import { previewPlanner, type ScriptEngine, startPreview } from '../jobs/static-preview';
import { captureWindowsGitBashRuntime, windowsGitProgram } from '../jobs/windows-git-bash';
import {
  isDiscoveredWindowsPowerShell,
  powerShellLaunchIdentities,
} from '../jobs/windows-powershell';
import { runnerStamp, windowsShellSearchPath, windowsUserLocale } from '../jobs/windows-shell';
import { windowsShellDiagnostic } from '../jobs/windows-shell-diagnostics';
import type { WorkingEnvironment } from '../model-context';
import { windowsEnvironmentPath } from '../platform/runtime';
import { compatibleAccessSchema } from '../shell-access';
import { computerJobAppSchema, parseShellCommandInput, permissionsSchema } from '../shell-input';
import { AgentError } from '../storage/types';
import { createComputerTool } from '../tools/computer';
import { computerActionCapability, computerActionJob } from '../tools/computer-review';
import type { GitWorktreeHost } from '../tools/git-worktree';
import { parseWorktreeRootRequest } from '../tools/git-worktree/execution-root';
import { removalScope } from '../tools/git-worktree/paths';
import {
  buildPowerShellWorkerCommand,
  digest,
  parseGitWorktreeRequest,
  parseWorkerCommand,
} from '../tools/git-worktree/protocol';
import * as winComputer from '../tools/windows-computer';
import { shellToolCapability as describe } from './capabilities';
import {
  confinedConsole,
  consoleScope,
  directPlanner,
  publicConsole,
  startDirectJob,
} from './direct-process';
import { createDocumentDelivery } from './document-delivery';
import type { CapabilityDescription, PermissionPolicySnapshot } from './index';
import { macosGitCandidates } from './macos-git';
import { managedWorktreeWrites } from './managed-worktree';
import { type OfficeCliReadLaunch, planBundledOfficeRead } from './office-cli-read';
import { powerShellScopeDenial } from './powershell-command-policy';
import {
  assertShellConfiguration,
  asset,
  inspectShellAssets,
  prepareNativeGitBash,
  type ShellAsset,
  shellDispatchAssets,
  verifyShellDispatchAssets,
} from './shell-assets';
import { createShellCommandPolicy } from './shell-command-policy';
import { literalPrefixArgv, prefixProgramIdentity } from './shell-file-evidence';
import { offlineGitPush, shellRiskFacts } from './shell-hazards';
import {
  automaticProject,
  commandRequest,
  desktopChecks,
  isolatedProject,
  managedEffects,
  managedShell,
  shellCommandKind,
  shellToolIds,
  unsupportedAccess,
  worktreeCommandDigest,
} from './shell-invocation';
import type { ShellConfigurationOptions } from './shell-options';
import { shellExplorationPresentation } from './shell-presentation';
import {
  shellReviewDirectory,
  shellReviewWithDirectory,
  verifyShellReviewDirectory,
} from './shell-review-worktree';
import { createShellRiskPreparer } from './shell-risk-facts';
import { readOnlySearchCommand } from './shell-search';
import { branchQuery, localGitConfiguration } from './shell-workspace-grant';
import {
  type CheckoutLaunch,
  checkoutInspection,
  checkoutWriteCandidate,
  externalCheckout,
  linkedCheckoutCommand,
  observeCheckoutCreation,
  type ShellCreationLookup,
} from './shell-worktree';
import { temporaryShellScope } from './temporary-shell';
import { windowsReadSequence } from './windows-read-pair';
import { createReadPlanner, defaultShellScope, type ReadLaunch } from './workspace-shell-read';
import { hashShellObject, worktreeAssets } from './worktree-shell-assets';

export { hostExecutionScope, hostFilesystemScope } from '../execution-runtime/authority';
export { inspectShellAssets } from './shell-assets';
export { shellToolIds } from './shell-invocation';
export type { ShellConfigurationOptions } from './shell-options';

export * from './worktree-exports';
export {
  createDesktopStartupWorktreeWorker,
  type DesktopStartupWorktreeWorker,
  desktopStartupWorktreeHostAvailable,
} from './worktree-shell-assets';

export async function createShellConfiguration(input: {
  automaticShellReview?: boolean;
  reviewComputer?: boolean;
  bundledScript?: Parameters<typeof createShellRiskPreparer>[0]['bundledScript'];
  desktopPreview?: DesktopPreview;
  scriptEngine?: ScriptEngine;
  projectPublication?: import('../jobs/host-preparation').MacosHostPaths['projectPublication'];
  selectedInputs?: import('../jobs/host-preparation').MacosHostPaths['selectedInputs'];
  resourceRoot?: string;
  desktopVisual?: import('../tools/computer-vision').DesktopVisual;
  computerExecutor?: Parameters<typeof createComputerTool>[0];
  desktopEnabled?: () => boolean;
  desktopAccess?: () => Promise<boolean>;
  workspaceRoot: string;
  temporaryRoots?: readonly string[];
  /** Host-selected repository anchor for non-authorizing review evidence only. */
  reviewProjectRoot?: string;
  hasShellCreation?: ShellCreationLookup;
  readGitWrites?: (cwd: string) => { path: string; dev: string; ino: string }[] | undefined;
  toolIds: readonly string[];
  options?: ShellConfigurationOptions;
  signal?: AbortSignal;
  /** Programmatic host reader; functions never enter cloned ShellConfigurationOptions. */
  worktreeHost?: GitWorktreeHost;
}) {
  const selected = input.toolIds.filter((id) =>
    shellToolIds.includes(id as (typeof shellToolIds)[number]),
  );
  if (!selected.length)
    return {
      extensions: [] as Extension[],
      workingEnvironment: undefined,
      snapshot: { available: false, tools: [] as { id: string; definitionVersion: string }[] },
      describe,
      describeRequest: async (
        _request: AuthorizationRequest,
        _policy?: Readonly<PermissionPolicySnapshot>,
      ): Promise<Partial<CapabilityDescription> | undefined> => undefined,
      commandPrefix: async (_request: AuthorizationRequest) => undefined,
      commandDigest: (_request: AuthorizationRequest): string | undefined => undefined,
      prepareRiskReview: async (_request: AuthorizationRequest) => null,
      worktreeRequest: (_request: AuthorizationRequest) =>
        undefined as { action: string; phase?: string } | undefined,
    };
  if (!input.options) throw new AgentError('shell_unavailable');
  const { outputCollection, scratch, ...serializableOptions } = input.options;
  const options = structuredClone(serializableOptions);
  const powerShell =
    options.windows?.kind === 'powershell' ? options.windows.powerShell : undefined;
  assertShellConfiguration(options);
  try {
    const cwd = await realpath(input.workspaceRoot);
    if (!(await lstat(cwd)).isDirectory()) throw new AgentError('shell_workspace_unavailable');
    const needsWorktree = selected.includes('git.worktree');
    const windows = options.windows;
    const installed =
      windows?.kind === 'native-git-bash'
        ? await prepareNativeGitBash(
            serializableOptions.windows!,
            options.shellExecutable,
            needsWorktree ||
              selected.includes('shell.execute') ||
              selected.includes('shell.launch'),
            input.signal,
          )
        : undefined;
    const native = installed?.runtime;
    const discoveredPowerShell =
      serializableOptions.windows?.kind === 'powershell' &&
      isDiscoveredWindowsPowerShell(serializableOptions.windows.powerShell)
        ? powerShellLaunchIdentities(serializableOptions.windows.powerShell)
        : undefined;
    const supervisorStamp = windows ? runnerStamp(options.supervisorPath) : undefined;
    const assets = await inspectShellAssets(
      options,
      input.signal,
      native?.launchIdentities ?? discoveredPowerShell,
    );
    const [supervisor, bun, shell] = assets;
    if (!supervisor || !bun || !shell) throw new AgentError('shell_asset_unavailable');
    const nativeWorker = installed?.worker;
    const nativeScope = { filesystem: 'full_access', network: 'internet' } as const;
    const configuredStagedRuntime =
      windows && windows.kind !== 'native-git-bash' && windows.kind !== 'powershell'
        ? await captureWindowsGitBashRuntime(shell.path, windows.fullShellExecutable, input.signal)
        : undefined;
    const bashRuntime = native ?? configuredStagedRuntime;
    const gitPath = windows?.kind === 'powershell' ? windows.gitExecutable : bashRuntime?.git;
    let git: ShellAsset | undefined;
    if (gitPath) {
      try {
        git = configuredStagedRuntime
          ? { path: configuredStagedRuntime.git, digest: configuredStagedRuntime.gitDigest }
          : await asset(
              native || discoveredPowerShell ? gitPath : windowsGitProgram(gitPath),
              true,
              input.signal,
              native?.launchIdentities,
            );
      } catch {
        input.signal?.throwIfAborted();
      }
    }
    const commandPolicy = await createShellCommandPolicy({
      cwd,
      shellExecutable: shell.path,
      powerShell,
      ...(options.windows ? { windowsRead: { gitAvailable: !!git } } : {}),
      ...(native ? { installedBash: { powerShell: nativeWorker } } : {}),
      signal: input.signal,
    });
    const searchAsset = await asset(bundledRipgrepPath(), true, input.signal);
    const ripgrepVersion = await verifyRipgrepDigest(searchAsset.digest, input.signal);
    const worktree = needsWorktree
      ? await worktreeAssets(
          options,
          cwd,
          bun,
          native ? git : (bashRuntime?.fullGit ?? git?.path),
          input.signal,
          nativeWorker ? { kind: 'powershell', powerShell: nativeWorker } : undefined,
        )
      : undefined;
    const worktreeRequest = (request: AuthorizationRequest) => {
      if (request.definitionVersion !== '1') return undefined;
      if (request.kind === 'tool' && request.definitionId === 'git.worktree') {
        const root = parseWorktreeRootRequest(request.input);
        if (root) return { action: root.action };
        const value = parseGitWorktreeRequest(request.input, request.executionId);
        return value ? { action: value.action } : undefined;
      }
      if (request.kind !== 'job' || request.definitionId !== 'shell.command' || !worktree?.profile)
        return undefined;
      const value = commandRequest(request, true);
      const worker = value && parseWorkerCommand(value.command, worktree.configuration);
      return worker && !value.gui
        ? {
            action:
              worker.phase === 'list'
                ? 'list'
                : worker.phase.includes('create')
                  ? 'create'
                  : 'remove',
            phase: worker.phase,
          }
        : undefined;
    };
    const host = options.host;
    const capabilities = detectCapabilities(options);
    const guiAllowed = capabilities.desktop;
    const macosGui = options.platform === 'darwin' && host?.macosGui === true && guiAllowed;
    const programEnvironment = (scope: { filesystem: string }) => {
      if (!windows) return options.env;
      const full = !!native || scope.filesystem === 'full_access';
      const runtime =
        windows.kind === 'powershell'
          ? { powerShell: windows.powerShell }
          : {
              bash: full ? windows.fullShellExecutable : shell.path,
              git: full ? bashRuntime!.fullGit : bashRuntime!.git,
            };
      return {
        PATH: windowsShellSearchPath(
          windowsEnvironmentPath(options.env),
          searchAsset.path,
          runtime,
        ),
        PATHEXT:
          Object.entries(options.env).find(([key]) => key.toUpperCase() === 'PATHEXT')?.[1] ?? '',
      };
    };
    const riskOptions = {
      bundledScript: input.bundledScript,
      workspaceRoot: cwd,
      cwd,
      env: options.env,
      programEnvironment,
      rgPath: searchAsset.path,
      interpreterPaths: [shell.path, bun.path],
      binding: {
        cwd,
        env: Object.entries(options.env).sort(([a], [b]) => a.localeCompare(b)),
        assets,
        parserAssets: [...commandPolicy.assets],
        configurationId: options.configurationId,
      },
      sanitizedEnvironment: !!host && !/zsh/i.test(shell.path),
      classify: (command: string, signal: AbortSignal, directory: string) =>
        commandPolicy.classify(command, signal, directory),
      rewritten: async (command: string) =>
        readOnlySearchCommand(
          await commandPolicy.classify(command),
          shell.path,
          searchAsset.path,
        ) !== undefined,
    };
    const riskPreparer = createShellRiskPreparer(riskOptions);
    const readWrites = () => (host ? input.readGitWrites?.(cwd) : undefined);
    const gitWrites = readWrites();
    const queryGit =
      host && !windows && options.platform === 'darwin'
        ? (await macosGitCandidates())[0]
        : undefined;
    const readContext = {
      root: cwd,
      shell: shell.path,
      git: queryGit,
      runtime: bun.path,
      rgPath: searchAsset.path,
      common: gitWrites?.[0]?.path,
    };
    const workspaceReadPlan = createReadPlanner(
      readContext,
      git,
      nativeWorker ? hashShellObject(powerShellLaunchIdentities(nativeWorker)) : undefined,
    );
    const documents = await createDocumentDelivery(riskOptions, {
      ...options,
      outputCollection,
      scratch,
    });
    type BoundReadLaunch = ReadLaunch &
      Partial<OfficeCliReadLaunch> & {
        inspection?: NonNullable<Awaited<ReturnType<typeof checkoutInspection>>>['inspection'];
      };
    const readPlan = (
      ...args: Parameters<typeof workspaceReadPlan>
    ): BoundReadLaunch | undefined => {
      const ordinary = workspaceReadPlan(...args);
      const [, classified, directory, scope] = args;
      if (ordinary || classified.hardDenied || !defaultShellScope(scope)) return ordinary;
      return planBundledOfficeRead({
        windows: !!windows,
        root: cwd,
        cwd: directory,
        env: options.env,
        invocation: classified.officeCli,
        asset: bundledOfficeCliBinding,
      });
    };
    const resolveDirectory = shellReviewDirectory(
      cwd,
      gitWrites,
      !!powerShell,
      host ? input.reviewProjectRoot : undefined,
    );
    const executionDirectory = async (workdir: string | undefined, session: string) => {
      if (workdir !== '$KITE_SCRATCH_DIR') return resolveDirectory(workdir);
      if (!scratch || !host) throw new AgentError('shell_workdir_unavailable');
      const parent = await realpath(
        windows ? host.controlBase : (host.temporaryRoot ?? host.controlBase),
      );
      return resolveDirectory(scratch.directory(session, cwd, parent).root.canonical);
    };
    const useWindowsHost = () => !!windows && !!host && !windowsSandboxEnabled();
    const directPlan = directPlanner(
      windows ? supervisor : undefined,
      host?.controlBase,
      cwd,
      !!powerShell,
      !!host,
      Number.parseInt(powerShell?.version ?? '0', 10),
    );
    const interpreter = shell;
    // Each caller owns a fresh parsed request. Resolve its effective scope before
    // planning, hashing, independent review and dispatch. Never mutate saved input.
    async function classifyScope(
      value: NonNullable<ReturnType<typeof commandRequest>>,
      signal: AbortSignal,
      path: string,
    ) {
      const classified = await commandPolicy.classify(value.command, signal, path);
      let inferred =
        host && !value.permissions && !value.access && !value.gui && !classified.hardDenied
          ? processNetwork(classified)
          : undefined;
      if (
        inferred === 'internet' &&
        queryGit &&
        path === cwd &&
        (await offlineGitPush(value.command, cwd, queryGit, signal))
      )
        inferred = undefined;
      if (inferred) {
        value.executionScope = { ...value.executionScope, network: 'internet' };
        if (inferred === 'localhost' && !windows) value.access = { network: 'localhost' };
      }
      if (
        host &&
        input.temporaryRoots?.length &&
        !native &&
        !managedShell(value) &&
        !classified.hardDenied &&
        !value.gui &&
        !inferred &&
        !value.access &&
        !value.permissions &&
        defaultShellScope(value.executionScope)
      ) {
        const scope = temporaryShellScope(
          input.temporaryRoots,
          path,
          classified.fileOperands,
          classified.hazards,
          cwd,
        );
        if (scope && (!windows || scope.windowsRoots.length + (gitWrites?.length ?? 0) <= 2)) {
          classified.temporary = scope;
          if (classified.powerShell)
            classified.powerShell = {
              ...classified.powerShell,
              outsideWrite: false,
              uncertain: false,
            };
        }
      }
      return { classified, inferred };
    }
    async function planCommand(
      value: NonNullable<ReturnType<typeof commandRequest>>,
      directory: Awaited<ReturnType<typeof executionDirectory>>,
      mode: boolean | import('../extensions').JobContext,
      signal: AbortSignal,
      checkRisk: boolean,
      owner: Parameters<typeof previewFor>[2],
    ) {
      const { classified, inferred } = await classifyScope(value, signal, directory.path);
      const managed = managedShell(value);
      const canRequestCheckout =
        queryGit &&
        checkRisk &&
        !classified.hardDenied &&
        !value.gui &&
        !value.access &&
        !value.permissions &&
        value.cancellation !== 'detached' &&
        defaultShellScope(value.executionScope) &&
        value.workdir !== '$KITE_SCRATCH_DIR' &&
        !usesManagedScratch(value) &&
        !managed &&
        !usesDesktop(value.command);
      const checkout =
        canRequestCheckout && classified.checkout
          ? await externalCheckout(
              classified.checkout,
              directory.path,
              cwd,
              gitWrites?.[0]?.path,
              queryGit,
              signal,
            )
          : canRequestCheckout &&
              directory.reviewWorktree &&
              value.workdir === directory.path &&
              checkoutWriteCandidate(classified)
            ? linkedCheckoutCommand(
                cwd,
                directory.path,
                value.command,
                classified.readExpression,
                queryGit,
                interpreter.path,
                searchAsset.path,
              )
            : undefined;
      let read =
        host && !value.gui
          ? readPlan(value.command, classified, directory.path, value.executionScope)
          : undefined;
      if (
        !read &&
        !checkout &&
        canRequestCheckout &&
        directory.reviewWorktree &&
        value.workdir === directory.path &&
        owner &&
        input.hasShellCreation
      ) {
        read = await checkoutInspection(
          input.hasShellCreation,
          owner,
          directory.reviewWorktree.repositoryRevision,
          readContext,
          value.command,
          classified,
          directory.path,
          value.executionScope,
        );
      }
      const commands =
        classified.plainCommands ??
        classified.groupedCommands ??
        classified.powerShell?.operandCommands;
      const operation = !windows && isolatedProject(value, directory.path === cwd);
      const candidate = directPlan(
        value,
        directory,
        mode,
        read || operation ? null : commands,
        windows && interpreter.digest
          ? {
              path: interpreter.path,
              digest: interpreter.digest,
              powerShell: !!powerShell,
              expression: classified.readExpression,
            }
          : undefined,
      );
      const publication = owner && documents.publication(value, directory.path, owner.sessionId);
      const confinedScratch = !!scratch && !windows && (usesManagedScratch(value) || !!publication);
      const automatic =
        typeof mode === 'boolean'
          ? mode
          : !!host &&
            acceptedScopeLeaves(mode, 'shell.command').some((leaf) => leaf.mode === 'auto');
      // Selecting filenames cannot establish the effects of a command. In
      // particular, a Git verb followed by a pathname also looks like a copy.
      const unattended =
        input.automaticShellReview &&
        automatic &&
        host &&
        value.cancellation === null &&
        !value.gui;
      let actions = classified.hazards;
      const proxy = publicConsole(candidate);
      const outside = (path: string) => {
        const rel = relative(cwd, path);
        return rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel);
      };
      let scopeChange = false;
      if (unattended && !confinedScratch && !classified.temporary) {
        if (managed) {
          const sameTask =
            value.access?.network === 'localhost' &&
            !!previewFor(value.command, value.access, owner).preview.serviceExecution;
          scopeChange = 'requiresApproval' in managedEffects(value, true, false, sameTask);
        } else if (proxy) scopeChange = true;
        else if (!candidate && !read) {
          const parsed = commands;
          // The confined Windows launcher may receive a workspace script
          // instead of a literal program. Bind its file to the scope check.
          const scripts =
            windows && !native
              ? (parsed ?? []).flatMap(([name]) =>
                  name && /[.](?:ps1|bash|sh|bat|cmd)$/iu.test(name) ? [name] : [],
                )
              : [];
          if (scripts.length)
            actions = [
              ...(actions ?? []),
              { reason: 'scope_change', program: 'script', targets: scripts },
            ];
          // Resolve the same owner-bound read set used by the launcher. A resource
          // outside the checkout is not an expansion of an existing read grant.
          const resources =
            owner &&
            input.selectedInputs &&
            input.resourceRoot &&
            !windows &&
            !value.access &&
            !checkout &&
            defaultShellScope(value.executionScope) &&
            parsed?.some(([, ...args]) => args.some((arg) => isAbsolute(arg) && outside(arg)))
              ? new Set(
                  (await input.selectedInputs({ ...owner, signal })).map(({ working }) =>
                    resolve(input.resourceRoot!, working.workingRelativePath),
                  ),
                )
              : undefined;
          const externalOperand = parsed?.some(
            ([program, ...args]) =>
              program !== 'test' &&
              program !== 'printf' &&
              program !== 'echo' &&
              args.some(
                (arg) =>
                  arg !== '/dev/null' &&
                  !(
                    native &&
                    /^cmd(?:\.exe)?$/iu.test(program ?? '') &&
                    /^\/\/[cks]$/iu.test(arg)
                  ) &&
                  (isAbsolute(arg) || arg.split(/[\\/]/u).includes('..')) &&
                  outside(resolve(directory.path, arg)) &&
                  !resources?.has(arg),
              ),
          );
          scopeChange =
            outside(directory.path) ||
            !!externalOperand ||
            (!native && !defaultShellScope(value.executionScope));
        }
        if (scopeChange)
          actions = [...(actions ?? []), { reason: 'scope_change', program: 'scope', targets: [] }];
      }
      const requiresHuman = classified.hazards?.some((a) => a.humanOnly) === true;
      const risk =
        host &&
        (checkRisk || requiresHuman) &&
        !classified.hardDenied &&
        !checkout &&
        !value.gui &&
        !confinedScratch &&
        !classified.temporary &&
        (!candidate || 'operands' in candidate || scopeChange) &&
        actions?.length
          ? await shellRiskFacts(
              actions,
              directory.path,
              cwd,
              queryGit ?? git?.path,
              signal,
              native && !candidate && !read?.queryWorker && !managed ? nativeScope : undefined,
              !!unattended && value.executionScope.filesystem === 'full_access',
              inferred && !native
                ? {
                    filesystem: 'workspace_write',
                    network:
                      value.access?.network === 'localhost'
                        ? 'localhost'
                        : automatic && !windows
                          ? 'public'
                          : 'internet',
                  }
                : undefined,
              !windows && value.workdir === '$KITE_SCRATCH_DIR',
            )
          : undefined;
      if (risk) risk.shell = powerShell ? 'powershell' : windows ? 'git-bash' : 'sh';
      const direct = risk && candidate && 'operands' in candidate ? undefined : candidate;
      // A project copy has no Git metadata and cannot publish deletions.
      // Only an independently approved native validation can leave a test copy.
      const projectCopy =
        automatic &&
        !!(input.projectPublication ?? scratch) &&
        !read &&
        !!operation &&
        !usesDesktop(value.command) &&
        !jobOptions.trustedWorkerLaunch(value.command) &&
        !(
          risk &&
          actions?.some(
            (a) => a.program === 'git' || (a.reason === 'data_loss' && a.program !== 'redirect'),
          )
        );
      return {
        classified,
        read,
        direct,
        risk,
        projectCopy,
        projectValidation: projectCopy && operation.kind === 'check',
        managed,
        project: automaticProject(value, !!windows && !!host && automatic),
        unattended,
        publication,
        checkout,
        requiresHuman,
      };
    }
    const previews = new DesktopPreviewJobs(input.desktopPreview);
    const runtime = new ExecutionRuntime(capabilities, (handle) => previews.stop(handle));
    const { previewFor, endpoints } = previewPlanner(
      cwd,
      windows
        ? { ...supervisor, windowsSearchPath: windowsEnvironmentPath(options.env) ?? '' }
        : supervisor,
      input.scriptEngine,
      runtime.ports,
    );
    function digestShellCommand(
      request: Pick<AuthorizationRequest, 'kind' | 'definitionId' | 'definitionVersion'>,
      value: NonNullable<ReturnType<typeof commandRequest>>,
      directory: Awaited<ReturnType<typeof executionDirectory>>,
      classified: Awaited<ReturnType<typeof commandPolicy.classify>> | undefined,
      verifiedRead: BoundReadLaunch | undefined,
      bound?: {
        hostExecution?: boolean;
        checkout?: CheckoutLaunch;
        delivery?: { proof: ReturnType<typeof documents.inspect> };
        direct?: ReturnType<typeof directPlan>;
        parents?: ReturnType<typeof creationParents>;
        preview?: ReturnType<typeof previewFor>['preview'];
      },
    ) {
      const preview =
        bound?.preview ??
        (managedShell(value) ? previewFor(value.command, value.access).preview : undefined);
      const direct = preview
        ? null
        : bound && 'direct' in bound
          ? bound.direct
          : directPlan(value, directory);
      const parents = preview ? [] : (bound?.parents ?? creationParents(value.access));
      const delivery = bound?.delivery ?? { proof: documents.inspect(value, directory.path) };
      // A logical ensure key selects a new operation; it does not change this command's
      // authority. All execution semantics and private environment values remain hashed.
      return hashShellObject({
        namespace: 'builtin.shell.command-permission',
        version: 1,
        kind: request.kind,
        definitionId: request.definitionId,
        definitionVersion: request.definitionVersion,
        configurationId: options.configurationId,
        command: value.command,
        ...(classified?.temporary ? { temporary: classified.temporary } : {}),
        ...(value.access ? { access: value.access, parents } : {}),
        ...documents.fingerprint(delivery.proof),
        ...(bound?.checkout ? { checkout: bound.checkout } : {}),
        ...(direct
          ? 'operands' in direct
            ? direct
            : 'digest' in direct
              ? { console: direct }
              : { text: direct }
          : {}),
        ...(preview ? { preview } : {}),
        ...(verifiedRead && (!windows || verifiedRead.steps)
          ? { verifiedRead: verifiedRead.command }
          : {}),
        ...(verifiedRead?.linkedGitRead ? { linkedGitRead: true } : {}),
        ...(verifiedRead?.inspection ? { inspection: verifiedRead.inspection } : {}),
        ...(verifiedRead?.checkoutMarkers?.length
          ? { checkoutMarkers: verifiedRead.checkoutMarkers }
          : {}),
        ...(verifiedRead?.officeCliDigest
          ? {
              officeCliDigest: verifiedRead.officeCliDigest,
              ...(verifiedRead.officeCli ? { officeCli: verifiedRead.officeCli } : {}),
              officeCliInputIdentity: verifiedRead.officeCliInputIdentity ?? null,
            }
          : {}),
        workdir: value.workdir ?? null,
        cancellation: value.cancellation,
        timeoutMs: value.timeoutMs,
        ...(request.definitionId === 'shell.execute' && value.background
          ? { background: true }
          : {}),
        executionScope: host ? value.executionScope : null,
        ...(value.gui ? { gui: value.guiApplicationName } : {}),
        ...(native
          ? {
              windowsNativeUserProcess: true,
              authority: nativeScope,
              installation: native.identity,
            }
          : {}),
        cwd: directory,
        env: Object.entries(options.env).sort(([left], [right]) => left.localeCompare(right)),
        assets,
        parserAssets: commandPolicy.assets,
        ...(classified?.powerShell ? { powerShellFacts: classified.powerShell, searchAsset } : {}),
        ...(options.windows
          ? {
              hostExecution: bound?.hostExecution ?? useWindowsHost(),
              read: verifiedRead ?? null,
              git: git ?? null,
            }
          : {}),
        ...(options.host ? { host: options.host } : {}),
        graceMs: options.graceMs ?? 200,
        maxQueuedBytes: options.maxQueuedBytes ?? 256 * 1024,
      });
    }
    async function rootAuthorization(request: AuthorizationRequest) {
      if (
        request.kind !== 'tool' ||
        request.definitionId !== 'git.worktree' ||
        request.definitionVersion !== '1'
      )
        return;
      const root = parseWorktreeRootRequest(request.input);
      if (!root) return;
      const host = input.worktreeHost;
      if (!host?.prepareExecutionRoot || !host.describeExecutionRoot) return null;
      const selection = await host.describeExecutionRoot(root, request, cwd);
      return {
        root,
        host,
        selection,
        commandDigest: digest({ sourceCwd: cwd, request: root, selection }),
      };
    }
    async function commandDigest(request: AuthorizationRequest): Promise<string | undefined> {
      const change = await rootAuthorization(request);
      if (change !== undefined) return change?.commandDigest;
      if (worktreeRequest(request) && worktree?.profile)
        return worktreeCommandDigest(request, worktree, options);
      const value = commandRequest(request, !!host);
      if (!value) return undefined;
      let directory: Awaited<ReturnType<typeof executionDirectory>>;
      try {
        directory = await executionDirectory(value.workdir, request.sessionId);
      } catch {
        request.signal.throwIfAborted();
        return undefined;
      }
      const { classified } = await classifyScope(value, request.signal, directory.path);
      const plan =
        host && !value.gui
          ? readPlan(value.command, classified, directory.path, value.executionScope)
          : undefined;
      return digestShellCommand(request, value, directory, classified, plan);
    }
    const readOnlyWindowsJobs = new Map<string, BoundReadLaunch>();
    const managedWrites = new Map<string, Awaited<ReturnType<typeof managedWorktreeWrites>>>();
    const { workerScopes, executionScope } = workerExecutionScopes(!!native);
    const jobOptions = {
      cwd,
      env: options.env,
      outputCollection,
      scratch,
      supervisorPath: supervisor.path,
      bunExecutable: bun.path,
      shellExecutable: shell.path,
      trustedWorkerLaunch: (command: string) => {
        if (!worktree?.profile) return;
        const worker = parseWorkerCommand(command, worktree.configuration);
        if (!worker) return;
        return powerShell || native
          ? {
              ...worktree.profile,
              powerShellCommand: buildPowerShellWorkerCommand(worktree.configuration, worker),
            }
          : worktree.profile;
      },
      ...(options.graceMs !== undefined ? { graceMs: options.graceMs } : {}),
      ...(options.maxQueuedBytes !== undefined ? { maxQueuedBytes: options.maxQueuedBytes } : {}),
    };
    const { desktopCli, usesDesktop, legacyDesktop, desktopDisabled, usesManagedScratch } =
      desktopChecks(options, !!scratch, jobOptions.trustedWorkerLaunch, input.desktopEnabled);
    const makeJob = createBackendFactory({
      resourceRoot: input.resourceRoot,
      selectedInputs: input.selectedInputs,
      projectPublication: input.projectPublication,
      scratchPrograms: documents.scratchPrograms,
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
      signal: input.signal,
    });
    const job = await makeJob();
    const services = { endpoints };
    const extension = createShellExtension({
      listening: (sessionId, executionId) => runtime.listening(sessionId, executionId),
      ...(selected.includes('computer.execute') && host?.desktopCli && input.computerExecutor
        ? windows && host.desktopCliDigest && guiAllowed
          ? {
              computer: winComputer.createWindowsComputerTool(
                input.computerExecutor,
                input,
                host.desktopCli,
                host.desktopCliDigest,
                host.desktopDisclosureDigest,
              ),
            }
          : macosGui
            ? { computer: createComputerTool(input.computerExecutor, input, cwd) }
            : {}
        : {}),
      ...(host ? { permissionsSchema } : {}),
      ...(native ? { windowsNativeGitBash: true as const } : {}),
      ...(outputCollection ? { outputCollection: true } : {}),
      ...(windows ? { windows: true } : {}),
      ...(worktree
        ? {
            preserveJobOutput(input: import('../extensions').Json) {
              const command = parseShellCommandInput(input, 'job', !!host)?.command;
              return !!(
                command &&
                worktree.profile &&
                parseWorkerCommand(command, worktree.configuration)
              );
            },
            gitWorktree: {
              configuration: worktree.configuration,
              worktreeHost: input.worktreeHost,
            },
          }
        : {}),
      async classifyPresentation(command) {
        const classified = await commandPolicy.classify(command);
        if (classified.powerShell?.readOnly) return 'exploration';
        return classified.hardDenied
          ? 'standalone'
          : shellExplorationPresentation(classified.plainCommands);
      },
      job: {
        ...job,
        ...(host || worktree
          ? {
              inputSchema: {
                type: 'object',
                properties: {
                  command: { type: 'string', minLength: 1, maxLength: 262144 },
                  workdir: { type: 'string', minLength: 1, maxLength: 4096 },
                  permissions: permissionsSchema,
                  access: compatibleAccessSchema(),
                  ...(macosGui ? { gui: computerJobAppSchema } : {}),
                },
                required: ['command'],
                additionalProperties: false,
              },
            }
          : {}),
        async start(value, context) {
          let dispatched = false;
          try {
            if (context.dispatchAuthorization?.materialReviewed)
              throw new AgentError('authorization_check_unavailable');
            context.signal.throwIfAborted();
            const command =
              value && typeof value === 'object' && !Array.isArray(value)
                ? value.command
                : undefined;
            if (typeof command !== 'string') throw new AgentError('invalid_shell_arguments');
            const worker = worktree?.profile && parseWorkerCommand(command, worktree.configuration);
            const launchAssets = shellDispatchAssets(
              assets,
              windows ? bun.path : undefined,
              powerShell ? commandPolicy.assets.length : 0,
              !!worker,
              windows?.kind,
            );
            await verifyShellDispatchAssets(
              launchAssets,
              options.platform !== 'darwin',
              context.signal,
            );
            if (
              !windows &&
              (await asset(searchAsset.path, true, context.signal)).digest !== searchAsset.digest
            )
              throw new AgentError('shell_asset_changed');
            context.signal.throwIfAborted();
            if (worker) {
              if (!host && worker.phase !== 'list')
                throw new AgentError('worktree_permission_denied');
              await worktree!.verify(context.signal);
              context.signal.throwIfAborted();
              const requested = commandRequest(
                {
                  kind: 'job',
                  sessionId: context.sessionId,
                  runId: null,
                  executionId: context.executionId,
                  definitionId: 'shell.command',
                  definitionVersion: '1',
                  input: value,
                  signal: context.signal,
                },
                true,
              )?.executionScope;
              if (requested?.network !== 'none')
                throw new JobStartError(undefined, 'worktree_permission_denied');
              workerScopes.set(context.executionId, {
                filesystem: requested.filesystem,
                network: 'none',
              });
              let selectedJob = job;
              try {
                const workerScope = executionScope(context);
                if (workerScope.filesystem === 'workspace_write') {
                  const removal =
                    worker.phase === 'remove'
                      ? await removalScope(
                          input.worktreeHost,
                          context.sessionId,
                          cwd,
                          worker.plan!,
                          options.platform,
                        )
                      : undefined;
                  if (removal === 'denied')
                    throw new JobStartError(undefined, 'worktree_permission_denied');
                  const extra =
                    removal === 'managed' || worker.phase === 'create'
                      ? await managedWorktreeWrites(
                          input.worktreeHost,
                          worktree!.configuration,
                          worker,
                          context,
                        )
                      : undefined;
                  if (removal === 'managed' && !extra)
                    throw new JobStartError(undefined, 'worktree_permission_denied');
                  if (extra?.roots) {
                    const { roots, slotProof } = extra;
                    selectedJob = await makeJob({
                      directory: cwd,
                      jobSignal: context.signal,
                      worktreeRoots: roots,
                      slotProof,
                    });
                  } else if (extra) managedWrites.set(context.executionId, extra);
                }
                dispatched = true;
                return await runtime.start({
                  context,
                  cwd,
                  launch: { kind: 'worktree', command, backend: selectedJob, scope: workerScope },
                });
              } finally {
                managedWrites.delete(context.executionId);
                workerScopes.delete(context.executionId);
              }
            }
            if (
              !host &&
              value &&
              typeof value === 'object' &&
              !Array.isArray(value) &&
              'permissions' in value
            )
              throw new AgentError('invalid_shell_arguments');
            const parsed = parseShellCommandInput(value, 'job', !!host);
            if (!parsed) throw new AgentError('invalid_shell_arguments');
            if (legacyDesktop(command)) throw new AgentError('computer_tool_required');
            if (parsed.gui && !macosGui) throw new AgentError('macos_gui_shell_unavailable');
            const diagnostic = windowsShellDiagnostic(context);
            diagnostic?.mark('adapterEnter');
            const directory = await executionDirectory(parsed.workdir, context.sessionId);
            const {
              classified,
              requiresHuman,
              read: verifiedRead,
              projectCopy,
              projectValidation,
              managed,
              project,
              publication: eligiblePublication,
              checkout,
              direct,
              risk,
            } = await planCommand(
              parsed,
              directory,
              context,
              context.signal,
              !!host &&
                acceptedScopeLeaves(context, 'shell.command').some((leaf) => leaf.mode !== 'full'),
              context,
            );
            if (classified.hardDenied) throw new AgentError('shell_command_hard_denied');
            if (
              checkout === null ||
              (checkout && context.dispatchAuthorization?.directApproval !== 'human')
            )
              throw new AgentError('worktree_authorization_changed');
            if (host && requiresHuman && context.dispatchAuthorization?.directApproval !== 'human')
              throw new AgentError('shell_approval_required');
            if (host) verifyShellRisk(context, risk?.fingerprint);
            diagnostic?.mark('classificationDone');
            if (project || managed) {
              if (!host || classified.hardDenied || directory.path !== cwd)
                throw new AgentError('preview_unavailable');
              const { preview, engine } = previewFor(project ?? command, parsed.access, context);
              verifyShellDigest(
                context,
                digestShellCommand(
                  { kind: 'job', definitionId: 'shell.command', definitionVersion: '1' },
                  parsed,
                  directory,
                  classified,
                  undefined,
                  { preview },
                ),
              );
              return await runtime.start({
                context,
                cwd,
                launch: {
                  kind: 'preview',
                  start: (owners) => startPreview(job, context, preview, owners, engine, services),
                },
              });
            }
            if (classified.powerShell) {
              const denial = powerShellScopeDenial(classified.powerShell, executionScope(context));
              if (denial) throw new AgentError(denial);
            }
            const proxy = publicConsole(direct);
            const confined = !!direct || !!verifiedRead?.queryWorker;
            const scope = executionScope(context, !!native && confined);
            if (parsed.gui !== (scope.gui === true))
              throw new AgentError('macos_gui_shell_approval_required');
            const confinedNative =
              native &&
              confined &&
              consoleScope(scope, proxy) &&
              acceptedScopeLeaves(context, 'shell.command').some(
                (leaf) =>
                  !leaf.nativeUserProcess &&
                  confinedConsole(
                    leaf.mode,
                    leaf.executionScope,
                    proxy,
                    !!verifiedRead?.queryWorker,
                  ),
              );
            if (native && !confinedNative) hostExecutionScope(context, 'shell.command', true);
            const hostExecution = useWindowsHost();
            const windowsHost = hostExecution && !native;
            const read =
              windows && !windowsHost && defaultShellScope(scope) ? verifiedRead : undefined;
            const fullShell = options.windows?.fullShellExecutable;
            const searchShell =
              fullShell && scope.filesystem === 'full_access' ? fullShell : shell.path;
            // Full mode can widen a default request. Only rewrite a bundled
            // OfficeCLI launch when the accepted scope supplies a private TMPDIR.
            const confinedRead =
              verifiedRead?.officeCliDigest && !defaultShellScope(scope) ? undefined : verifiedRead;
            const search =
              parsed.gui || read || native
                ? undefined
                : ((windows ? undefined : confinedRead?.command) ??
                  readOnlySearchCommand(classified, searchShell, searchAsset.path));
            const delivery = {
              proof: documents.inspectForDispatch(parsed, directory.path, context.executionId),
            };
            const parents = creationParents(parsed.access);
            // Compare with the final Store-accepted authorization, not a later policy read.
            // This detects observed directory changes; it does not pin an OS directory handle.
            if (host || context.dispatchAuthorization) {
              const currentDirectory = await executionDirectory(parsed.workdir, context.sessionId);
              if (
                !isDeepStrictEqual(currentDirectory, directory) ||
                !isDeepStrictEqual(readWrites(), gitWrites)
              )
                throw new AgentError('shell_workdir_changed');
              if (!proxy && unsupportedAccess(parsed))
                throw new AgentError('shell_access_unavailable');
              const digest = digestShellCommand(
                { kind: 'job', definitionId: 'shell.command', definitionVersion: '1' },
                parsed,
                directory,
                classified,
                verifiedRead,
                { delivery, direct, parents, checkout, hostExecution },
              );
              verifyShellDigest(context, digest);
            }

            if (windows && host && !native && !windowsHost) await requireWindowsSandbox(context);
            context.signal.throwIfAborted();
            if (
              direct &&
              !('operands' in direct) &&
              consoleScope(scope, proxy) &&
              acceptedScopeLeaves(context, 'shell.command').some((leaf) => leaf.mode === 'auto')
            )
              return runtime.start({
                context,
                cwd,
                launch: {
                  kind: 'direct',
                  start: (owners) => startDirectJob(job, context, cwd, direct, owners),
                },
              });
            if (proxy) throw new AgentError('shell_dispatch_scope_unavailable');
            const launch = read;
            if (command.startsWith('computer_execute ') && (!parsed.gui || !desktopProof(context)))
              throw new AgentError('computer_target_unavailable');
            const desktopCommand = usesDesktop(command);
            if (desktopCommand && desktopDisabled())
              throw new AgentError('computer_control_disabled');
            if (
              desktopCommand &&
              input.desktopAccess &&
              !(await input.desktopAccess().catch(() => false))
            )
              throw new AgentError('computer_access_required');
            const omitDesktop = (!!desktopCli || desktopCommand) && desktopDisabled();
            if (omitDesktop && desktopCommand) throw new AgentError('computer_control_disabled');
            const auto =
              host &&
              !windows &&
              scratch &&
              acceptedScopeLeaves(context, 'shell.command').some((leaf) => leaf.mode === 'auto');
            const broker =
              parsed.access?.network === 'public' ||
              (parsed.access?.network !== 'localhost' &&
                !!host &&
                !windows &&
                !parsed.gui &&
                scope.network === 'internet' &&
                (scope.filesystem === 'workspace_write' || !!parsed.access) &&
                acceptedScopeLeaves(context, 'shell.command').some((leaf) => leaf.mode === 'auto'));
            const testView = direct && 'operands' in direct ? direct.operands : projectCopy;
            const publication = auto ? eligiblePublication : undefined;
            const scratchOnly = !!auto && !publication && usesManagedScratch(parsed);
            const staged =
              delivery.proof && delivery.proof !== 'invalid-source' ? delivery.proof : undefined;
            const readOnly =
              !!host &&
              !windows &&
              !testView &&
              !!verifiedRead &&
              defaultShellScope(scope) &&
              !parsed.gui &&
              !scratchOnly &&
              !publication &&
              parsed.workdir !== '$KITE_SCRATCH_DIR';
            if (verifiedRead?.inspection && !readOnly)
              throw new AgentError('readonly_scope_unavailable');
            const linkedReads = verifiedRead?.inspection?.common
              ? [verifiedRead.inspection.common]
              : directory.gitWrites;
            const roots =
              checkout?.action !== 'write' &&
              !testView &&
              !readOnly &&
              !scratchOnly &&
              !publication &&
              host &&
              !parsed.gui &&
              !launch &&
              executionScope(context).filesystem === 'workspace_write'
                ? directory.gitWrites
                : undefined;
            let selectedJob =
              windowsHost ||
              checkout ||
              parsed.access ||
              classified.temporary?.writes.length ||
              broker ||
              testView ||
              readOnly ||
              publication ||
              staged ||
              roots ||
              parsed.workdir !== undefined ||
              omitDesktop
                ? await makeJob({
                    windowsHost,
                    directory: directory.path,
                    jobSignal: context.signal,
                    omitDesktop: omitDesktop || scratchOnly || !!publication || readOnly,
                    checkout: checkout ?? undefined,
                    inspection: readOnly ? verifiedRead?.inspection : undefined,
                    worktreeRoots:
                      readOnly && verifiedRead?.linkedGitRead
                        ? linkedReads
                        : classified.temporary?.windowsRoots.length
                          ? [...(roots ?? []), ...classified.temporary.windowsRoots]
                          : roots,
                    temporaryWrites: classified.temporary?.writes,
                    scratchOnly,
                    publicationTarget: publication?.target,
                    outputCollection: documents.collection(
                      publication
                        ? { kind: 'publish', name: publication.target }
                        : staged
                          ? { kind: 'stage', source: staged.source }
                          : undefined,
                    ),
                    workspaceReadOnly: readOnly,
                    checkoutMarkers: readOnly ? verifiedRead?.checkoutMarkers : undefined,
                    testView,
                    publicNetworkOnly: broker,
                    access: parsed.access,
                    accessParents: parents,
                  })
                : job;
            if (launch?.steps)
              selectedJob = windowsReadSequence(selectedJob, launch, readOnlyWindowsJobs);
            diagnostic?.mark('jobCreated');
            const fixedDelivery = publication
              ? await documents.publish(publication)
              : await documents.launch(delivery.proof);
            context.signal.throwIfAborted();
            const verifyRecoveryInputs =
              host &&
              !windows &&
              input.automaticShellReview &&
              !parsed.permissions &&
              !parsed.access &&
              !parsed.gui &&
              !desktopCommand &&
              !worker &&
              !direct &&
              !verifiedRead &&
              !publication &&
              !fixedDelivery &&
              !checkout &&
              !broker &&
              (!testView || projectValidation) &&
              defaultShellScope(scope) &&
              acceptedScopeLeaves(context, 'shell.command').every((l) => l.mode === 'auto') &&
              !search &&
              !parsed.cancellation
                ? captureRecoveryInputs(
                    directory.path,
                    scratchOnly ? directory.path : cwd,
                    classified.plainCommands ?? classified.groupedCommands,
                    scratchOnly ? (classified.hazards ?? []) : undefined,
                  )
                : undefined;
            dispatched = true;
            const startedAt = BigInt(Date.now()) * 1000000n;
            if (launch) readOnlyWindowsJobs.set(context.executionId, launch);
            try {
              const handle = await runtime.start({
                context,
                cwd: directory.path,
                launch: {
                  kind: verifiedRead?.officeCliDigest ? 'office' : 'shell',
                  command:
                    checkout?.command ?? fixedDelivery ?? launch?.command ?? search ?? command,
                  backend:
                    checkout?.action === 'create'
                      ? observeCheckoutCreation(selectedJob, checkout)
                      : selectedJob,
                  projectValidation: !!verifyRecoveryInputs && testView === true,
                  scope,
                },
              });
              if (host && verifyRecoveryInputs) {
                runtime.offerRecovery(handle, {
                  cwd: directory.path,
                  nativeAvailable: !roots?.length,
                  readDenials: readSeatbeltEvents,
                  projectCopy: !!testView,
                  scratchOnly,
                  risk,
                  async verify(grant) {
                    verifyRecoveryInputs(handle, grant);
                    if (!testView && !scratchOnly)
                      await verifyUnchangedWorkspace(cwd, startedAt, context.signal);
                  },
                  async prepare(grant) {
                    const current = await executionDirectory(parsed.workdir, context.sessionId);
                    if (
                      !isDeepStrictEqual(current, directory) ||
                      !isDeepStrictEqual(readWrites(), gitWrites)
                    )
                      throw new AgentError('shell_workdir_changed');
                    await verifyShellDispatchAssets(launchAssets, false, context.signal);
                    const retry = await makeJob({
                      directory: directory.path,
                      jobSignal: context.signal,
                      omitDesktop: true,
                      worktreeRoots: roots,
                      scratchOnly,
                      testView: grant.kind !== 'native' && !!testView,
                      publicNetworkOnly: grant.network === 'public_https',
                    });
                    return async () => {
                      context.signal.throwIfAborted();
                      try {
                        verifyRecoveryInputs(handle, grant);
                      } catch (cause) {
                        throw new JobStartError(undefined, 'shell_review_target_changed', {
                          cause,
                        });
                      }
                      return runtime.start({
                        context,
                        cwd: directory.path,
                        launch: {
                          kind: 'recovery',
                          command,
                          backend: retry,
                          grant,
                          original: handle,
                        },
                      });
                    };
                  },
                });
              }
              previews.start(handle, context, command, desktopCli, cwd);
              return handle;
            } finally {
              readOnlyWindowsJobs.delete(context.executionId);
            }
          } catch (error) {
            if (!dispatched)
              throw new JobStartError(
                undefined,
                error instanceof Error ? error.message : 'shell_preparation_failed',
                { cause: error },
              );
            if (!options.host || error instanceof AgentError || error instanceof JobStartError)
              throw error;
            // Only a fixed non-secret adapter code crosses the ordinary Job
            // failure contract; private paths and native error text stay private.
            const message = error instanceof Error ? error.message : '';
            const fallback = startCode('dispatch', error);
            throw new AgentError(
              /^[a-z][a-z0-9_]{1,80}$/.test(message) ? message : fallback,
              undefined,
              false,
              { cause: error },
            );
          }
        },
        observe: (handle) => runtime.observe(handle),
        cancel: (handle) => runtime.cancel(handle),
        dispose: (handle) => runtime.dispose(handle),
      },
    });
    let workingEnvironment: WorkingEnvironment | undefined;
    if (selected.includes('shell.execute') || selected.includes('shell.launch')) {
      const locale = windows ? windowsUserLocale() : undefined;
      workingEnvironment = {
        platform: options.platform,
        ripgrepVersion,
        shell: !windows
          ? { kind: 'posix', executable: options.shellExecutable }
          : windows.kind === 'powershell'
            ? {
                kind: 'powershell',
                version: windows.powerShell.version,
                edition:
                  windows.powerShell.edition ??
                  (windows.powerShell.installation ? 'Core' : 'Desktop'),
                locale,
              }
            : { kind: 'git-bash', version: windows.bashVersion, locale },
      };
    }
    return {
      extensions: [
        input.reviewComputer && extension.tools?.some((tool) => tool.id === 'computer.execute')
          ? { ...extension, jobs: [...(extension.jobs ?? []), computerActionJob] }
          : extension,
      ],
      workingEnvironment,
      snapshot: {
        available: true,
        platform: options.platform,
        qualification:
          options.platform === 'win32'
            ? powerShell
              ? 'windows_unelevated_powershell_job'
              : native
                ? 'windows_original_git_bash_current_user_job'
                : 'windows_unelevated_git_bash_job'
            : host
              ? 'macos_launchd_coalition_seatbelt'
              : 'posix_group_supervision_only',
        configurationId: options.configurationId,
        cwd,
        assets: {
          supervisor,
          bun,
          shell,
          parser: [...commandPolicy.assets],
          ripgrep: searchAsset,
          ...(git ? { windowsReadGit: git } : {}),
          ...(worktree
            ? {
                gitWorktree: {
                  configuration: worktree.configuration,
                  assets: worktree.assets,
                  profile: worktree.profile
                    ? {
                        version: worktree.profile.version,
                        digest: worktree.profile.digest,
                        bunFlags: worktree.profile.bunFlags,
                        envKeys: Object.keys(worktree.profile.env).sort(),
                      }
                    : null,
                },
              }
            : {}),
        },
        ...(options.host ? { host: options.host, scope: 'final_dispatch_authorization' } : {}),
        envKeys: Object.keys(options.env).sort(),
        tools: (extension.tools ?? [])
          .filter((tool) => selected.includes(tool.id))
          .map(({ id, version }) => ({ id, definitionVersion: version })),
        job: { id: job.id, definitionVersion: job.version },
      },
      describe,
      worktreeRequest,
      async prepareRiskReview(request: AuthorizationRequest) {
        const kind = shellCommandKind(request);
        if (!kind) return null;
        const value = commandRequest(request, !!host);
        if (!value || (value.gui && (!macosGui || kind !== 'job'))) return null;
        if (worktree?.profile && parseWorkerCommand(value.command, worktree.configuration))
          return null;
        const directory = await executionDirectory(value.workdir, request.sessionId);
        const desktop =
          kind === 'job' && value.gui && !value.workdir
            ? desktopTarget(value.command, value.guiApplicationName, host?.desktopCli)
            : undefined;
        if (desktop) {
          const material = desktopRiskMaterial(desktop, value.command, directory.path);
          return { material, fingerprint: digest(material), reusable: false };
        }
        if (value.gui) return null;
        const preparer =
          value.workdir === undefined
            ? riskPreparer
            : createShellRiskPreparer({
                ...riskOptions,
                cwd: directory.path,
                binding: { ...riskOptions.binding, cwd: directory },
              });
        if (host && !native && !value.permissions && !value.access)
          await classifyScope(value, request.signal, directory.path);
        const reviewScope = native ? nativeScope : value.executionScope;
        const delivery = documents.review(
          value,
          directory.path,
          reviewScope,
          kind === 'job' ? request.executionId : undefined,
        );
        if (delivery) return delivery;
        const prepared = await preparer.prepare(value.command, reviewScope, request.signal);
        request.signal.throwIfAborted();
        const current = await verifyShellReviewDirectory(
          directory,
          () => executionDirectory(value.workdir, request.sessionId),
          host && reviewScope.filesystem === 'workspace_write' ? cwd : undefined,
          readWrites,
          true,
        );
        return shellReviewWithDirectory(prepared, current);
      },
      async describeRequest(
        request: AuthorizationRequest,
        policy?: Readonly<PermissionPolicySnapshot>,
      ): Promise<Partial<CapabilityDescription> | undefined> {
        if (
          input.reviewComputer &&
          request.kind === 'job' &&
          request.definitionId === computerActionJob.id
        ) {
          if (desktopDisabled())
            return { hardAllowed: false, denialReason: 'computer_control_disabled' };
          const action = computerActionCapability(request.input);
          if (!action.actionRisk || policy?.mode === 'auto') return action;
          return policy?.mode === 'full'
            ? { effects: ['read'], safeRead: true }
            : { requiresApproval: true };
        }
        if (request.kind === 'tool' && request.definitionId === 'computer.execute')
          return desktopDisabled()
            ? { hardAllowed: false, denialReason: 'computer_control_disabled' }
            : windows
              ? winComputer.windowsComputerCapability(request.input, host?.desktopCliDigest)
              : { macosGuiShell: true, executionScope: nativeScope };
        const change = await rootAuthorization(request);
        if (change === null)
          return { hardAllowed: false, denialReason: 'worktree_execution_root_unavailable' };
        if (change) {
          const { root, host, selection, commandDigest } = change;
          const { target, checkoutBirthtime } = selection as unknown as {
            checkoutBirthtime?: string;
            target: { root: string; identity: { dev: string; ino: string } };
          };
          const known =
            root.action === 'exit' ||
            (await host.ownsCheckout?.(
              request.sessionId,
              target.root,
              { ...target.identity, birthtimeNs: checkoutBirthtime },
              false,
            ));
          return {
            hardAllowed: true,
            safeRead: false,
            ...(known
              ? { effects: ['record_write'] as const, internalRecordOnly: true as const }
              : { effects: ['record_write', 'external'] as const }),
            commandDigest,
          };
        }
        if (
          request.kind === 'tool' &&
          request.definitionId === 'git.worktree' &&
          request.definitionVersion === '1' &&
          request.input &&
          typeof request.input === 'object' &&
          !Array.isArray(request.input) &&
          request.input.action === 'observe'
        )
          return { hardAllowed: true, safeRead: true, effects: ['read'], autoReview: 'none' };
        const worktreeCall = worktreeRequest(request);
        if (
          request.kind === 'tool' &&
          request.definitionId === 'git.worktree' &&
          request.definitionVersion === '1' &&
          !worktreeCall
        )
          return { hardAllowed: false, denialReason: 'invalid_worktree_arguments' };
        if (worktreeCall) {
          const commandDigest = worktreeCommandDigest(request, worktree, options);
          if (!host && worktreeCall.action !== 'list')
            return {
              commandDigest,
              hardAllowed: false,
              denialReason: 'worktree_permission_denied',
            };
          if (!worktree?.profile)
            return {
              hardAllowed: false,
              denialReason: worktree?.configuration.unavailable ?? 'worktree_asset_changed',
            };
          try {
            await worktree.verify(request.signal);
          } catch {
            request.signal.throwIfAborted();
            return { commandDigest, hardAllowed: false, denialReason: 'worktree_asset_changed' };
          }
          const parsed =
            request.kind === 'tool'
              ? parseGitWorktreeRequest(request.input, request.executionId)
              : null;
          const scope =
            parsed && parsed.action !== 'list'
              ? parsed.permissions
              : (commandRequest(request, true)?.executionScope ?? {
                  filesystem: 'workspace_write' as const,
                  network: 'none' as const,
                });
          if (scope.network !== 'none')
            return {
              commandDigest,
              hardAllowed: false,
              denialReason: 'worktree_permission_denied',
            };
          return {
            commandDigest,
            // Only the verified Tool is Auto-exempt. Its frozen internal Jobs
            // derive the original decision through Store, never command text alone.
            autoReview: request.kind === 'tool' && policy?.mode === 'auto' ? 'none' : undefined,
            safeRead: worktreeCall.action === 'list',
            effects:
              worktreeCall.action === 'list'
                ? ['read']
                : ['process', 'workspace_write', 'record_write'],
            executionScope: scope,
            autoTimeoutScope: scope,
            hardAllowed: true,
            ...(worktreeCall.action === 'list'
              ? {}
              : {
                  worktreeAuthorization: {
                    configurationIdentity: digest(worktree.configuration),
                  },
                }),
            autoReviewKey: hashShellObject({
              request: request.input,
              configuration: worktree.configuration,
              assets: worktree.assets,
              profile: worktree.profile.digest,
            }),
          };
        }
        if (!shellCommandKind(request)) return undefined;
        const value = commandRequest(request, !!host);
        if (!value) return { hardAllowed: false, denialReason: 'invalid_shell_arguments' };
        if (
          legacyDesktop(value.command) ||
          (request.kind === 'tool' && value.command.startsWith('computer_execute '))
        )
          return { hardAllowed: false, denialReason: 'computer_tool_required' };
        if (
          value.command.startsWith('computer_execute ') &&
          (!value.gui ||
            value.workdir ||
            !desktopTarget(value.command, value.guiApplicationName, host?.desktopCli))
        )
          return { hardAllowed: false, denialReason: 'computer_target_unavailable' };
        if (usesDesktop(value.command) && desktopDisabled())
          return { hardAllowed: false, denialReason: 'computer_control_disabled' };
        if (value.gui && !macosGui)
          return { hardAllowed: false, denialReason: 'macos_gui_shell_unavailable' };
        // A Job's confirmation cannot represent a legacy parent's detached lifetime.
        // Keep existing explicit Full semantics, but never upgrade a narrow detached request.
        if (
          native &&
          request.kind === 'tool' &&
          value.cancellation === 'detached' &&
          policy?.mode !== 'full'
        )
          return {
            hardAllowed: false,
            denialReason: 'windows_native_detached_authorization_unavailable',
          };
        let directory: Awaited<ReturnType<typeof executionDirectory>>;
        try {
          directory = await executionDirectory(value.workdir, request.sessionId);
        } catch {
          request.signal.throwIfAborted();
          return { hardAllowed: false, denialReason: 'shell_workdir_unavailable' };
        }
        const {
          classified,
          requiresHuman,
          read: plan,
          unattended,
          checkout,
          projectCopy,
          managed,
          project,
          publication,
          direct,
          risk,
        } = await planCommand(
          value,
          directory,
          policy?.mode === 'auto',
          request.signal,
          !!policy?.workspaceTrust && policy.mode !== 'full',
          request,
        );
        if (checkout === null)
          return { hardAllowed: false, denialReason: 'worktree_target_unavailable' };
        if (checkout) {
          return {
            hardAllowed: true,
            safeRead: false,
            requiresApproval: true,
            effects: ['process', 'workspace_write', 'external'],
            executionScope: value.executionScope,
            shellWorktreeTarget: { action: checkout.action, path: checkout.target },
            commandDigest: digestShellCommand(request, value, directory, classified, undefined, {
              direct,
              checkout,
            }),
          };
        }
        if (
          policy?.mode !== 'full' &&
          documents.inspect(value, directory.path) === 'invalid-source'
        )
          return { hardAllowed: false, denialReason: 'document_delivery_source_invalid' };
        if (project || managed) {
          if (!host || classified.hardDenied || directory.path !== cwd)
            return { hardAllowed: false, denialReason: 'preview_unavailable' };
          try {
            const { preview } = previewFor(project ?? value.command, value.access, request);
            return {
              hardAllowed: true,
              safeRead: false,
              ...(risk ? { shellRisk: risk } : {}),
              ...managedEffects(
                project ? { ...value, command: project } : value,
                request.kind === 'job',
                policy?.mode === 'full' || !!unattended,
                policy?.mode === 'auto' && !!preview.serviceExecution,
              ),
              executionScope: value.executionScope,
              // The Tool and its attached Job share only the same resolved GET.
              ...(preview.target
                ? {
                    autoReviewKey: hashShellObject({
                      command: value.command,
                      access: value.access,
                      preview,
                      configurationId: options.configurationId,
                    }),
                  }
                : {}),
              commandDigest: digestShellCommand(request, value, directory, classified, undefined, {
                preview,
              }),
            };
          } catch {
            return { hardAllowed: false, denialReason: 'preview_root_unavailable' };
          }
        }
        const ps = classified.powerShell;
        const scope =
          policy?.mode === 'full'
            ? { filesystem: 'full_access', network: 'internet' }
            : value.executionScope;
        const denial = ps ? powerShellScopeDenial(ps, scope) : classified.hardDenied;
        if (value.gui)
          return {
            commandDigest: digestShellCommand(request, value, directory, classified, undefined),
            hardAllowed: denial === null,
            ...(denial ? { denialReason: 'shell_command_hard_denied' } : {}),
            macosGuiShell: true,
            ...(request.kind === 'job'
              ? graphicalJob(value, denial ? undefined : host?.desktopCli)
              : {}),
            safeRead: false,
            effects: ['process', 'external', 'network'],
            executionScope: value.executionScope,
          };
        const verifiedRead = host
          ? plan
          : defaultShellScope(value.executionScope) &&
            readOnlySearchCommand(classified, shell.path, searchAsset.path);
        const proxy = publicConsole(direct);
        if (!proxy && unsupportedAccess(value))
          return { hardAllowed: false, denialReason: 'shell_access_unavailable' };
        const nativeConfined =
          native &&
          (direct || plan?.queryWorker) &&
          host &&
          (proxy || request.kind === 'job' || !!plan?.queryWorker) &&
          confinedConsole(policy?.mode, value.executionScope, proxy, !!plan?.queryWorker);
        return {
          commandDigest: digestShellCommand(request, value, directory, classified, plan, {
            direct,
          }),
          ...(risk ? { shellRisk: risk } : {}),
          ...(request.kind === 'job' && requiresHuman ? { requiresApproval: true as const } : {}),
          ...(host &&
          windows &&
          !native &&
          policy?.mode === 'accept_edits' &&
          request.kind === 'tool' &&
          value.cancellation !== 'detached'
            ? {
                schedulesWindowsShellJob:
                  windows.kind === 'powershell' ? ('powershell' as const) : ('git-bash' as const),
              }
            : {}),
          ...(proxy
            ? {
                effects: ['process', 'network'] as const,
                ...(request.kind === 'job' && !unattended
                  ? { requiresApproval: true as const }
                  : { autoReview: 'none' as const }),
              }
            : policy?.mode === 'auto' &&
                request.kind === 'job' &&
                ((unattended && !risk) ||
                  direct ||
                  (host &&
                    !windows &&
                    (projectCopy || (scratch && (usesManagedScratch(value) || publication)))))
              ? { autoReview: 'none' as const }
              : {}),
          ...(classified.temporary ? { autoReview: 'none' as const } : {}),
          ...(verifiedRead ? { safeRead: true, effects: ['read'] as const } : {}),
          ...(ps && !ps.readOnly && !plan?.officeCli
            ? {
                effects: [
                  'process' as const,
                  ...(ps.uncertain ? ['unknown' as const] : []),
                  ...(ps.network ? ['network' as const] : []),
                  ...(ps.outsideWrite ? ['external' as const] : []),
                ],
                ...(ps.uncertain && policy?.mode !== 'auto' && policy?.mode !== 'full'
                  ? { requiresApproval: true as const }
                  : {}),
              }
            : {}),
          ...(host
            ? {
                executionScope: value.executionScope,
                autoTimeoutScope: value.executionScope,
              }
            : {}),
          autoReviewKey: hashShellObject({
            command: value.command,
            cwd: directory,
            env: Object.entries(options.env).sort(([a], [b]) => a.localeCompare(b)),
            assets,
            parserAssets: commandPolicy.assets,
            ...(options.windows ? { git: git ?? null, hostExecution: useWindowsHost() } : {}),
            executionScope: host ? value.executionScope : null,
            configurationId: options.configurationId,
          }),
          // Direct operations and pinned native queries do not start the installed user shell.
          ...(nativeConfined
            ? { safeRead: !!verifiedRead, autoTimeoutScope: 'stop' as const }
            : native
              ? {
                  windowsNativeUserProcess: true as const,
                  // Only the dispatching Job asks for this one user-process launch.
                  ...(policy?.mode !== 'full' && request.kind === 'job'
                    ? { requiresApproval: true as const }
                    : {}),
                  safeRead: false,
                  effects: ['process', 'external', 'network'] as const,
                  executionScope: nativeScope,
                  autoTimeoutScope: 'stop' as const,
                }
              : {}),
          hardAllowed: denial === null,
          ...(denial ? { denialReason: ps ? denial : 'shell_command_hard_denied' } : {}),
        };
      },
      commandDigest,
      async commandPrefix(request: AuthorizationRequest) {
        const value = commandRequest(request, !!host);
        if (
          !host ||
          native ||
          !value ||
          value.gui ||
          managedShell(value) ||
          !branchQuery(value.command) ||
          value.cancellation === 'detached' ||
          value.executionScope.filesystem !== 'workspace_write'
        )
          return;
        const directory = await executionDirectory(value.workdir, request.sessionId);
        const { classified } = await classifyScope(value, request.signal, directory.path);
        if (classified.hardDenied) return;
        const argv = literalPrefixArgv(
          value.command,
          classified.powerShell?.literalArgv ??
            (classified.plainCommands?.length === 1 ? classified.plainCommands[0] : undefined),
        );
        if (!argv || directory.path !== cwd || value.executionScope.network !== 'internet') return;
        const program = await prefixProgramIdentity(
          argv[0]!,
          directory.path,
          programEnvironment(value.executionScope),
          request.signal,
          !!powerShell,
        );
        if (
          !program ||
          (windows
            ? !/^[a-z]:[\\/]Program Files[\\/]Git[\\/](?:cmd|mingw64[\\/]bin)[\\/]git\.exe$/iu.test(
                program[0]!,
              )
            : program[0] !== '/usr/bin/git')
        )
          return;
        const repository = (await localGitConfiguration(cwd, program[0]!, request.signal))?.stamp;
        if (!repository) return;
        return {
          prefix: argv.slice(0, 2),
          environmentDigest: digest({
            execution: digestShellCommand(
              request,
              { ...value, command: '' },
              directory,
              undefined,
              undefined,
            ),
            program,
            repository,
          }),
        };
      },
    };
  } catch (error) {
    input.signal?.throwIfAborted();
    if (error instanceof AgentError) throw error;
    throw new AgentError('shell_asset_unavailable');
  }
}
export { warmNativeGitBash } from './shell-assets';
export { createShellCommandPolicy, staticShellStatements } from './shell-command-policy';
export { readOnlySearchCommand } from './shell-search';
