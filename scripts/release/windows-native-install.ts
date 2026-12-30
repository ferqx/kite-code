import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import {
  OWNED_CLI_REGISTRATION_FILE,
  readCLIRegistration,
  sameCLIRegistration,
} from '../../apps/cli/host/cli-registration';
import {
  parseWindowsNativeInstallationMarker,
  readWindowsNativeInstallation,
  retainWindowsNativeFrontdoor,
  type WindowsNativeInstallationMarker,
} from '../../apps/cli/host/windows-native-installation';
import { withPhysicalRuntimeFiles } from '../../apps/service/src/asset-file-hash';
import {
  retainWindowsNativeRuntimeFiles,
  type VerifiedNativeRuntimeBundle,
  verifyNativeRuntimeBundle,
} from '../../apps/service/src/native-runtime-assets';
import {
  requireElectronRuntime,
  retainWindowsTerminalRuntimeFiles,
} from '../../apps/service/src/runtime-assets';
import { acquireFileLock, LockBusyError } from '../../packages/agent/src/platform/locks';
import {
  type WindowsInstallationCoordination,
  windowsInstallationCoordination,
} from '../../packages/agent/src/platform/windows-installation-coordination';
import {
  retainWindowsInstallationRemoval,
  type WindowsInstallationInventoryEntry,
  WindowsInstallationRemovalAcquireUnknownError,
  windowsInstallationRemovalReader,
} from '../../packages/agent/src/platform/windows-installation-removal';
import {
  windowsBootstrapSelector,
  windowsDesktopFrontdoorNames,
  windowsNativeBootstrapNames,
  windowsNodeNativeVerifier,
} from '../../packages/agent/src/platform/windows-native-frontdoors';
import {
  defaultWindowsPathSecurity,
  privateDirectory,
} from '../../packages/agent/src/platform/windows-path-security';
import {
  acquireCLIRegistrationLocks,
  assertCLIRegistrationRuntime,
  registerNativeCLIWhileLocked,
  unregisterNativeCLIWhileLocked,
  verifyCLIRegistrationTargetWhileLocked,
} from './cli-registration';
import { createWindowsNativeArchiveScratch } from './native-archive';
import type { InstalledNativeBundle } from './native-install';
import { rejectBundleOutput } from './terminal-paths';
import { copyWindowsCandidate } from './windows-candidate-copy';
import {
  retainWindowsNativeScratchRemoval,
  WindowsNativeScratchInUseError,
} from './windows-native-scratch';
import { sharedWindowsNativeVerifier } from './windows-verifier-assets';

const pattern = /^[a-f0-9]{64}$/;
const markerName = '.kite-native-install.json';
interface InstallationOwner {
  coordination: WindowsInstallationCoordination;
  locks: ReturnType<typeof acquireCLIRegistrationLocks>;
  retain(resource: { release(): void }): void;
  keep(): void;
  confirmed(): void;
}
const pendingOwners = new Set<object>();
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function denied(code: string): never {
  throw Error(`native_windows_${code}`);
}
function platform() {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    denied('install_platform_unsupported');
}
/** Keep the real external EX until all exact objects have closed successfully. */
function underSelection<T>(
  prefix: string,
  terminalPrefix: string | undefined,
  run: (owner: InstallationOwner) => T,
): T {
  platform();
  const resources: { release(): void }[] = [];
  let keep = false;
  let result: T | undefined;
  let failed = false;
  let failure: unknown;
  pendingOwners.add(resources);
  try {
    const coordination = windowsInstallationCoordination(resolve(prefix));
    let locks: ReturnType<typeof acquireCLIRegistrationLocks> = [];
    resources.push({
      release() {
        // Closing the namespace is part of this exact selection owner's lifetime.
        // An unknown close must retain the real EX region for the next attempt.
        coordination.release();
        while (locks.length) {
          locks.at(-1)!.release();
          locks.pop();
        }
      },
    });
    locks = acquireCLIRegistrationLocks([
      coordination.prefix,
      ...(terminalPrefix ? [terminalPrefix] : []),
    ]);
    coordination.verify();
    result = run({
      coordination,
      locks,
      retain(resource) {
        resources.push(resource);
      },
      keep() {
        keep = true;
      },
      confirmed() {
        keep = false;
      },
    });
  } catch (error) {
    failed = true;
    failure = error;
  }
  if (!keep) {
    try {
      while (resources.length) {
        resources.at(-1)!.release();
        resources.pop();
      }
      pendingOwners.delete(resources);
    } catch (cleanup) {
      if (!failed && cleanup instanceof WindowsNativeScratchInUseError) throw cleanup;
      throw new AggregateError(
        failed ? [failure, cleanup] : [cleanup],
        'native_windows_close_unknown',
      );
    }
  }
  if (failed) throw failure;
  return result as T;
}

