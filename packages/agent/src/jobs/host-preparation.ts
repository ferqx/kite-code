import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { type JobContext, JobStartError } from '../extensions';
import { processDirectories, processProxyRule } from '../files-native-binding';
import { acceptedScopeLeaves } from '../permissions/shell-dispatch-scope';
import type { ShellAccess } from '../shell-access';
import { isSessionOutputName } from '../tools/session-output-path';
import type { PreparedMacosShellLaunch } from './confined-preparation';
import {
  desktopLaunch,
  desktopProof,
  fullDesktopDispatch,
  hasDesktopGrant,
} from './desktop-application';
import { launchIdentity, removeRuntimeTemp, verifyLaunchIdentities } from './launch-identity';
import { type OperandView, prepareOperands } from './operand-view';
import { commitProject } from './project-commit';
import { projectScript, projectTest, projectTree } from './project-view';
import { captureProtectedFiles } from './protected-files';
import { captureReadOnlySource } from './read-only-source';
import { confinedProfile, SEATBELT_BASE_POLICY } from './seatbelt';
import { creationParents, networkProfile } from './shell-access';
import {
  type HostShellExecutionScope,
  type HostShellExecutionScopeResolver,
  resolveHostShellExecutionScope,
} from './shell-scope';

export interface MacosHostPaths {
  /** Trusted host plan. Never inferred from shell command text. */
  readonly scratchOnly?: boolean;
  readonly workspaceReadOnly?: boolean;
  readonly isolatedTest?: boolean;
  readonly operands?: OperandView;
  readonly publicNetworkOnly?: boolean;
  readonly access?: ShellAccess;
  readonly accessParents?: ReturnType<typeof creationParents>;
  readonly publicationTarget?: string;
  readonly cwd: string;
  readonly workspaceRoot?: string;
  readonly worktreeRoots?: readonly { path: string; dev: string; ino: string }[];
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
const quote = (path: string) => `"${path.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
const subpath = (path: string) => `(subpath ${quote(path)})`;
const literal = (path: string) => `(literal ${quote(path)})`;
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

export function captureMacosHostLaunch(options: MacosHostPaths, binaries: readonly string[]) {
  if (process.platform !== 'darwin') throw Error('host_shell_platform_unsupported');
  if (
    [
      options.protectedRoots,
      options.additionalWritableRoots ?? [],
      options.protectedFiles ?? [],
      options.readonlyAssets ?? [],
      options.runtimeReadOnlyRoots ?? [],
    ].some((paths) => paths.length > 128)
  )
    throw Error('host_shell_paths_invalid');
  const cwd = launchIdentity(options.cwd);
  const workspace = launchIdentity(options.workspaceRoot ?? options.cwd);
  const writable = (options.additionalWritableRoots ?? []).map((path) => launchIdentity(path));
  for (const { path, dev, ino } of options.worktreeRoots ?? []) {
    const bound = launchIdentity(path);
    if (bound.canonical !== path || bound.device !== dev || bound.inode !== ino)
      throw Error('worktree_authorization_changed');
    writable.push(bound);
  }
  const control = launchIdentity(options.controlBase);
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
        [workspace, ...writable].some((directory) => within(root.canonical, directory.canonical)) ||
        (within(root.canonical, cwd.canonical) && !sourceProjection),
    )
  )
    throw Error('host_shell_workspace_protected');
  const readonly = (options.runtimeReadOnlyRoots ?? []).map((path) => launchIdentity(path));
  const assets = [
    ...new Set([...binaries, '/usr/bin/sandbox-exec', ...(options.readonlyAssets ?? [])]),
  ].map((path) => launchIdentity(path, !lstatSync(realpathSync.native(path)).isDirectory()));
  // Trusted executables remain identity-bound. Only explicit host limits deny
  // writes to their paths; ordinary Full does not seal their parent directories.
  const readonlyAssetPaths = new Set(
    (options.readonlyAssets ?? []).map((path) => realpathSync.native(path)),
  );
  const readonlyAssets = assets.filter((asset) => readonlyAssetPaths.has(asset.canonical));
  const bindings = [
    cwd,
    workspace,
    ...writable,
    control,
    tempBase,
    ...protectedRoots,
    ...readonly,
    ...assets,
    ...privateFiles.files.map((file) => file.parent),
    ...(sourceProjection ? [sourceProjection.source, ...sourceProjection.ancestors] : []),
  ];
  if (bindings.length > 190) throw Error('host_shell_paths_invalid');
  // A protected child can live inside the Workspace. Protect its actual ancestor
  // identities from rename/unlink as well, without denying writes to siblings.
  const renameProtected = [
    ...new Set(
      [
        ...protectedRoots,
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
  return (command: string, shell: string, context: JobContext): PreparedMacosShellLaunch => {
    verifyLaunchIdentities(bindings);
    privateFiles.verify();
    const accepted = resolveHostShellExecutionScope(
      options.executionScope,
      options.filesystemScope,
      context,
    );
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
    const scope: HostShellExecutionScope = access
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
    const operands = options.operands;
    if (
      operands &&
      (!acceptedScopeLeaves(context, 'shell.command').every((l) => l.mode === 'auto') ||
        !options.scratch ||
        options.isolatedTest)
    )
      throw Error('invalid_operand_scope');
    const testView = options.isolatedTest || !!operands;
    const writing =
      !!testView &&
      projectScript(command) &&
      !!options.scratch &&
      acceptedScopeLeaves(context, 'shell.command').some((leaf) => leaf.mode === 'auto');
    if (
      testView &&
      ((!operands && !projectTest(command) && !writing) ||
        readOnly ||
        publication !== undefined ||
        options.scratchOnly ||
        cwd.canonical !== workspace.canonical)
    )
      throw Error('project_view_invalid');
    const isolated = testView || readOnly || publication !== undefined || options.scratchOnly;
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
        (context.dispatchAuthorization?.directApproval !== 'human' &&
          !(
            context.dispatchAuthorization?.acceptedGrant?.contractId === 'builtin.gui.session' &&
            acceptedScopeLeaves(context, 'shell.command').every(
              (leaf) => leaf.macosGui && leaf.guiCommandGrant,
            )
          ) &&
          !(desktop && (hasDesktopGrant(context, desktop) || fullDesktopDispatch(context)))) ||
        protectedRoots.length ||
        privateFiles.deniedPaths.length ||
        writable.length ||
        sourceProjection)
    )
      throw Error('macos_gui_shell_unavailable');
    const temp = realpathSync.native(mkdtempSync(join(tempBase.canonical, 'kite-host-job-')));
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
      if (scope.gui)
        return {
          executable: realpathSync.native(shell),
          argv: ['-c', command],
          cwd: cwd.canonical,
          temp,
          identities: [...bindings, runtimeTemp],
          runtimeTemp,
          preserveHostHome: true,
          hostScope: scope,
          cleanup,
        };
      const scratch =
        testView || readOnly
          ? undefined
          : options.scratch?.directory(context.sessionId, workspace.canonical, tempBase.canonical);
      const scratchRoots = scratch ? [scratch.root.canonical] : [];
      const assetFilters = assets.map((asset) =>
        asset.digest === null ? subpath(asset.canonical) : literal(asset.canonical),
      );
      const readonlyFilters = [
        ...readonlyAssets.map((asset) =>
          asset.digest === null ? subpath(asset.canonical) : literal(asset.canonical),
        ),
        ...readonly.map((root) => subpath(root.canonical)),
        ...(sourceProjection ? [subpath(sourceProjection.source.canonical)] : []),
      ];
      // Denies retain precedence. Only this original tree and exact ancestor
      // metadata escape the private read deny; ancestors still cannot be listed.
      const sourceAncestors =
        sourceProjection?.ancestors
          .filter((ancestor) =>
            protectedRoots.some((root) => within(root.canonical, ancestor.canonical)),
          )
          .map((ancestor) => literal(ancestor.canonical)) ?? [];
      const privateReadFilters = protectedRoots.map((root) =>
        sourceProjection && within(root.canonical, sourceProjection.source.canonical)
          ? `(require-all ${subpath(root.canonical)} (require-not (require-any ${subpath(sourceProjection.source.canonical)} ${sourceAncestors.join(' ')})))`
          : subpath(root.canonical),
      );
      const privateFileFilters = privateFiles.deniedPaths.map(subpath);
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
      const profile = isolated
        ? confinedProfile(
            testView || readOnly ? temp : scratch!.root.canonical,
            temp,
            [
              ...readonly.map((root) => root.canonical),
              ...system,
              ...(readOnly ? [workspace.canonical] : []),
            ],
            assets.filter((asset) => asset.digest !== null).map((asset) => asset.canonical),
            protectedRoots.map((root) => root.canonical),
            privateFiles.deniedPaths,
            privateFiles.missingParents,
          ).replace('(deny process-fork)', '(allow process-fork)') +
          '\n(allow file-map-executable ' +
          [...system, ...readonly.map((root) => root.canonical)].map(subpath).join(' ') +
          ')' +
          (publication
            ? `\n(allow file-read* ${literal(workspace.canonical)})\n(allow file-read-metadata ${ancestors(workspace.canonical).map(literal).join(' ')} ${literal(join(workspace.canonical, publication))})\n(allow file-write-create ${literal(join(workspace.canonical, publication))})`
            : '')
        : [
            SEATBELT_BASE_POLICY.replace('(deny process-fork)', '(allow process-fork)'),
            ...(broker
              ? [
                  `(allow file-read* ${processDirectories([workspace.canonical, temp, ...scratchRoots, ...system, ...readonly.map((r) => r.canonical)])} ${assetFilters.join(' ')} (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random") (subpath "/private/etc/ssl"))`,
                  `(allow file-read-metadata ${[
                    workspace.canonical,
                    temp,
                    ...scratchRoots,
                    ...assets.map((a) => a.canonical),
                  ]
                    .flatMap((p) => ancestors(p))
                    .map(literal)
                    .join(' ')})`,
                  `(deny file-read* ${['.git', '.ssh', '.env', '.aws', '.npmrc', '.netrc'].map((name) => subpath(join(workspace.canonical, name))).join(' ')})`,
                ]
              : ['(allow file-read* file-read-metadata)']),
            filesystem === 'full_access'
              ? '(allow file-map-executable)'
              : `(allow file-map-executable ${[workspace.canonical, ...system, ...readonly.map((root) => root.canonical)].map(subpath).join(' ')} ${assetFilters.join(' ')})`,
            filesystem === 'full_access'
              ? '(allow file-write* file-write-create file-write-unlink file-ioctl)'
              : `(allow file-write* file-write-create file-write-unlink file-ioctl ${processDirectories([workspace.canonical, ...writable.map((root) => root.canonical), temp, ...scratchRoots])})`,
            ...(access?.write_paths
              ? [`(allow file-write-create ${access.write_paths.map(literal).join(' ')})`]
              : []),
            ...(managed
              ? [
                  `(allow file-write* ${subpath(managed.target)} ${subpath(managed.commonDir)})`,
                  ...managed.parents.map((path) => `(allow file-write-create ${literal(path)})`),
                ]
              : []),
            ...(readonlyFilters.length
              ? [
                  `(deny file-write* file-write-create file-write-unlink file-ioctl ${readonlyFilters.join(' ')})`,
                ]
              : []),
            ...(privateReadFilters.length
              ? [`(deny file-read* file-read-metadata ${privateReadFilters.join(' ')})`]
              : []),
            ...(privateFileFilters.length
              ? [
                  `(deny file-read* file-read-metadata process-exec file-map-executable file-write* file-write-create file-write-unlink file-ioctl ${privateFileFilters.join(' ')})`,
                ]
              : []),
            // A child cannot redirect a missing private parent before credentials appear.
            ...(privateFiles.missingParents.length
              ? [`(deny file-write-create ${privateFiles.missingParents.map(literal).join(' ')})`]
              : []),
            ...(sourceAncestors.length
              ? [`(deny file-read-data file-read-xattr ${sourceAncestors.join(' ')})`]
              : []),
            ...(protectedRoots.length
              ? [
                  `(deny process-exec file-map-executable file-write* file-write-create file-write-unlink file-ioctl ${protectedRoots.map((root) => subpath(root.canonical)).join(' ')})`,
                ]
              : []),
            ...(renameProtected.length
              ? [`(deny file-write-unlink ${renameProtected.map(literal).join(' ')})`]
              : []),
            `(deny process-exec file-map-executable ${[temp, ...scratchRoots].map(subpath).join(' ')})`,
            networkProfile(access, scope.network, !!broker),
            ...(filesystem === 'full_access'
              ? []
              : [
                  '(deny network-bind (local unix-socket))',
                  '(deny network-outbound (remote unix-socket))',
                ]),
          ].join('\n');
      if (Buffer.byteLength(profile) > 128 * 1024) throw Error('host_shell_profile_too_large');
      const launch: PreparedMacosShellLaunch = {
        executable: '/usr/bin/sandbox-exec',
        argv: ['-p', profile, realpathSync.native(shell), '-c', command],
        cwd: testView ? join(temp, 'project') : publication ? temp : cwd.canonical,
        temp,
        scratch,
        identities: [...bindings, ...parents, runtimeTemp, ...(scratch ? [scratch.root] : [])],
        runtimeTemp,
        profileDigest: createHash('sha256').update(profile).digest('hex'),
        preserveHostHome: !isolated && !broker,
        hostScope: scope,
        ...(access?.network
          ? { networkAccess: broker ? ('public' as const) : access.network }
          : {}),
        cleanup,
      };
      if (testView)
        launch.prepareView = async (signal) => {
          const excluded = [
            ...protectedRoots.map((root) => root.canonical),
            ...privateFiles.deniedPaths,
            control.canonical,
            tempBase.canonical,
            ...readonly.map((root) => root.canonical),
          ];
          if (operands) {
            const blocked = excluded
              .filter((p) => within(workspace.canonical, p))
              .map((p) => relative(workspace.canonical, p));
            const prepared = await prepareOperands(
              workspace,
              launch.cwd,
              operands,
              blocked,
              signal,
            );
            launch.identities.push(prepared.view);
            launch.commitView = () =>
              prepared.commit((count, size) => options.scratch!.consumeProjectChanges(count, size));
            return;
          }
          const before = await projectTree(workspace, launch.cwd, excluded, signal);
          if (writing) {
            const view = launchIdentity(launch.cwd);
            launch.identities.push(view);
            const protectedPaths = excluded
              .filter((path) => within(workspace.canonical, path))
              .map((path) => relative(workspace.canonical, path));
            launch.commitView = () =>
              commitProject({
                root: workspace,
                control,
                before,
                view,
                signal,
                protectedPaths,
                executionId: context.executionId,
                consume: (count, size) => options.scratch!.consumeProjectChanges(count, size),
              });
          }
        };
      if (broker)
        launch.bindEgress = (port) => {
          if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('egress_invalid');
          const selected = profile.replace('(deny network*)', processProxyRule(port));
          if (selected === profile) throw Error('egress_unavailable');
          launch.argv[1] = selected;
          launch.profileDigest = createHash('sha256').update(selected).digest('hex');
        };
      return launch;
    } catch (error) {
      cleanup();
      // No supervisor exists yet. A failed integrity check is a confirmed non-start.
      if (desktop) throw new JobStartError(undefined, 'desktop_launch_verification_failed');
      throw error;
    }
  };
}
