import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { artifactRelativePath } from '../artifact-port';
import { checkArtifactAddress } from '../artifact-publication';
import { acceptedScopeLeaves } from '../execution-runtime/authority';
import { consumeGrant } from '../execution-runtime/grants';
import {
  type HostShellExecutionScope,
  type HostShellExecutionScopeResolver,
  resolveHostShellExecutionScope,
} from '../execution-runtime/sandbox';
import { compileProfile, confinedProfile } from '../execution-runtime/seatbelt';
import { installationFile, toolchainRoots } from '../execution-runtime/toolchain';
import { type JobContext, JobStartError } from '../extensions';
import { isWorkingInputRecord } from '../input-working-files';
import type { FileSelection } from '../permissions/direct-process';
import { projectOperation } from '../permissions/shell-invocation';
import type { ShellAccess } from '../shell-access';
import { createWorkspaceFiles } from '../tools/files';
import { inspectWorktreeExecutionRoot } from '../tools/git-worktree/execution-root';
import { isSessionOutputName } from '../tools/session-output-path';
import type { PreparedMacosShellLaunch } from './confined-preparation';
import {
  desktopLaunch,
  desktopProof,
  fullDesktopDispatch,
  hasDesktopGrant,
} from './desktop-application';
import {
  launchIdentity,
  launchIdentityAsync,
  removeRuntimeTemp,
  verifyLaunchIdentities,
} from './launch-identity';
import { materialize, projectInputs } from './node-project';
import { commitProject, projectTree } from './project-commit';
import { captureProtectedFiles } from './protected-files';
import { captureReadOnlySource } from './read-only-source';
import { creationParents } from './shell-access';

export interface MacosHostPaths {
  /** Trusted host plan. Never inferred from shell command text. */
  readonly projectPublication?: import('./shell-scratch').ProjectPublicationScope;
  readonly resourceRoot?: string;
  readonly selectedInputs?: (
    context: Pick<JobContext, 'executionId' | 'sessionId' | 'rootWorkCommandId' | 'signal'>,
  ) => Promise<
    readonly { working: import('../input-working-files').WorkingInputRecord; hash: string }[]
  >;
  readonly scratchOnly?: boolean;
  readonly workspaceReadOnly?: boolean;
  readonly isolatedTest?: boolean;
  readonly operands?: FileSelection;
  readonly publicNetworkOnly?: boolean;
  readonly access?: ShellAccess;
  readonly accessParents?: ReturnType<typeof creationParents>;
  readonly publicationTarget?: string;
  readonly cwd: string;
  readonly workspaceRoot?: string;
  readonly worktreeRoots?: readonly { path: string; dev: string; ino: string }[];
  readonly checkoutMarkers?: readonly string[];
  readonly inspection?: { project: string; repositoryRevision: string };
  readonly checkout?: {
    action: 'create' | 'write';
    target: string;
    command: string;
    anchor: { dev: string; ino: string; birthtimeNs: string };
  };
  readonly managedWrites?: (
    context: JobContext,
  ) => { target: string; parents: string[]; commonDir: string } | undefined;
  /** Fixed trusted worker grant, identity-bound before launch. */
  readonly additionalWritableRoots?: readonly string[];
  /** Exact original Profile Skill tree selected by the trusted verifier after source revalidation. */
  readonly readOnlySourceRoot?: string;
  readonly controlBase: string;
  readonly macosGui?: true;
  readonly desktopCli?: string;
  readonly protectedRoots: readonly string[];
  readonly protectedFiles?: readonly string[];
  readonly bundledRuntime?: NonNullable<
    import('../permissions/shell-options').ShellConfigurationOptions['host']
  >['bundledRuntime'];
  readonly readonlyAssets?: readonly string[];
  readonly runtimeReadOnlyRoots?: readonly string[];
  readonly scratch?: import('./shell-scratch').ShellScratch;
  readonly temporaryRoot?: string;
  readonly trustedExecutables?: readonly string[];
  /** Trusted host selection from the actual dispatched authorization, never command JSON. */
  readonly executionScope?: HostShellExecutionScope | HostShellExecutionScopeResolver;
  readonly filesystemScope:
    | 'workspace_write'
    | 'full_access'
    | ((context: JobContext) => 'workspace_write' | 'full_access');
}
const within = (root: string, path: string) => {
  const value = relative(root, path);
  return !isAbsolute(value) && value !== '..' && !value.startsWith(`..${sep}`);
};
function ancestors(path: string) {
  const result: string[] = [];
  for (let current = path; ; current = dirname(current)) {
    result.push(current);
    if (dirname(current) === current) return result;
  }
}