/** Opaque Windows transfer APIs retain failed closes internally but expose no retry port.
 * Preserve this invocation's real EX owners on their failure, even after rename succeeded.
 */
function transfer<T>(owner: InstallationOwner, run: () => T): T {
  try {
    return run();
  } catch (error) {
    owner.keep();
    throw error;
  }
}
/** Only this invocation's finite scratch inventory may be removed. A failure keeps EX. */
function scratch(owner: InstallationOwner) {
  const root = join(owner.coordination.root, `stage-${randomUUID()}`);
  const entries = new Map<string, WindowsInstallationInventoryEntry['kind']>();
  let removal: ReturnType<typeof retainWindowsInstallationRemoval> | undefined;
  const record = (path: string, kind: WindowsInstallationInventoryEntry['kind']) => {
    const name = relative(root, path).split(sep).join('/');
    if (!name || name.startsWith('../') || entries.has(name)) denied('scratch_unknown');
    entries.set(name, kind);
  };
  owner.retain({
    release() {
      if (!removal && !existsSync(root)) return;
      removal ??= retainWindowsNativeScratchRemoval({
        root,
        inventory: [...entries]
          .filter(([path]) => existsSync(join(root, path)))
          .map(([path, kind]) => ({ path, kind })),
      });
      removal.remove();
      removal.release();
    },
  });
  if (existsSync(root)) denied('scratch_unknown');
  privateDirectory(root);
  return { root, record };
}
function selection(root: string): { current: string; previous: string | null } | undefined {
  const bytes = defaultWindowsPathSecurity()!.readScopeFile(join(root, 'active'), 256, true);
  if (!bytes) return undefined;
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(bytes).split('\n');
  if (
    lines.length !== 3 ||
    lines[2] !== '' ||
    !pattern.test(lines[0]!) ||
    (lines[1] !== '' && (!pattern.test(lines[1]!) || lines[1] === lines[0]))
  )
    denied('active_invalid');
  return { current: lines[0]!, previous: lines[1] || null };
}
function publish(owner: InstallationOwner, path: string, bytes: Uint8Array) {
  const security = defaultWindowsPathSecurity()!;
  const stage = scratch(owner);
  const temporary = join(stage.root, 'value');
  stage.record(temporary, 'file');
  transfer(owner, () => security.writePrivateFile(temporary, bytes));
  transfer(owner, () => security.syncPrivateFile(temporary));
  transfer(owner, () => security.movePrivateEntry(temporary, path, true));
  const actual = security.readScopeFile(path, Math.max(1, bytes.length), true);
  if (!actual || hash(actual) !== hash(bytes)) denied('publication_unconfirmed');
}
function publishSelection(
  owner: InstallationOwner,
  root: string,
  current: string,
  previous: string | null,
) {
  publish(owner, join(root, 'active'), Buffer.from(`${current}\n${previous ?? ''}\n`));
}
function nativeFrontdoorFile(
  bundle: Pick<VerifiedNativeRuntimeBundle, 'manifest' | 'terminal'>,
  name: string,
) {
  const outer = bundle.manifest.files.find((file) => file.path === `app/${name}`);
  if (outer?.mode === (name.endsWith('.exe') ? 493 : 420)) return outer;
  if (!outer && name === 'native-verifier.exe') {
    const shared = sharedWindowsNativeVerifier(bundle.terminal.manifest);
    if (shared) return { ...shared, path: `terminal/${shared.path}` };
  }
  denied('frontdoor_unavailable');
}
function bootstrap(
  bundle: Pick<VerifiedNativeRuntimeBundle, 'digest' | 'manifest' | 'terminal'>,
  root: string,
): WindowsNativeInstallationMarker {
  return parseWindowsNativeInstallationMarker(
    {
      version: 2,
      root,
      bootstrap: {
        candidateId: bundle.digest,
        files: windowsNativeBootstrapNames(
          !('cli' in bundle.terminal.manifest.entries),
          Boolean(bundle.terminal.manifest.electronRuntime),
        ).map((name) => {
          const file = nativeFrontdoorFile(bundle, name);
          return { name, size: file.size, sha256: file.sha256 };
        }),
      },
    },
    root,
  );
}
function candidates(root: string): string[] {
  defaultWindowsPathSecurity()!.verifyDirectory(join(root, 'releases'));
  const ids = readdirSync(join(root, 'releases')).sort();
  if (ids.some((id) => !pattern.test(id))) denied('install_unknown_entry');
  return ids;
}
function installed(root: string) {
  const marker = readWindowsNativeInstallation(root);
  if (
    readdirSync(root).some(
      (name) =>
        ![markerName, 'active', 'bin', 'releases', OWNED_CLI_REGISTRATION_FILE].includes(name),
    )
  )
    denied('install_unknown_entry');
  readCLIRegistration(root, true);
  return marker;
}
function inventory(root: string): WindowsInstallationInventoryEntry[] {
  const entries: WindowsInstallationInventoryEntry[] = [];
  const visit = (directory: string, prefix = '') => {
    for (const name of readdirSync(directory).sort()) {
      const relative = prefix ? `${prefix}/${name}` : name;
      const stat = lstatSync(join(directory, name));
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()))
        denied('install_unknown_entry');
      const kind = stat.isDirectory() ? 'directory' : 'file';
      entries.push({ path: relative, kind });
      if (kind === 'directory') visit(join(directory, name), relative);
    }
  };
  visit(root);
  return entries;
}
/** Windows-only managed owner. Coordination and application data are outside its deletion root. */
export function installWindowsNativeBundle(
  input: (
    | {
        bundleRoot: string;
      }
    | {
        archivePath: string;
        sha256: string;
        /** Setup pins this manifest to the exact embedded archive at build time. */
        embeddedCandidateId?: string;
        onUnpack?: () => void;
        onPublish?: () => void;
        onArchiveFileChecked?: (completed: number, total: number) => void;
        onArchiveWrite?: () => void;
        onArchiveFileWritten?: (completed: number, total: number) => void;
        onArchiveRollback?: () => void;
      }
  ) & {
    prefix: string;
    cliPrefix?: string;
  },
): InstalledNativeBundle {
  platform();
  const sourceBundle =
    'bundleRoot' in input ? verifyNativeRuntimeBundle(input.bundleRoot) : undefined;
  const requested = resolve(input.prefix);
  if (sourceBundle) {
    requireElectronRuntime(sourceBundle.terminal.manifest);
    rejectBundleOutput(sourceBundle.root, requested);
  }
  const owned = existsSync(join(requested, markerName))
    ? readCLIRegistration(requested, true)
    : undefined;
  const cliPrefix = input.cliPrefix ? realpathSync(input.cliPrefix) : owned?.terminalPrefix;
  if (owned && cliPrefix !== owned.terminalPrefix) throw Error('cli_registration_already_owned');
  const target = cliPrefix && (input.cliPrefix || existsSync(cliPrefix)) ? cliPrefix : undefined;
  return underSelection(requested, target, (owner) => {
    const { coordination } = owner;
    const security = defaultWindowsPathSecurity()!;
    let stage: ReturnType<typeof createWindowsNativeArchiveScratch> | undefined;
    let source: ReturnType<typeof retainWindowsNativeRuntimeFiles> | undefined;
    let innerSource: ReturnType<typeof retainWindowsTerminalRuntimeFiles> | undefined;
    let bundle: VerifiedNativeRuntimeBundle;
    if ('archivePath' in input) {
      const id = input.embeddedCandidateId;
      const present =
        id && pattern.test(id) ? join(coordination.prefix, 'releases', id) : undefined;
      if (present && existsSync(present)) {
        if (hash(readFileSync(input.archivePath)) !== input.sha256) denied('archive_changed');
        const root = coordination.prefix;
        if (!owned && !target && existsSync(join(root, markerName))) {
          const marker = installed(root);
          const active = selection(root);
          if (
            marker.bootstrap.files.length === windowsDesktopFrontdoorNames.length &&
            active &&
            active.current === id &&
            active.previous === null &&
            candidates(root).length === 1
          ) {
            const outer = retainWindowsNativeRuntimeFiles(present);
            owner.retain(outer);
            const terminal = retainWindowsTerminalRuntimeFiles(join(present, 'terminal'));
            owner.retain(terminal);
            bundle = verifyNativeRuntimeBundle(present, undefined, { outer, terminal });
            requireElectronRuntime(bundle.terminal.manifest);
            if (
              bundle.digest !== id ||
              JSON.stringify(bootstrap(bundle, root)) !== JSON.stringify(marker)
            )
              denied('bootstrap_changed');
            owner.retain(retainWindowsNativeFrontdoor(marker));
            coordination.verify();
            return {
              root,
              candidateId: bundle.digest,
              releaseRoot: present,
              previousCandidateId: null,
            };
          }
        }
        bundle = verifyNativeRuntimeBundle(present);
        if (bundle.digest !== id) denied('candidate_changed');
      } else {
        input.onUnpack?.();
        stage = createWindowsNativeArchiveScratch(coordination.prefix);
        owner.retain(stage);
        try {
          bundle = stage.unpack(input);
        } catch (error) {
          if (error instanceof AggregateError && error.message === 'native_archive_close_unknown')
            owner.keep();
          throw error;
        }
        if (id && bundle.digest !== id) denied('candidate_changed');
      }
      requireElectronRuntime(bundle.terminal.manifest);
      input.onPublish?.();
    } else {
      bundle = sourceBundle!;
      source = retainWindowsNativeRuntimeFiles(bundle.root);
      owner.retain(source);
      innerSource = retainWindowsTerminalRuntimeFiles(join(bundle.root, 'terminal'));
      owner.retain(innerSource);
      if (verifyNativeRuntimeBundle(bundle.root).digest !== bundle.digest)
        denied('candidate_changed');
    }
    const desktop = !('cli' in bundle.terminal.manifest.entries);
    if (desktop && input.cliPrefix !== undefined) throw Error('cli_registration_candidate_invalid');
    privateDirectory(coordination.prefix, security);
    const root = realpathSync(coordination.prefix);
    if (root !== coordination.prefix) denied('install_identity_mismatch');
    if (!sameCLIRegistration(owned, readCLIRegistration(root, true)))
      throw Error('cli_registration_changed');
    const terminal = target && verifyCLIRegistrationTargetWhileLocked(target, owner.locks);
    if (
      target &&
      terminal &&
      (input.cliPrefix || sameCLIRegistration(owned, readCLIRegistration(target)))
    )
      assertCLIRegistrationRuntime(terminal.manifest, bundle.terminal.manifest);
    let marker: WindowsNativeInstallationMarker;
    if (existsSync(join(root, markerName))) marker = installed(root);
    else {
      if (readdirSync(root).length) denied('install_not_empty');
      marker = bootstrap(bundle, root);
      publish(owner, join(root, markerName), Buffer.from(JSON.stringify(marker)));
    }
    const old = selection(root);
    const electron = marker.bootstrap.files.some(({ name }) => name === windowsNodeNativeVerifier);
    if (electron !== Boolean(bundle.terminal.manifest.electronRuntime))
      denied('install_runtime_change_requires_reinstall');
    privateDirectory(join(root, 'releases'), security);
    const ids = candidates(root);
    if (
      desktop &&
      (target ||
        (old &&
          (old.current !== bundle.digest ||
            old.previous ||
            ids.some((id) => id !== bundle.digest))))
    )
      denied('desktop_setup_replacement_required');
    if (old && desktop !== (marker.bootstrap.files.length === windowsDesktopFrontdoorNames.length))
      denied('desktop_setup_replacement_required');
    if (old) {
      if (!ids.includes(old.current) || (old.previous && !ids.includes(old.previous)))
        denied('active_invalid');
      for (const id of new Set([old.current, ...(old.previous ? [old.previous] : [])]))
        if (verifyNativeRuntimeBundle(join(root, 'releases', id)).digest !== id)
          denied('candidate_changed');
      owner.retain(retainWindowsNativeFrontdoor(marker));
    }
    const releaseRoot = join(root, 'releases', bundle.digest);
    if (!existsSync(releaseRoot)) {
      if (stage) {
        const archiveStage = stage;
        transfer(owner, () => archiveStage.publishTo(releaseRoot));
      } else if (source && innerSource) {
        const copy = scratch(owner);
        copyWindowsCandidate(bundle.root, inventory(bundle.root), copy, owner);
        if (verifyNativeRuntimeBundle(copy.root).digest !== bundle.digest)
          denied('candidate_changed');
        source.verify();
        innerSource.verify();
        transfer(owner, () => security.movePrivateEntry(copy.root, releaseRoot));
      } else denied('candidate_changed');
    }
    security.verifyDirectory(releaseRoot);
    const published = verifyNativeRuntimeBundle(releaseRoot);
    if (published.digest !== bundle.digest) denied('candidate_changed');
    const bootstrapRoot = join(root, 'releases', marker.bootstrap.candidateId);
    const original =
      bootstrapRoot === releaseRoot ? published : verifyNativeRuntimeBundle(bootstrapRoot);
    if (JSON.stringify(bootstrap(original, root)) !== JSON.stringify(marker))
      denied('bootstrap_changed');
    privateDirectory(join(root, 'bin'), security);
    const selector = join(root, 'bin', windowsBootstrapSelector);
    if (electron && !existsSync(selector) && !old)
      publish(owner, selector, Buffer.from(`${marker.bootstrap.candidateId}\n`));
    for (const file of marker.bootstrap.files) {
      const target = join(root, 'bin', file.name);
      if (!existsSync(target)) {
        if (old) denied('bootstrap_changed');
        const sourcePath = join(bootstrapRoot, nativeFrontdoorFile(original, file.name).path);
        transfer(owner, () => security.copyPrivateFile(sourcePath, target));
      }
    }
    const frontdoor = retainWindowsNativeFrontdoor(marker);
    owner.retain(frontdoor);
    source?.verify();
    innerSource?.verify();
    frontdoor.verify();
    coordination.verify();
    const previousCandidateId =
      old?.current === bundle.digest ? old.previous : (old?.current ?? null);
    if (old?.current !== bundle.digest)
      publishSelection(owner, root, bundle.digest, previousCandidateId);
    if (target && (input.cliPrefix || sameCLIRegistration(owned, readCLIRegistration(target))))
      registerNativeCLIWhileLocked({ nativePrefix: root, terminalPrefix: target }, owner.locks);
    return { root, candidateId: bundle.digest, releaseRoot, previousCandidateId };
  });
}
export function rollbackWindowsNativeBundle(prefix: string): InstalledNativeBundle {
  platform();
  const requested = resolve(prefix);
  const owned = readCLIRegistration(requested, true);
  const target = owned && existsSync(owned.terminalPrefix) ? owned.terminalPrefix : undefined;
  return underSelection(requested, target, (owner) => {
    const { coordination } = owner;
    const root = coordination.prefix;
    const marker = installed(root);
    const frontdoor = retainWindowsNativeFrontdoor(marker);
    owner.retain(frontdoor);
    if (!sameCLIRegistration(owned, readCLIRegistration(root, true)))
      throw Error('cli_registration_changed');
    const registrationTarget =
      target && sameCLIRegistration(owned, readCLIRegistration(target)) ? target : undefined;
    const terminal =
      registrationTarget && verifyCLIRegistrationTargetWhileLocked(registrationTarget, owner.locks);
    const old = selection(root);
    if (!old?.previous) denied('previous_unavailable');
    const ids = candidates(root);
    if (!ids.includes(old.current) || !ids.includes(old.previous)) denied('active_invalid');
    const releaseRoot = join(root, 'releases', old.previous);
    const previous = verifyNativeRuntimeBundle(releaseRoot);
    if (previous.digest !== old.previous) denied('candidate_changed');
    requireElectronRuntime(previous.terminal.manifest);
    if (
      Boolean(previous.terminal.manifest.electronRuntime) !==
      marker.bootstrap.files.some(({ name }) => name === windowsNodeNativeVerifier)
    )
      denied('install_runtime_change_requires_reinstall');
    if (terminal) assertCLIRegistrationRuntime(terminal.manifest, previous.terminal.manifest);
    frontdoor.verify();
    coordination.verify();
    publishSelection(owner, root, old.previous, old.current);
    if (registrationTarget)
      registerNativeCLIWhileLocked(
        { nativePrefix: root, terminalPrefix: registrationTarget },
        owner.locks,
      );
    return { root, candidateId: old.previous, releaseRoot, previousCandidateId: old.current };
  });
}
interface RemovalProgress {
  onVerify?: () => void;
  onFileHashed?: () => void;
  onEntryRemoved?: (completed: number, total: number) => void;
}

