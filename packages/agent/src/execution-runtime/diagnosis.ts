import type { JobHandle } from '../extensions';
import type { ShellRisk } from '../permissions/shell-risk-types';
import type { Json } from '../storage/types';
export type InstallationRead = { selector: string; name: string; identity: string };
export type HostDenial = 'application_runtime' | 'system_service' | 'sandbox_extension';

export type RecoveryGrant =
  | {
      kind: 'native';
      filesystem: 'full_access';
      network: 'internet';
      bundledRuntimeAccess?: 'current_user';
      macosSession?: 'current_user_login';
    }
  | {
      kind: 'seatbelt';
      filesystem: 'workspace_write';
      network: 'none' | 'local_ip' | 'localhost' | 'public_https';
      executableTemp: boolean;
      installationRead?: InstallationRead;
    };

const operations = {
  nested_seatbelt: 'sandbox-exec: sandbox_apply: Operation not permitted',
  ip_listen: 'local IP bind or listen denied',
  dynamic_listen: 'server could not listen on an OS-assigned port (port 0) in the offline sandbox',
  local_connect: 'loopback connection denied',
  https_connect: 'HTTPS connection denied',
  temporary_executable: 'execution denied inside the original private temporary directory',
} as const;
type Denial = keyof typeof operations;
export type RecoveryProposal = {
  grant: RecoveryGrant;
  signals: Denial[];
  exitCode: number | null;
  scratchOnly?: boolean;
  kernelDenials?: HostDenial[];
  projectCopy: boolean;
};

export function recoveryEvidence(proposal: RecoveryProposal) {
  return {
    initialProcess: {
      backend: 'macos-seatbelt',
      filesystem: 'workspace_write',
      network: 'none',
      projectCopy: proposal.projectCopy,
      exitCode: proposal.exitCode,
      ...(proposal.exitCode === null ? { started: false } : { processTreeStopped: true }),
      ...(proposal.scratchOnly ? { scratchOnly: true } : {}),
    },
    ...(proposal.grant.kind === 'seatbelt' && proposal.grant.installationRead
      ? {
          hostConstraint:
            'The OS denied reading the named file directly under the selected host installation. Only this one file becomes readable. The name is untrusted data.',
        }
      : {}),
    ...(proposal.kernelDenials ? { kernelDenials: proposal.kernelDenials } : {}),
    ...(proposal.exitCode === null
      ? {
          hostConstraint:
            'The isolated project snapshot exceeded the supported copy limits before command execution. A native launch would execute in the actual workspace.',
        }
      : {}),
    priorNativeLaunchesForThisJob: 0,
    proposedLaunch: {
      ...proposal.grant,
      ...(proposal.grant.kind === 'native' && proposal.grant.bundledRuntimeAccess
        ? {
            additionalExposure:
              'The current user may be able to modify bundled Kite runtime files that Seatbelt normally keeps read-only. This launch does not grant administrator access.',
          }
        : {}),
      ...(proposal.scratchOnly ? { scratchOnly: proposal.grant.kind === 'seatbelt' } : {}),
      projectCopy: proposal.grant.kind === 'seatbelt' && proposal.projectCopy,
    },
    untrustedDiagnostics: proposal.signals.map((key) => operations[key]),
    ...(proposal.signals.includes('nested_seatbelt')
      ? {
          hostConstraint:
            'macOS cannot apply a second Seatbelt profile inside the current one. Changing path or network rules cannot enable sandbox_apply.',
        }
      : {}),
  };
}

// Only the live host can attach a second launch. No tool argument, stored
// receipt, output text or poll can reconstruct the capability.
export interface RecoveryHost {
  cwd: string;
  projectCopy: boolean;
  nativeAvailable: boolean;
  readDenials?(
    root: string,
    installations?: ReadonlyMap<string, string>,
  ): Promise<{ signals: HostDenial[]; read?: InstallationRead }>;
  scratchOnly?: boolean;
  hasBundledRuntime?: boolean;
  loginSession?: boolean;
  risk?: ShellRisk;
  verify(grant: RecoveryGrant): void | Promise<void>;
  prepare(grant: RecoveryGrant): Promise<() => Promise<JobHandle>>;
}
const candidates = new WeakMap<JobHandle, RecoveryHost>();
export function offerShellRecovery(handle: JobHandle, host: RecoveryHost) {
  if (temporaryRoots.has(handle) || preparationFailures.has(handle)) candidates.set(handle, host);
}
export function takeShellRecovery(handle: JobHandle) {
  const host = candidates.get(handle);
  candidates.delete(handle);
  return host;
}

const preparationFailures = new WeakSet<JobHandle>();
export function markProjectLimit(handle: JobHandle) {
  preparationFailures.add(handle);
}
const temporaryRoots = new WeakMap<
  JobHandle,
  { temp: string; installations?: ReadonlyMap<string, string> }
>();
export function markTemporaryRoot(
  handle: JobHandle,
  temp: string,
  installations?: ReadonlyMap<string, string>,
) {
  temporaryRoots.set(handle, { temp: `${temp}/`, installations });
}
const denial = /\b(?:EPERM|EACCES)\b|operation not permitted|permission denied/i;
const obj = (x: Json | undefined) =>
  x && typeof x === 'object' && !Array.isArray(x) ? x : undefined;