export function captureMacosHostLaunch(
  options: MacosHostPaths & { env?: Readonly<Record<string, string>> },
  binaries: readonly string[],
) {
  if (process.platform !== 'darwin') throw Error('host_shell_platform_unsupported');
  const runtimeAssets = [
    ...(options.readonlyAssets ?? []),
    ...(options.bundledRuntime?.assets ?? []),
  ];
  const runtimeRoots = [
    ...(options.runtimeReadOnlyRoots ?? []),
    ...(options.bundledRuntime?.roots ?? []),
  ];
  if (
    [
      options.protectedRoots,
      options.additionalWritableRoots ?? [],
      options.protectedFiles ?? [],
      runtimeAssets,
      runtimeRoots,
    ].some((paths) => paths.length > 128)
  )
    throw Error('host_shell_paths_invalid');
  const cwd = launchIdentity(options.cwd);
  const workspace = launchIdentity(options.workspaceRoot ?? options.cwd);
  const writable = (options.additionalWritableRoots ?? []).map((path) => launchIdentity(path));
  const linkedReads: ReturnType<typeof launchIdentity>[] = [];
  const checkout = options.checkout;
  const editing = checkout?.action === 'write';
  const boundary = checkout && (editing ? checkout.target : dirname(checkout.target));
  const anchor = boundary && launchIdentity(boundary);
  if (
    checkout &&
    (!anchor ||
      anchor.canonical !== boundary ||
      (editing && cwd.canonical !== checkout.target) ||
      anchor.inode !== checkout.anchor.ino ||
      anchor.device !== checkout.anchor.dev ||
      String(lstatSync(anchor.canonical, { bigint: true }).birthtimeNs) !==
        checkout.anchor.birthtimeNs)
  )
    throw Error('worktree_authorization_changed');
  for (const { path, dev, ino } of options.worktreeRoots ?? []) {
    const bound = launchIdentity(path);
    if (bound.canonical !== path || bound.device !== dev || bound.inode !== ino)
      throw Error('worktree_authorization_changed');
    if (options.workspaceReadOnly) linkedReads.push(bound);
    else writable.push(bound);
  }
  const control = launchIdentity(options.controlBase);
  const resources = options.resourceRoot ? launchIdentity(options.resourceRoot) : undefined;
  if (resources && resources.canonical !== options.resourceRoot)
    throw Error('invalid_resource_root');
  const protectedRoots = [...new Set(options.protectedRoots)].map((path) => launchIdentity(path));
  const tempBase = launchIdentity(options.temporaryRoot ?? tmpdir());
  const privateFiles = captureProtectedFiles(options.protectedFiles ?? []);
  const sourceProjection = captureReadOnlySource({
    cwd,
    workspace,
    control,
    protectedRoots,
    readOnlySourceRoot: options.readOnlySourceRoot,
  });
  if (
    protectedRoots.some(
      (root) =>
        [workspace, ...writable, ...linkedReads].some((directory) =>
          within(root.canonical, directory.canonical),
        ) ||
        (within(root.canonical, cwd.canonical) && !sourceProjection),
    )
  )
    throw Error('host_shell_workspace_protected');
  const readonly = runtimeRoots.map((path) => launchIdentity(path));
  const assets = [...new Set([...binaries, '/usr/bin/sandbox-exec', ...runtimeAssets])].map(
    (path) => launchIdentity(path, !lstatSync(realpathSync.native(path)).isDirectory()),
  );
  // Trusted executables remain identity-bound. Only explicit host limits deny
  // writes to their paths; ordinary Full does not seal their parent directories.
  const readonlyAssetPaths = new Set(runtimeAssets.map((path) => realpathSync.native(path)));
  const readonlyAssets = assets.filter((asset) => readonlyAssetPaths.has(asset.canonical));
  const installations = new Map<string, string>();
  const toolchains = toolchainRoots(
    options.env?.PATH,
    [
      workspace.canonical,
      ...writable.map((root) => root.canonical),
      control.canonical,
      ...protectedRoots.map((root) => root.canonical),
      ...privateFiles.deniedPaths,
    ],
    options.env,
    installations,
  ).map((path) => launchIdentity(path));
  const bindings = [
    ...toolchains,
    cwd,
    workspace,
    ...writable,
    ...linkedReads,
    control,
    ...(resources ? [resources] : []),
    ...(anchor ? [anchor] : []),
    tempBase,
    ...protectedRoots,
    ...readonly,
    ...assets,
    ...privateFiles.files.map((file) => file.parent),
    ...(sourceProjection ? [sourceProjection.source, ...sourceProjection.ancestors] : []),
  ];
  if (bindings.length - toolchains.length > 190) throw Error('host_shell_paths_invalid');
  // A protected child can live inside the Workspace. Protect its actual ancestor
  // identities from rename/unlink as well, without denying writes to siblings.
  const renameProtected = [
    ...new Set(
      [
        ...protectedRoots,
        ...(resources ? [resources] : []),
        ...readonly,
        ...readonlyAssets,
        ...(sourceProjection ? [sourceProjection.source] : []),
      ]
        .flatMap((fact) =>
          ancestors(fact.digest === null ? fact.canonical : dirname(fact.canonical)),
        )
        .concat(privateFiles.deniedPaths.flatMap((path) => ancestors(dirname(path)))),
    ),
  ];
  const system = [
    '/System',
    '/bin',
    '/sbin',
    '/usr/bin',
    '/usr/sbin',
    '/usr/lib',
    '/usr/libexec',
    '/Library/Developer',
    '/Library/Fonts',
    '/usr/local/bin',
    '/usr/local/lib',
    '/usr/local/share',
    '/Applications/Xcode.app',
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/opt/homebrew/Cellar',
    '/opt/homebrew/opt',
    '/opt/homebrew/lib',
    '/opt/local/bin',
    '/opt/local/sbin',
    '/opt/local/lib',
  ]
    .filter(existsSync)
    .map((path) => realpathSync.native(path));
  system.push(...toolchains.map((root) => root.canonical));
  // Homebrew Node opens its compiled-in OpenSSL configuration before running
  // any project script. Admit only that regular file, never its etc directory.
  const nodeConfigs = () =>
    ['/opt/homebrew', '/usr/local'].flatMap((prefix) => {
      const path = join(prefix, 'etc/openssl@3/openssl.cnf');
      try {
        const file = lstatSync(path);
        return file.isFile() &&
          file.nlink === 1 &&
          realpathSync.native(path) === path &&
          !within(workspace.canonical, path)
          ? [path]
          : [];
      } catch {
        return [];
      }
    });
  return (command: string, shell: string, context: JobContext): PreparedMacosShellLaunch => {
    verifyLaunchIdentities(bindings);
    if (
      options.inspection &&
      (!options.workspaceReadOnly ||
        checkout ||
        workspace.canonical !== cwd.canonical ||
        inspectWorktreeExecutionRoot(options.inspection.project, cwd.canonical)
          .repositoryRevision !== options.inspection.repositoryRevision)
    )
      throw Error('worktree_authorization_changed');
    if (
      checkout &&
      (context.dispatchAuthorization?.directApproval !== 'human' ||
        command !== checkout.command ||
        (!editing && lstatSync(checkout.target, { throwIfNoEntry: false })))
    )
      throw Error('worktree_authorization_changed');
    privateFiles.verify();
    const accepted = resolveHostShellExecutionScope(
      options.executionScope,
      options.filesystemScope,
      context,
    );
    const approved = consumeGrant(context);
    if (
      checkout &&
      (approved ||
        accepted.gui ||
        accepted.network !== 'none' ||
        accepted.filesystem !== 'workspace_write' ||
        options.access ||
        options.managedWrites?.(context))
    )
      throw Error('worktree_authorization_changed');
    const recovery = approved?.grant;
    const output = approved?.output;
    if (output) {
      verifyLaunchIdentities([output]);
      if (readdirSync(output.canonical).length) throw Error('shell_recovery_output_exists');
    }
    const recoveryOutput = output?.canonical;
    const outputPaths = output ? [output.canonical] : [];
    const launchBindings = output ? [...bindings, output] : bindings;
    const native = recovery?.kind === 'native';
    const local = recovery?.kind === 'seatbelt' ? recovery : undefined;
    if (
      recovery &&
      (options.access ||
        accepted.gui ||
        accepted.filesystem !== 'workspace_write' ||
        accepted.network !== 'none' ||
        options.workspaceReadOnly ||
        options.publicationTarget ||
        options.operands ||
        !acceptedScopeLeaves(context, 'shell.command').every((l) => l.mode === 'auto'))
    )
      throw Error('invalid_shell_recovery');
    if (
      native &&
      (protectedRoots.length ||
        privateFiles.deniedPaths.length ||
        sourceProjection ||
        options.readonlyAssets?.length ||
        options.runtimeReadOnlyRoots?.length ||
        ((readonlyAssets.length || readonly.length) &&
          recovery.bundledRuntimeAccess !== 'current_user') ||
        writable.length ||
        options.isolatedTest)
    )
      throw Error('native_shell_recovery_unavailable');
    const access = options.access;
    if (access?.service || access?.read_paths || access?.network === 'preview')
      throw Error('preview_requires_host');
    if (
      access &&
      (accepted.gui ||
        (access.network && accepted.network !== 'internet') ||
        (access.write_paths && accepted.filesystem !== 'full_access'))
    )
      throw Error('shell_access_unavailable');
    const scope: HostShellExecutionScope = native
      ? { filesystem: 'full_access', network: 'internet' }
      : local?.network === 'public_https'
        ? { filesystem: 'workspace_write', network: 'internet' }
        : access
          ? {
              filesystem: 'workspace_write' as const,
              network: access.network ? ('internet' as const) : ('none' as const),
            }
          : accepted;
    const parents = creationParents(access);
    if (options.accessParents) verifyLaunchIdentities(options.accessParents);
    const filesystem = scope.filesystem;
    const publication = options.publicationTarget;
    if (
      publication !== undefined &&
      (options.scratchOnly ||
        !isSessionOutputName(publication) ||
        !/\.(docx|xlsx|pptx|pdf)$/iu.test(publication))
    )
      throw Error('publication_target_invalid');
    const readOnly = options.workspaceReadOnly;
    if (
      readOnly &&
      (publication !== undefined ||
        options.scratchOnly ||
        !within(workspace.canonical, cwd.canonical))
    )
      throw Error('readonly_scope_unavailable');
    const publicationScope = options.projectPublication ?? options.scratch;
    const operands = options.operands;
    if (
      operands &&
      (!acceptedScopeLeaves(context, 'shell.command').every((l) => l.mode === 'auto') ||
        !publicationScope ||
        options.isolatedTest)
    )
      throw Error('invalid_operand_scope');
    const testView = options.isolatedTest || !!operands;
    const operation = options.isolatedTest ? projectOperation(command) : undefined;
    const writing =
      operation?.kind === 'write' &&
      !!publicationScope &&
      acceptedScopeLeaves(context, 'shell.command').some((leaf) => leaf.mode === 'auto');
    if (
      testView &&
      ((!operands && operation?.kind !== 'check' && !writing) ||
        readOnly ||
        publication !== undefined ||
        options.scratchOnly ||
        cwd.canonical !== workspace.canonical)
    )
      throw Error('project_view_invalid');
    const isolated =
      testView || readOnly || publication !== undefined || (options.scratchOnly && !native);
    if (isolated && (scope.gui || scope.network !== 'none' || filesystem !== 'workspace_write'))
      throw Error('scratch_scope_unavailable');
    const broker = options.publicNetworkOnly || access?.network === 'public';
    if (access && (isolated || (broker && access.network === 'localhost')))
      throw Error('shell_access_unavailable');
    if (broker && (scope.gui || scope.network !== 'internet' || filesystem !== 'workspace_write'))
      throw Error('egress_scope_invalid');
    const desktop = scope.gui && options.desktopCli ? desktopProof(context) : undefined;
    if (
      scope.gui &&
      (options.macosGui !== true ||
        !desktop ||
        (context.dispatchAuthorization?.directApproval !== 'human' &&
          !hasDesktopGrant(context, desktop) &&
          !fullDesktopDispatch(context)) ||
        protectedRoots.length ||
        privateFiles.deniedPaths.length ||
        writable.length ||
        sourceProjection)
    )
      throw Error('macos_gui_shell_unavailable');
    // Keep a short private TMPDIR for native SDKs and nested test runners:
    // Unix socket names may not fit under a deep profile staging directory.
    const temp = realpathSync.native(
      mkdtempSync(
        native
          ? '/private/tmp/kite-native-'
          : join(tempBase.canonical, `kite-host-job-${randomBytes(10).toString('hex')}-`),
      ),
    );
    chmodSync(temp, 0o700);
    const runtimeTemp = launchIdentity(temp);
    // A persistent staging base may already be inside the Workspace. Only the
    // freshly allocated child is writable/owned; never accept a Workspace ancestor.
    if (within(temp, workspace.canonical)) throw Error('shell_runtime_temp_overlaps_workspace');
    const cleanup = () => removeRuntimeTemp(runtimeTemp);
    try {
      if (desktop) {
        const { assets: programs, ...launch } = desktopLaunch(
          command,
          options.desktopCli,
          desktop,
          temp,
          workspace.canonical,
        );
        return {
          ...launch,
          temp,
          identities: [...bindings, ...programs, runtimeTemp],
          runtimeTemp,
          hostScope: scope,
          cleanup,
        };
      }
      const scratch =
        testView || readOnly
          ? undefined
          : options.scratch?.directory(context.sessionId, workspace.canonical, tempBase.canonical);
      if (options.scratchOnly && (!scratch || scratch.root.canonical !== cwd.canonical))
        throw Error('scratch_scope_unavailable');
      if (native)
        return {
          scratch,
          recoveryGrant: recovery,
          recoveryOutput,
          executable: realpathSync.native(shell),
          argv: ['-c', command],
          cwd: cwd.canonical,
          temp,
          identities: [...launchBindings, runtimeTemp, ...(scratch ? [scratch.root] : [])],
          runtimeTemp,
          preserveHostHome: true,
          hostScope: scope,
          cleanup,
        };
      const scratchRoots = scratch ? [scratch.root.canonical] : [];
      const sourceAncestors =
        sourceProjection?.ancestors
          .filter((a) => protectedRoots.some((r) => within(r.canonical, a.canonical)))
          .map((a) => a.canonical) ?? [];
      const managed = filesystem === 'workspace_write' && options.managedWrites?.(context);
      if (
        isolated &&
        ((!testView &&
          !readOnly &&
          (!scratch || (!publication && scratch.root.canonical !== cwd.canonical))) ||
          managed ||
          sourceProjection ||
          writable.length)
      )
        throw Error('scratch_scope_unavailable');
      const roots = readonly.map((r) => r.canonical);
      const privateRoots = [
        ...protectedRoots.map((r) => r.canonical),
        ...(options.resourceRoot ? [options.resourceRoot] : []),
      ];
      const files = assets.filter((a) => a.digest !== null).map((a) => a.canonical);
      const dirs = assets.filter((a) => a.digest === null).map((a) => a.canonical);
      const read = local?.installationRead;
      let extra: ReturnType<typeof launchIdentity> | undefined;
      if (read) {
        const root = [...installations].find(([, selector]) => selector === read.selector)?.[0];
        if (
          !root ||
          !(options.scratchOnly || (options.isolatedTest && !writing)) ||
          local.network !== 'none' ||
          local.executableTemp
        )
          throw Error('installation_scope_changed');
        const target = join(root, read.name);
        if (installationFile(installations, target)?.identity !== read.identity)
          throw Error('installation_scope_changed');
        extra = launchIdentity(target, true);
        if (
          extra.canonical !== target ||
          installationFile(installations, target)?.identity !== read.identity
        )
          throw Error('installation_scope_changed');
      }
      const publish = publication ? join(workspace.canonical, publication) : undefined;
      const compile = (port = 0, bases: string[] = []) =>
        isolated
          ? confinedProfile(
              testView || readOnly ? temp : scratch!.root.canonical,
              temp,
              [
                ...roots,
                ...system,
                ...(readOnly
                  ? [workspace.canonical, ...linkedReads.map((root) => root.canonical)]
                  : []),
              ],
              files,
              privateRoots,
              privateFiles.deniedPaths,
              privateFiles.missingParents,
              {
                maps: [...system, ...roots],
                resourceRoot: options.resourceRoot,
                selectedFiles: options.resourceRoot && !options.scratchOnly ? bases : undefined,
                ...(readOnly && options.checkoutMarkers
                  ? { metadata: [...options.checkoutMarkers] }
                  : {}),
                ...(testView && !operands && /(?:^|&&)\s*node /u.test(command)
                  ? { readFiles: nodeConfigs() }
                  : {}),
                ...(extra ? { readFiles: [extra.canonical] } : {}),
                ...(options.scratchOnly && bases.length
                  ? { readFiles: bases, metadata: [...new Set(bases.flatMap(ancestors))] }
                  : {}),
                loopback: local?.network === 'local_ip',
                localConnect: local?.network === 'localhost',
                executableTemp: local?.executableTemp,
                ...(publish
                  ? {
                      publish,
                      readFiles: [workspace.canonical, ...bases],
                      metadata: [
                        ...new Set([
                          ...ancestors(workspace.canonical),
                          publish,
                          ...bases.flatMap(ancestors),
                        ]),
                      ],
                    }
                  : {}),
              },
            )
          : compileProfile(
              {
                fork: true,
                full: filesystem === 'full_access',
                executableTemp: local?.executableTemp ? temp : undefined,
                network:
                  local?.network === 'local_ip'
                    ? 'loopback'
                    : local?.network === 'localhost'
                      ? 'localhost'
                      : broker
                        ? 'proxy'
                        : scope.network === 'none'
                          ? 'none'
                          : access?.network === 'localhost'
                            ? 'localhost'
                            : 'internet',
                ...(broker
                  ? {
                      reads: [
                        workspace.canonical,
                        temp,
                        ...outputPaths,
                        ...scratchRoots,
                        ...system,
                        ...roots,
                        ...dirs,
                        '/private/etc/ssl',
                      ],
                      readFiles: [
                        ...files,
                        '/dev/null',
                        '/dev/urandom',
                        '/dev/random',
                        '/private/var/select/sh',
                        // Apple command-line shims resolve the selected developer tools here.
                        '/private/var/db/xcode_select_link',
                        '/private/var/select/developer_dir',
                        '/Library/Preferences/com.apple.dt.Xcode.plist',
                      ],
                      metadata: [
                        ...system,
                        workspace.canonical,
                        temp,
                        ...outputPaths,
                        ...scratchRoots,
                        ...roots,
                        ...assets.map((a) => a.canonical),
                      ].flatMap(ancestors),
                      hidden: ['.git', '.ssh', '.env', '.aws', '.npmrc', '.netrc'].map((name) =>
                        join(workspace.canonical, name),
                      ),
                    }
                  : {}),
                maps: [workspace.canonical, ...system, ...roots, ...dirs],
                executables: files,
                writes: [
                  ...(editing ? [] : [workspace.canonical, ...writable.map((r) => r.canonical)]),
                  ...(checkout ? [checkout.target] : []),
                  ...outputPaths,
                  temp,
                  ...scratchRoots,
                ],
                create: access?.write_paths,
                locked: [
                  ...readonlyAssets.filter((a) => a.digest === null).map((a) => a.canonical),
                  ...roots,
                  ...(sourceProjection ? [sourceProjection.source.canonical] : []),
                ],
                lockedFiles: readonlyAssets
                  .filter((a) => a.digest !== null)
                  .map((a) => a.canonical),
                privateRoots,
                resourceRoot: options.resourceRoot,
                selectedFiles: options.resourceRoot && !options.scratchOnly ? bases : undefined,
                deniedFiles: [...privateFiles.deniedPaths],
                missing: [...privateFiles.missingParents],
                ancestors: renameProtected,
                temp: [temp, ...scratchRoots, ...outputPaths],
                source: sourceProjection?.source.canonical,
                sourceAncestors,
                ...(managed
                  ? {
                      managed: [managed.target, managed.commonDir],
                      managedParents: managed.parents,
                    }
                  : {}),
              },
              port,
            );
      const profile = compile();
      if (Buffer.byteLength(profile) > 128 * 1024) throw Error('host_shell_profile_too_large');
      const launch: PreparedMacosShellLaunch = {
        installations:
          options.scratchOnly || (options.isolatedTest && !writing) ? installations : undefined,
        executable: '/usr/bin/sandbox-exec',
        argv: ['-p', profile, realpathSync.native(shell), '-c', command],
        cwd: testView ? join(temp, 'project') : publication ? temp : cwd.canonical,
        temp,
        scratch,
        identities: [
          ...launchBindings,
          ...(extra ? [extra] : []),
          ...parents,
          runtimeTemp,
          ...(scratch ? [scratch.root] : []),
        ],
        runtimeTemp,
        profileDigest: createHash('sha256').update(profile).digest('hex'),
        preserveHostHome: !isolated && !broker,
        hostScope: local && local.network !== 'none' ? { ...scope, network: 'internet' } : scope,
        ...(local ? { recoveryGrant: local, recoveryOutput } : {}),
        ...(local && local.network !== 'none'
          ? {
              networkAccess: local.network === 'public_https' ? ('public' as const) : local.network,
            }
          : {}),
        ...(broker
          ? { networkAccess: 'public' as const }
          : access?.network
            ? { networkAccess: access.network }
            : {}),
        cleanup,
      };
      const selectedInputs = options.selectedInputs;
      // Bind the original Job's selected files independently of Shell syntax.
      // Explicit network/access grants and replacement launches do not inherit them.
      if (
        selectedInputs &&
        !recovery &&
        !managed &&
        !checkout &&
        !access &&
        !broker &&
        !publication &&
        !sourceProjection &&
        !scope.gui &&
        within(workspace.canonical, cwd.canonical) &&
        context.dispatchAuthorization?.revision &&
        acceptedScopeLeaves(context, 'shell.command').every(
          (leaf) => scope.network === 'none' || leaf.mode === 'full',
        )
      )
        launch.prepareInputs = async () => {
          const inputs = await selectedInputs(context);
          context.signal.throwIfAborted();
          if (!inputs.length) return;
          if (!resources) throw Error('shell_input_changed');
          const root = resources;
          const files = createWorkspaceFiles({
            root: root.canonical,
            expectedRootIdentity: { dev: root.device, ino: root.inode },
            strictReads: true,
            protectReads: true,
          });
          try {
            const paths = new Set<string>();
            for (const { working: input, hash } of inputs) {
              context.signal.throwIfAborted();
              // Only a host-bound working file may be a literal read. Never grant
              // the input directory, the Artifact store or executable mappings.
              const name = input.workingRelativePath;
              if (
                input.state !== 'bound' ||
                !isWorkingInputRecord(input) ||
                resolve(fileURLToPath(input.resourceRootUri)) !== root.canonical ||
                input.rootIdentity.device !== root.device ||
                input.rootIdentity.inode !== root.inode
              )
                throw Error('shell_input_changed');
              const path = checkArtifactAddress(root.canonical, hash, name);
              const { file } = await files.inspectIdentity(artifactRelativePath(hash));
              if (
                !file ||
                file.device !== input.fileIdentity.device ||
                file.inode !== input.fileIdentity.inode
              )
                throw Error('shell_input_changed');
              const address = join(root.canonical, name);
              const verified = paths.has(path);
              paths.add(address);
              if (verified) continue;
              const fact = await launchIdentityAsync(path, true, context.signal);
              if (
                fact.canonical !== path ||
                fact.digest !== hash ||
                fact.device !== file.device ||
                fact.inode !== file.inode
              )
                throw Error('shell_input_changed');
              paths.add(path);
              launch.identities.push(fact);
            }
            const selected = compile(0, [...paths]);
            if (Buffer.byteLength(selected) > 128 * 1024 || launch.identities.length > 200)
              throw Error('shell_input_changed');
            launch.argv[1] = selected;
            launch.profileDigest = createHash('sha256').update(selected).digest('hex');
            launch.hasSelectedInputs = true;
          } catch (cause) {
            context.signal.throwIfAborted();
            throw Error('shell_input_changed', { cause });
          } finally {
            await files.close();
          }
        };
      if (publish)
        launch.bindDocumentBases = (paths) => {
          // Only the host's checkout snapshot supplies these relative names. Never
          // derive grants from the helper's mutable job files or its arguments.
          const bases = paths.map((path) => {
            if (!path.split(sep).every(isSessionOutputName)) throw Error('document_base_invalid');
            return join(workspace.canonical, path);
          });
          const selected = compile(0, bases);
          if (Buffer.byteLength(selected) > 128 * 1024) throw Error('host_shell_profile_too_large');
          launch.argv[1] = selected;
          launch.profileDigest = createHash('sha256').update(selected).digest('hex');
        };
      if (testView)
        launch.prepareView = async (signal) => {
          const excluded = [
            ...(options.resourceRoot ? [options.resourceRoot] : []),
            ...protectedRoots.map((root) => root.canonical),
            ...privateFiles.deniedPaths,
            control.canonical,
            tempBase.canonical,
            ...readonly.map((root) => root.canonical),
          ];
          const before = await projectTree(
            workspace,
            launch.cwd,
            excluded,
            signal,
            operands,
            publicationScope?.publishedDatabases,
          );
          const task = operation?.task;
          // An adjacent private node_modules is visible through ordinary module
          // resolution and never enters the set eligible for publication.
          if (
            !operands &&
            (task || /^(?:node|bun) /u.test(command)) &&
            existsSync(join(workspace.canonical, 'node_modules'))
          ) {
            const { files } = await projectInputs(workspace, excluded, signal);
            await materialize(
              temp,
              new Map([...files].filter(([name]) => name.startsWith('node_modules/'))),
              signal,
            );
          }
          if (writing || operands) {
            const view = launchIdentity(launch.cwd);
            launch.identities.push(view);
            const protectedPaths = excluded
              .filter((path) => within(workspace.canonical, path))
              .map((path) => relative(workspace.canonical, path));
            launch.settleView = (mode, observeRevisions) =>
              commitProject({
                inspectOnly: mode === 'inspect',
                observeRevisions,
                root: workspace,
                control,
                before,
                selection: operands,
                task,
                view,
                signal,
                protectedPaths,
                executionId: context.executionId,
                checkPublication: () => publicationScope!.checkPublication(),
                publishedDatabases: publicationScope!.publishedDatabases,
              });
          }
        };
      if (broker)
        launch.bindEgress = (port) => {
          if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('egress_invalid');
          const selected = compile(port);
          if (selected === profile) throw Error('egress_unavailable');
          launch.argv[1] = selected;
          launch.profileDigest = createHash('sha256').update(selected).digest('hex');
        };
      return launch;
    } catch (error) {
      cleanup();
      // No supervisor exists yet. A failed integrity check is a confirmed non-start.
      if (local?.installationRead)
        throw new JobStartError(undefined, 'shell_review_target_changed', { cause: error });
      if (desktop) throw new JobStartError(undefined, 'desktop_launch_verification_failed');
      throw error;
    }
  };
}