export function uninstallWindowsNativeBundle(
  prefix: string,
  removing?: () => void,
  progress?: RemovalProgress,
  retainedSlot?: string,
): void {
  withPhysicalRuntimeFiles(() =>
    withWindowsNativeRemoval(
      prefix,
      (remove) => {
        // Pin and verify the active slot before touching its fallback.
        if (retainedSlot)
          withWindowsNativeRemoval(retainedSlot, (removeRetained) => removeRetained());
        remove();
      },
      removing,
      progress,
    ),
  );
}

export class WindowsNativeCandidateInUseError extends Error {
  readonly code = 'native_windows_candidate_in_use';
  constructor(cause: LockBusyError) {
    super(cause.message, { cause });
  }
}

/** Keep the old application admitted and locked while a separate destination is verified. */
export function stageWindowsNativeUpdate(
  prefix: string,
  install: () => InstalledNativeBundle,
  progress?: RemovalProgress,
): InstalledNativeBundle {
  // Reuse the complete selection, use-lock and inventory checks, but do not
  // consume the removal capability. This is still the bootable installation.
  return withPhysicalRuntimeFiles(() =>
    withWindowsNativeRemoval(prefix, () => install(), undefined, progress),
  );
}

export function replaceWindowsNativeBundle(
  prefix: string,
  install: () => InstalledNativeBundle,
  removing?: () => void,
  progress?: RemovalProgress,
): InstalledNativeBundle {
  return withPhysicalRuntimeFiles(() =>
    withWindowsNativeRemoval(
      prefix,
      (remove) => {
        const installed = install();
        remove();
        return installed;
      },
      removing,
      progress,
    ),
  );
}