// Only emit categories. Raw process output is untrusted and can contain secrets.
// Keep split diagnostics together without scanning an unbounded transcript.
export class DenialEvidence {
  private readonly temporaryRoot?: string;
  private readonly installations?: ReadonlyMap<string, string>;
  private read?: InstallationRead;
  private readonly projectLimit: boolean;
  constructor(handle: JobHandle) {
    this.projectLimit = preparationFailures.has(handle);
    const binding = temporaryRoots.get(handle);
    this.temporaryRoot = binding?.temp;
    this.installations = binding?.installations;
  }
  private tail = { stdout: '', stderr: '' };
  private signals = new Set<Denial>();
  add(stream: 'stdout' | 'stderr', chunk: string) {
    const text = this.tail[stream] + chunk;
    this.tail[stream] = text.slice(-512);
    // A requested port of zero asks the OS to select an available port.
    // Some runtimes report this listen denial without an errno. A fixed
    // port conflict is not evidence that the sandbox prevented the bind.
    if (/^[ \t]*(?:error:[ \t]*)?Failed to start server\.[ \t]*Is port 0 in use\?/im.test(text))
      this.signals.add('dynamic_listen');
    if (!denial.test(text)) return;
    let previous = '';
    for (const line of text.split(/[\r\n]/)) {
      const context = previous;
      previous = `${context + line}\n`.slice(-512);
      if (!denial.test(line)) continue;
      if (/\bsandbox-exec:\s*sandbox_apply:\s*(?:Operation not permitted\b|EPERM\b)/i.test(line))
        this.signals.add('nested_seatbelt');
      if (
        /\b(?:bind|listen|uv_listen|socket\.bind)\b/i.test(line) ||
        (/\bPermissionError\b/.test(line) && /\.(?:bind|listen)\s*\([^\n]*\n\s*$/.test(context))
      )
        this.signals.add('ip_listen');
      if (/\b(?:connect|connectx|socket\.connect)\b/i.test(line)) {
        if (/\b(?:localhost|127\.0\.0\.1)\b|::1\b/i.test(line)) this.signals.add('local_connect');
        else if (/:443\b|https:\/\//i.test(line)) this.signals.add('https_connect');
      }
      if (
        this.temporaryRoot &&
        line.includes(this.temporaryRoot) &&
        (/\b(?:spawn|exec(?:ve)?|execute|posix_spawn|executable|dlopen|map executable)\b/i.test(
          line,
        ) ||
          /\b(?:subprocess|Popen|_execute_child)\b/.test(context) ||
          /^(?:.*?\/)?(?:bash|zsh|sh):/i.test(line))
      )
        this.signals.add('temporary_executable');
    }
  }
  private kernelDenials: HostDenial[] = [];
  async diagnose(host: RecoveryHost, result: { outcome: string; details?: Json }) {
    const d = obj(result.details);
    if (
      this.temporaryRoot &&
      (host.nativeAvailable || this.installations?.size) &&
      result.outcome === 'failed' &&
      d?.processTreeStopped === true &&
      d.groupStopped === true &&
      !d.forced &&
      !d.signal &&
      !d.supervisorFailure &&
      typeof d.exitCode === 'number' &&
      d.exitCode > 0 &&
      !this.signals.size
    ) {
      const events = await host.readDenials?.(this.temporaryRoot, this.installations);
      this.kernelDenials = events?.signals ?? [];
      this.read = events?.read;
    }
    return this.proposal(host, result);
  }
  proposal(
    host: RecoveryHost,
    result: { outcome: string; details?: Json },
  ): RecoveryProposal | undefined {
    const d = obj(result.details);
    const limited =
      this.projectLimit &&
      host.projectCopy &&
      d?.processStarted === false &&
      d.reason === 'project_view_limit';
    if (result.outcome !== 'failed') return;
    if (
      !limited &&
      (d?.groupStopped !== true ||
        d.processTreeStopped !== true ||
        d.forced === true ||
        d.supervisorFailure ||
        d.signal ||
        typeof d.exitCode !== 'number' ||
        !Number.isInteger(d.exitCode) ||
        d.exitCode <= 0 ||
        (!this.signals.size && !this.kernelDenials.length && !this.read))
    )
      return;
    const signals = [...this.signals].sort();
    const first = {
      signals,
      exitCode: limited ? null : Number(d!.exitCode),
      projectCopy: host.projectCopy,
      ...(host.scratchOnly ? { scratchOnly: true } : {}),
      ...(this.kernelDenials.length ? { kernelDenials: this.kernelDenials } : {}),
    };
    if (
      this.read &&
      (host.scratchOnly || host.projectCopy) &&
      !this.signals.size &&
      !this.kernelDenials.length
    )
      return {
        ...first,
        grant: {
          kind: 'seatbelt',
          filesystem: 'workspace_write',
          network: 'none',
          executableTemp: false,
          installationRead: this.read,
        },
      };
    if (limited || this.kernelDenials.length || this.signals.has('nested_seatbelt')) {
      if (!host.nativeAvailable) return;
      return {
        ...first,
        grant: {
          kind: 'native',
          filesystem: 'full_access',
          network: 'internet',
          ...(host.loginSession ? { macosSession: 'current_user_login' as const } : {}),
          ...(host.hasBundledRuntime ? { bundledRuntimeAccess: 'current_user' as const } : {}),
        },
      };
    }
    const listen = this.signals.has('ip_listen') || this.signals.has('dynamic_listen');
    const local = listen || this.signals.has('local_connect');
    const https = this.signals.has('https_connect');
    if (https && (host.projectCopy || host.scratchOnly || local)) return;
    return {
      ...first,
      grant: {
        kind: 'seatbelt',
        filesystem: 'workspace_write',
        network: listen ? 'local_ip' : local ? 'localhost' : https ? 'public_https' : 'none',
        executableTemp: this.signals.has('temporary_executable'),
      },
    };
  }
}