function withWindowsNativeRemoval<T>(
  prefix: string,
  run: (remove: () => void) => T,
  removing?: () => void,
  progress?: RemovalProgress,
): T {
  platform();
  const requested = resolve(prefix);
  const owned = readCLIRegistration(requested, true);
  const target = owned && existsSync(owned.terminalPrefix) ? owned.terminalPrefix : undefined;
  return underSelection(requested, target, (owner) => {
    const { coordination } = owner;
    const root = coordination.prefix;
    const marker = installed(root);
    const old = selection(root);
    const ids = candidates(root);
    if (
      !old ||
      !ids.includes(old.current) ||
      (old.previous && !ids.includes(old.previous)) ||
      !ids.includes(marker.bootstrap.candidateId)
    )
      denied('active_invalid');
    if (!sameCLIRegistration(owned, readCLIRegistration(root, true)))
      throw Error('cli_registration_changed');
    try {
      for (const id of ids) {
        owner.retain(acquireFileLock(coordination.candidateLockPath(id), 'exclusive'));
        owner.retain(
          acquireFileLock(
            coordination.candidateLockPath(hash(Buffer.from(`${id}\0terminal`))),
            'exclusive',
          ),
        );
      }
    } catch (error) {
      if (error instanceof LockBusyError) throw new WindowsNativeCandidateInUseError(error);
      throw error;
    }
    // DELETE-capable original objects are retained from the outset. Ordinary SH pins
    // have all exited; no release/reopen or path-recursive deletion handoff is used.
    let removal: ReturnType<typeof retainWindowsInstallationRemoval>;
    try {
      removal = retainWindowsInstallationRemoval({
        root,
        inventory: inventory(root),
        onFileHashed: progress?.onFileHashed,
      });
    } catch (error) {
      if (error instanceof WindowsInstallationRemovalAcquireUnknownError) owner.keep();
      throw error;
    }
    owner.retain(removal);
    progress?.onVerify?.();
    if (
      JSON.stringify(readWindowsNativeInstallation(root)) !== JSON.stringify(marker) ||
      JSON.stringify(selection(root)) !== JSON.stringify(old)
    )
      denied('install_identity_mismatch');
    for (const id of ids) {
      const candidate = verifyNativeRuntimeBundle(join(root, 'releases', id), removal);
      if (candidate.digest !== id) denied('candidate_changed');
      if (
        id === marker.bootstrap.candidateId &&
        JSON.stringify(bootstrap(candidate, root)) !== JSON.stringify(marker)
      )
        denied('bootstrap_changed');
    }
    // Verification uses the same exact DELETE-purpose originals; a second ordinary
    // deny-delete pin would be incompatible with those original Windows handles.
    const originals = windowsInstallationRemovalReader(removal, root);
    for (const file of marker.bootstrap.files) {
      const original = originals(join(root, 'bin', file.name));
      if (
        !original ||
        original.directory ||
        original.size !== BigInt(file.size) ||
        original.sha256() !== file.sha256
      )
        denied('bootstrap_changed');
    }
    const bin = join(root, 'bin');
    const names = marker.bootstrap.files.map(({ name }) => name);
    if (names.includes(windowsNodeNativeVerifier)) {
      names.push(windowsBootstrapSelector);
      const original = originals(join(bin, windowsBootstrapSelector));
      if (
        !original ||
        original.directory ||
        original.size !== 65n ||
        original.sha256() !== hash(Buffer.from(`${marker.bootstrap.candidateId}\n`))
      )
        denied('bootstrap_changed');
    }
    if (readdirSync(bin).sort().join(',') !== names.sort().join(','))
      denied('install_unknown_entry');
    return run(() => {
      coordination.verify();
      // The reverse record stays inside the original DELETE handles until full removal.
      if (owned) unregisterNativeCLIWhileLocked(root, owner.locks, removal);
      removing?.();
      // A partial deletion keeps the exact native owner and all real external EX.
      owner.keep();
      removal.remove(progress?.onEntryRemoved);
      removal.release();
      owner.confirmed();
    });
  });
}
