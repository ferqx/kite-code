import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { Readable } from 'node:stream';
import type { Json } from '@kite-ai/agent/extensions';
import { hostToolLocations, runtimeEnvironment } from '@kite-ai/agent/platform-runtime';
import { selectProfile } from '@kite-ai/agent/profile';
import type { DesktopShellPreference } from '@kite-ai/agent/storage';
import { ClientError, createClient, createServiceLifecycleClient } from '@kite-ai/client';
import { z } from 'zod';
import {
  bootstrapLimitBytes,
  isDesktopPairedStartup,
  type PrivateBootstrap,
  privateStartupSchema,
  type SelectedProfile,
  startupLimitBytes,
} from './bootstrap';
import { showMacComputerGuide } from './computer-access';
import {
  replyPreviewPath,
  type replyPreviewRequest,
  replyPreviewResponse,
} from './desktop-reply-preview';
import { desktopRuntime } from './desktop-runtime';
import {
  desktopSandboxPath,
  desktopSandboxReply,
  desktopShellSettingsPath,
  desktopShellSettingsSchema,
} from './desktop-shell';
import {
  desktopStartupWorktreePath,
  type StartupWorktreeRequest,
  startupWorktreeReceiptSchema,
  startupWorktreeRequestSchema,
} from './desktop-startup-worktree';
import { storageUsagePath, storageUsageResponse } from './desktop-storage-usage';
import {
  desktopWorktreeSettingsPath,
  desktopWorktreeSettingsSchema,
} from './desktop-worktree-settings';
import {
  type GoogleWorkspacePort,
  googleWorkspacePath,
  googleWorkspaceResponse,
} from './google-workspace-contract';
import { schemas } from './http/schema';
import {
  type UserSkillEnablement,
  userSkillEnablementErrors,
  userSkillEnablementPath,
} from './http/schema/skill-catalogue';
import {
  type MarketplacePublicationRequest,
  marketplacePublicationErrors,
  marketplacePublicationPath,
} from './marketplace-publication';
import {
  type PluginAuthorizationPort,
  pluginAuthorizationError,
  pluginAuthorizationPath,
  pluginAuthorizationResult,
} from './plugin-authorization';
import {
  type PluginCataloguePort,
  pluginCataloguePath,
  pluginCatalogueResponse,
} from './plugin-catalogue';
import {
  type RegistryMcpCredentialRequest,
  registryMcpCredentialPath,
  registryMcpCredentialResponseSchema,
} from './registry-mcp-credentials';
import {
  type RegistryPackageConfigurationRequest,
  registryPackageConfigurationErrors,
  registryPackageConfigurationPath,
  registryPackageConfigurationResponseSchema,
} from './registry-mcp-package-config';
import {
  type RegistryPythonRequest,
  registryPythonErrors,
  registryPythonPath,
  registryPythonResponseSchema,
} from './registry-python-runtime';
import type { RuntimeProtection } from './runtime-protection';
import { parseServiceStartupDiagnostic, type ServiceStartupDiagnostic } from './startup-diagnostic';
import { parseServiceStartupTiming, type ServiceStartupTiming } from './startup-timing';
import type { retainWindowsPairedArtifact } from './windows-paired-artifact';

export type {
  StartupWorktreeAttemptView,
  StartupWorktreeChanges,
  StartupWorktreeReceipt,
  StartupWorktreeRequest,
} from './desktop-startup-worktree';
export { skipMcpCertificateVerification } from './mcp-certificate-trust';
export { formatServiceStartupReport, type ServiceStartupDiagnostic } from './startup-diagnostic';
export type { ServiceStartupTiming } from './startup-timing';

export interface PairedServiceChild {
  readonly stdin: {
    write(value: string): unknown;
    flush(): unknown;
    end(): unknown;
  };
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly pid: number;
  readonly exited: Promise<number>;
  kill(signal: 'SIGKILL'): unknown;
}
/** Starts the admitted executable with the same private stdin and pipe close receipts. */
export function spawnPairedProcess(
  command: readonly string[],
  options: { env: Readonly<Record<string, string>> },
): PairedServiceChild {
  const executable = command[0]!;
  const child = spawn(executable, command.slice(1), {
    env: runtimeEnvironment(executable, options.env),
    stdio: ['pipe', 'pipe', 'pipe'],
    // The Windows child must see EOF and drain after a GUI caller disappears.
    detached: process.platform === 'win32' && !!process.versions.electron,
    windowsHide: true,
  });
  child.stdin.on('error', () => {});
  const exited = new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve(code ?? 1));
  });
  void exited.catch(() => {});
  if (!child.pid) throw Error('paired_spawn_failed');
  let tail = Promise.resolve();
  return {
    pid: child.pid,
    exited,
    stdout: Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>,
    stderr: Readable.toWeb(child.stderr) as unknown as ReadableStream<Uint8Array>,
    stdin: {
      write(value: string) {
        tail = tail.then(
          () =>
            new Promise<void>((resolve, reject) =>
              child.stdin.write(value, (error) => (error ? reject(error) : resolve())),
            ),
        );
        void tail.catch(() => {});
      },
      flush: () => tail,
      end: () => child.stdin.end(),
    },
    kill: (signal) => child.kill(signal),
  };
}

/** A trusted native host supplies process creation, while this launcher retains admission and lifecycle. */
export type PairedServiceSpawner = (
  command: readonly string[],
  options: { readonly env: Readonly<Record<string, string>> },
) => PairedServiceChild;

export interface PairedServiceOptions {
  /** Explicit chosen artifact. No credential or token is passed in argv. */
  entrypoint: string;
  profile: SelectedProfile;
  instanceId: string;
  buildId: string;
  apiMajor: number;
  requiredCapabilities: readonly string[];
  capabilities?: string[];
  hostConfiguration?: Json;
  windowsDesktop?: true;
  desktopBrowser?: { readonly endpoint: string; readonly token: string };
  runtimeProtection?: RuntimeProtection;
  startupTimeoutMs?: number;
  /** Optional local preparation budget; does not extend HTTP admission. */
  bootstrapTimeoutMs?: number;
  /** Trusted host observation only; never forwards raw stderr or changes admission. */
  onStartupTiming?: (timing: ServiceStartupTiming) => void;
  /** Explicit hard stop for this owned child; ordinary close otherwise waits for durable drain. */
  shutdownTimeoutMs?: number;
  executable?: string;
  spawnChild?: PairedServiceSpawner;
  /** Trusted native host borrows its original process-owned admission; never startup/config JSON. */
  retainWindowsArtifact?: (
    proof: RuntimeProtection,
    actual: { entrypoint: string; executable: string; buildId: string },
  ) => { readonly arguments: readonly string[]; release(): void };
}
export class PairedServiceError extends Error {
  readonly code: string;
  readonly startupDiagnostic?: ServiceStartupDiagnostic;
  constructor(code: string, startupDiagnostic?: ServiceStartupDiagnostic) {
    super(code);
    this.code = code;
    this.startupDiagnostic = startupDiagnostic;
  }
}
const bootstrapSchema = z.intersection(
  schemas.ServerInfo,
  z.object({
    endpoint: z.string().url(),
    eventEndpoint: z.string().url().optional(),
    token: z.string().min(32).max(256),
  }),
);

async function bootstrapFrom(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<PrivateBootstrap> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let bytes = 0;
  while (!text.includes('\n')) {
    const chunk = await reader.read();
    if (chunk.done) throw new PairedServiceError('bootstrap_channel_closed');
    bytes += chunk.value.byteLength;
    if (bytes > bootstrapLimitBytes) throw new PairedServiceError('bootstrap_too_large');
    text += decoder.decode(chunk.value, { stream: true });
  }
  if (text.slice(text.indexOf('\n') + 1).length)
    throw new PairedServiceError('unexpected_bootstrap_data');
  try {
    return bootstrapSchema.parse(JSON.parse(text.slice(0, text.indexOf('\n'))));
  } catch {
    throw new PairedServiceError('invalid_bootstrap');
  }
}
async function deadline<T>(promise: Promise<T>, milliseconds: number, code: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new PairedServiceError(code)), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function pairedEnvironment(executable: string): Record<string, string> {
  if (process.platform === 'win32' || process.platform === 'darwin') {
    // All paired hosts, including CLI and TUI, supply the ordinary Shell environment.
    // The Service interpreter and dynamic loader must still start under host control.
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => {
        const key = process.platform === 'win32' ? entry[0].toUpperCase() : entry[0];
        return (
          entry[1] !== undefined &&
          key !== 'NODE_OPTIONS' &&
          key !== 'BUN_OPTIONS' &&
          !(process.platform === 'darwin' && key.startsWith('DYLD_'))
        );
      }),
    );
    return runtimeEnvironment(executable, inherited);
  }
  const home = homedir();
  const env: Record<string, string> = {
    ...hostToolLocations(process.env),
    PATH: process.env.PATH ?? '',
    LANG: 'C.UTF-8',
    HOME: home,
  };
  // Preserve the trusted host's network settings and Codex auth on other platforms.
  // Keep raw values for the owning readers; inherit no other host inputs.
  for (const key of [
    'HTTP_PROXY',
    'http_proxy',
    'HTTPS_PROXY',
    'https_proxy',
    'NO_PROXY',
    'no_proxy',
    'CODEX_HOME',
    // Explicit tool locations only. Do not forward login scripts or arbitrary
    // environment variables to the paired Service.
    'JAVA_HOME',
    'ANDROID_HOME',
    'ANDROID_SDK_ROOT',
    'DEVELOPER_DIR',
    'GOPATH',
    'GOROOT',
    'RUSTUP_HOME',
    'CARGO_HOME',
    'VIRTUAL_ENV',
    'CONDA_PREFIX',
    'KITE_MARKETPLACE_NPM_REGISTRY',
    'KITE_MARKETPLACE_PYPI_INDEX',
  ]) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/** A single private paired launch and connection admission; no execution Manager. */
export async function launchPairedService(options: PairedServiceOptions) {
  const selected = selectProfile({
    dataRoot: options.profile.dataRoot,
    profile: options.profile.profile,
  });
  if (
    selected.dataRoot !== options.profile.dataRoot ||
    selected.profileAccessKey !== options.profile.profileAccessKey
  )
    throw new PairedServiceError('profile_identity_mismatch');
  const token = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  const parsed = privateStartupSchema.safeParse({
    profile: {
      dataRoot: options.profile.dataRoot,
      profile: options.profile.profile,
      profileAccessKey: options.profile.profileAccessKey,
    },
    instanceId: options.instanceId,
    buildId: options.buildId,
    token,
    capabilities: options.capabilities,
    hostConfiguration: options.hostConfiguration,
    windowsDesktop: options.windowsDesktop,
    desktopBrowser: options.desktopBrowser,
    ...(options.runtimeProtection ? { runtimeProtection: options.runtimeProtection } : {}),
  });
  if (!parsed.success) throw new PairedServiceError('invalid_startup');
  const startup = parsed.data;
  const encoded = `${JSON.stringify(startup)}\n`;
  if (Buffer.byteLength(encoded) > startupLimitBytes)
    throw new PairedServiceError('startup_too_large');
  const executable = options.executable ?? process.execPath;
  let artifact: ReturnType<typeof retainWindowsPairedArtifact> | undefined;
  if (process.platform === 'win32' && options.runtimeProtection) {
    try {
      const retain =
        options.retainWindowsArtifact ??
        (await import('./windows-paired-artifact')).retainWindowsPairedArtifact;
      artifact = retain(options.runtimeProtection, {
        entrypoint: options.entrypoint,
        executable,
        buildId: options.buildId,
      });
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error
          ? String(error.code)
          : 'paired_artifact_admission_failed';
      throw Object.assign(new PairedServiceError(code), { cause: error });
    }
  }
  const command = [executable, ...(artifact?.arguments ?? []), options.entrypoint];
  const env = pairedEnvironment(executable);
  let child: PairedServiceChild;
  try {
    if (options.spawnChild) child = options.spawnChild(command, { env });
    else if (process.versions.bun) {
      child = Bun.spawn(command, {
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
        env,
        // A Windows caller's console close/Ctrl+C is independent of the Service parent pipe.
        ...(process.platform === 'win32' ? { windowsHide: true } : {}),
      });
    } else child = spawnPairedProcess(command, { env });
  } catch (error) {
    try {
      artifact?.release();
    } catch (cleanupError) {
      throw Object.assign(new PairedServiceError('paired_artifact_close_unknown'), {
        cause: new AggregateError([error, cleanupError]),
      });
    }
    throw error;
  }
  // Only the original child's fulfilled exit establishes that its parent pins can close.
  const retainedArtifact = artifact;
  const exited = retainedArtifact
    ? child.exited.then((code) => {
        try {
          retainedArtifact.release();
        } catch (error) {
          throw Object.assign(new PairedServiceError('paired_artifact_close_unknown'), {
            cause: error,
          });
        }
        return code;
      })
    : child.exited;
  void exited.catch(() => {});
  const stdout = child.stdout.getReader();
  let stderr = '';
  const diagnostics = () =>
    stderr
      .split('\n')
      .filter(Boolean)
      .slice(0, 64)
      .map((line) => {
        try {
          const value = JSON.parse(line) as { code?: unknown };
          return typeof value.code === 'string' && /^[a-z][a-z0-9_]{0,80}$/.test(value.code)
            ? value.code
            : 'unstructured_service_log';
        } catch {
          return 'unstructured_service_log';
        }
      });
  const stderrTask = (async () => {
    const reader = child.stderr.getReader();
    const decoder = new TextDecoder();
    const timingDecoder = new TextDecoder();
    let retainedBytes = 0;
    let timingLine = '';
    let oversizedLine = false;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) return;
        const retained = chunk.value.subarray(0, Math.max(0, 16 * 1024 - retainedBytes));
        retainedBytes += retained.byteLength;
        stderr += decoder.decode(retained, { stream: true });
        if (options.onStartupTiming) {
          for (const part of timingDecoder.decode(chunk.value, { stream: true }).split(/(?<=\n)/)) {
            if (!oversizedLine) {
              oversizedLine = timingLine.length + part.length > 256;
              timingLine += part.slice(0, 256 - timingLine.length);
            }
            if (part.endsWith('\n')) {
              const timing = !oversizedLine && parseServiceStartupTiming(timingLine);
              if (timing) {
                try {
                  options.onStartupTiming(timing);
                } catch {
                  // Host logging is independent of launch and stream cleanup.
                }
              }
              timingLine = '';
              oversizedLine = false;
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  })();
  void stderrTask.catch(() => {});
  let closing: Promise<void> | undefined;
  let client: ReturnType<typeof createClient> | undefined;
  let lifecycle: ReturnType<typeof createServiceLifecycleClient> | undefined;
  let idleShutdownAccepted = false;
  let idleShutdownUnknown = false;
  let childExitCode: number | undefined;
  void exited.then(
    (code) => {
      childExitCode = code;
    },
    () => {},
  );
  const closeOwnedChild = (timeoutMs?: number) => {
    if (closing) return closing;
    closing = (async () => {
      // Explicit Desktop close must reach the original Service before its liveness pipe ends.
      if (!idleShutdownAccepted)
        await lifecycle?.shutdown('cancel', { signal: AbortSignal.timeout(2000) }).catch(() => {});
      lifecycle?.disposeNetwork();
      client?.disposeNetwork();
      try {
        child.stdin.end();
      } catch {
        /* The owned child already closed its pipe. */
      }
      // Parent EOF is independent of every HTTP connection.
      try {
        if (timeoutMs === undefined) await child.exited;
        else await deadline(child.exited, timeoutMs, 'shutdown_timeout');
      } catch {
        child.kill('SIGKILL');
        await child.exited;
      }
      if (!retainedArtifact) {
        await stderrTask;
        try {
          await stdout.cancel();
        } catch {
          /* Already consumed/closed. */
        }
        return;
      }
      // Stream cleanup must still run if closing the native artifact handle fails.
      const completed = await Promise.allSettled([
        exited,
        stderrTask,
        stdout.cancel().catch(() => {
          /* Already consumed/closed. */
        }),
      ]);
      const failures = completed.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      if (failures.length === 1) throw failures[0]!.reason;
      if (failures.length > 1)
        throw Object.assign(new PairedServiceError('paired_close_failed'), {
          cause: new AggregateError(failures.map((failure) => failure.reason)),
        });
    })();
    return closing;
  };
  const close = () => closeOwnedChild(options.shutdownTimeoutMs);
  const closeFailedLaunch = () => closeOwnedChild(options.shutdownTimeoutMs ?? 5000);
  const bootstrapTimeoutMs =
    options.bootstrapTimeoutMs ??
    options.startupTimeoutMs ??
    (process.platform === 'win32' && startup.runtimeProtection ? 60_000 : 10_000);
  try {
    child.stdin.write(encoded);
    await child.stdin.flush();
    const bootstrap = await deadline(bootstrapFrom(stdout), bootstrapTimeoutMs, 'startup_timeout');
    const endpoint = new URL(bootstrap.endpoint);
    if (
      endpoint.protocol !== 'http:' ||
      endpoint.hostname !== '127.0.0.1' ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash
    )
      throw new PairedServiceError('invalid_endpoint');
    if (bootstrap.token !== token) throw new PairedServiceError('bootstrap_token_mismatch');
    if (isDesktopPairedStartup(startup))
      lifecycle = createServiceLifecycleClient({
        endpoint: bootstrap.endpoint,
        token,
        expected: {
          profile: {
            dataRoot: startup.profile.dataRoot,
            name: startup.profile.profile,
            accessKey: startup.profile.profileAccessKey,
          },
          instanceId: startup.instanceId,
        },
      });
    client = createClient({
      endpoint: bootstrap.endpoint,
      eventEndpoint: bootstrap.eventEndpoint,
      token,
      bootstrap,
      expected: {
        profile: {
          dataRoot: selected.dataRoot,
          name: selected.profile,
          accessKey: selected.profileAccessKey,
        },
        apiMajor: options.apiMajor,
        instanceId: options.instanceId,
        buildId: options.buildId,
        requiredCapabilities: options.requiredCapabilities,
      },
    });
    await deadline(client.connect(), options.startupTimeoutMs ?? 10000, 'connection_timeout');
    const requestDesktopShell =
      options.windowsDesktop && bootstrap.storeId
        ? async (preference?: DesktopShellPreference) => {
            if (closing) throw new PairedServiceError('service_draining');
            const storeId = bootstrap.storeId!;
            const url = new URL(desktopShellSettingsPath, endpoint);
            if (preference === undefined) url.searchParams.set('storeId', storeId);
            const response = await fetch(url, {
              method: preference === undefined ? 'GET' : 'PUT',
              headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
              ...(preference !== undefined
                ? { body: JSON.stringify({ expectedStoreId: storeId, preference }) }
                : {}),
              redirect: 'error',
              signal: AbortSignal.timeout(20000),
            });
            if (!response.ok) {
              const failure = (await response.json().catch(() => null)) as { code?: string } | null;
              throw new PairedServiceError(
                failure?.code === 'desktop_shell_backend_unavailable'
                  ? failure.code
                  : 'desktop_shell_settings_unavailable',
              );
            }
            const result = desktopShellSettingsSchema.parse(await response.json());
            if (result.storeId !== storeId)
              throw new PairedServiceError('profile_identity_mismatch');
            return result;
          }
        : undefined;
    let desktopShellWrite = Promise.resolve();
    const desktopShell = requestDesktopShell
      ? (preference?: DesktopShellPreference) => {
          const result = desktopShellWrite.then(() => requestDesktopShell(preference));
          if (preference !== undefined)
            desktopShellWrite = result.then(
              () => {},
              () => {},
            );
          return result;
        }
      : undefined;
    const startupWorktree =
      isDesktopPairedStartup(startup) &&
      bootstrap.storeId &&
      client.serverInfo?.capabilities.includes('desktop_startup_worktree')
        ? async (input: StartupWorktreeRequest, options: { signal?: AbortSignal } = {}) => {
            if (closing) throw new PairedServiceError('service_draining');
            if (input.expectedStoreId !== bootstrap.storeId)
              throw new PairedServiceError('store_identity_mismatch');
            const checked = startupWorktreeRequestSchema.parse(input);
            const deadline = AbortSignal.timeout(
              checked.operation === 'storageRemove'
                ? 165000
                : checked.operation === 'storageInspect'
                  ? 40000
                  : 20000,
            );
            options.signal?.throwIfAborted();
            try {
              const response = await fetch(new URL(desktopStartupWorktreePath, endpoint), {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(checked),
                redirect: 'error',
                signal: options.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
              });
              const body = await response.json();
              if (!response.ok) {
                const code = body && typeof body === 'object' && 'code' in body ? body.code : null;
                if (
                  response.status < 500 &&
                  typeof code === 'string' &&
                  /^[a-z][a-z0-9_]{1,80}$/.test(code)
                )
                  throw new PairedServiceError(code);
              } else {
                const result = startupWorktreeReceiptSchema.parse(body);
                if (
                  result.storage &&
                  (!checked.operation.startsWith('storage') ||
                    result.storage.storeId !== checked.expectedStoreId)
                )
                  throw new PairedServiceError('store_identity_mismatch');
                if (result.attempts.some((attempt) => attempt.storeId !== bootstrap.storeId))
                  throw new PairedServiceError('store_identity_mismatch');
                if (
                  result.changes &&
                  (checked.operation !== 'changes' ||
                    result.changes.storeId !== checked.expectedStoreId ||
                    result.changes.sessionId !== checked.sessionId ||
                    result.changes.workspaceId !== checked.workspaceId)
                )
                  throw new PairedServiceError('execution_root_scope_mismatch');
                return result;
              }
            } catch (error) {
              if (error instanceof PairedServiceError) throw error;
            }
            throw new PairedServiceError(
              checked.operation === 'lookup' ||
                checked.operation === 'changes' ||
                checked.operation === 'storageInspect' ||
                checked.operation === 'storageList'
                ? 'startup_worktree_unavailable'
                : 'startup_worktree_outcome_unknown',
            );
          }
        : undefined;
    async function requestDesktopWorktreeSettings(directory?: string | null) {
      if (closing) throw new PairedServiceError('service_draining');
      const storeId = bootstrap.storeId!;
      const url = new URL(desktopWorktreeSettingsPath, endpoint);
      if (directory === undefined) url.searchParams.set('storeId', storeId);
      const response = await fetch(url, {
        method: directory === undefined ? 'GET' : 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(directory !== undefined
          ? { body: JSON.stringify({ expectedStoreId: storeId, directory }) }
          : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) {
        const failure = (await response.json().catch(() => null)) as { code?: string } | null;
        throw new PairedServiceError(
          failure?.code === 'desktop_worktree_directory_invalid'
            ? failure.code
            : 'desktop_worktree_settings_unavailable',
        );
      }
      const result = desktopWorktreeSettingsSchema.parse(await response.json());
      if (result.storeId !== storeId) throw new PairedServiceError('profile_identity_mismatch');
      return result;
    }
    let desktopWorktreeWrite = Promise.resolve();
    const desktopWorktreeSettings = startupWorktree
      ? (directory?: string | null) => {
          const result = desktopWorktreeWrite.then(() => requestDesktopWorktreeSettings(directory));
          if (directory !== undefined)
            desktopWorktreeWrite = result.then(
              () => {},
              () => {},
            );
          return result;
        }
      : undefined;
    const googleWorkspace: GoogleWorkspacePort | undefined =
      isDesktopPairedStartup(startup) && bootstrap.storeId
        ? async (input, signal) => {
            if (closing || input.expectedStoreId !== bootstrap.storeId)
              throw new PairedServiceError('google_workspace_scope_changed');
            const response = await fetch(new URL(googleWorkspacePath, endpoint), {
              method: 'POST',
              headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
              body: JSON.stringify(input),
              redirect: 'error',
              signal: AbortSignal.any([
                signal,
                AbortSignal.timeout(input.action === 'connect' ? 240000 : 20000),
              ]),
            });
            if (!response.ok) {
              const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
              const code = body?.code;
              throw new PairedServiceError(
                typeof code === 'string' && /^google_workspace_[a-z_]{1,60}$/.test(code)
                  ? code
                  : 'google_workspace_unavailable',
              );
            }
            return googleWorkspaceResponse.parse(await response.json());
          }
        : undefined;
    const pluginAuthorization: PluginAuthorizationPort | undefined =
      isDesktopPairedStartup(startup) && bootstrap.storeId
        ? async (input, signal) => {
            if (closing || input.expectedStoreId !== bootstrap.storeId)
              throw new PairedServiceError('mcp_oauth_scope_changed');
            const deadline = AbortSignal.timeout(
              input.operation === 'save' && input.attemptId ? 65000 : signal ? 18000 : 15000,
            );
            const response = await fetch(new URL(pluginAuthorizationPath, endpoint), {
              method: 'POST',
              headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
              body: JSON.stringify(input),
              redirect: 'error',
              signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
            });
            const body = await response.json();
            if (!response.ok) {
              const code = pluginAuthorizationError.safeParse(
                body && typeof body === 'object' && 'code' in body ? body.code : undefined,
              );
              throw new PairedServiceError(
                code.success ? code.data : 'mcp_credential_store_unavailable',
              );
            }
            return pluginAuthorizationResult.parse(body);
          }
        : undefined;
    const pluginCatalogue: PluginCataloguePort | undefined =
      isDesktopPairedStartup(startup) && bootstrap.storeId
        ? async (input, signal) => {
            if (closing || input.expectedStoreId !== bootstrap.storeId)
              throw new PairedServiceError('mcp_plugin_catalogue_unavailable');
            const response = await fetch(new URL(pluginCataloguePath, endpoint), {
              method: 'POST',
              headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
              body: JSON.stringify(input),
              redirect: 'error',
              signal: AbortSignal.any([signal, AbortSignal.timeout(18000)]),
            });
            const body = await response.json();
            if (!response.ok) {
              if (
                body &&
                typeof body === 'object' &&
                'code' in body &&
                body.code === 'mcp_plugin_skill_changed'
              )
                throw new PairedServiceError('mcp_plugin_skill_changed');
              throw new PairedServiceError('mcp_plugin_catalogue_unavailable');
            }
            return pluginCatalogueResponse.parse(body);
          }
        : undefined;
    const registryMcpCredential =
      isDesktopPairedStartup(startup) && bootstrap.storeId
        ? async (input: RegistryMcpCredentialRequest, options: { signal?: AbortSignal } = {}) => {
            if (closing) throw new PairedServiceError('service_draining');
            if (input.expectedStoreId !== bootstrap.storeId)
              throw new PairedServiceError('store_identity_mismatch');
            options.signal?.throwIfAborted();
            const deadline = AbortSignal.timeout(20000);
            try {
              const response = await fetch(new URL(registryMcpCredentialPath, endpoint), {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(input),
                redirect: 'error',
                signal: options.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
              });
              const body = await response.json();
              if (!response.ok) {
                const code = body && typeof body === 'object' && 'code' in body ? body.code : null;
                if (
                  typeof code === 'string' &&
                  [
                    'invalid_request',
                    'store_identity_mismatch',
                    'mcp_credential_store_unavailable',
                    'mcp_registry_credential_scope_changed',
                    'mcp_registry_credential_observation_changed',
                    'mcp_registry_credential_busy',
                    'mcp_registry_credential_outcome_unknown',
                  ].includes(code)
                )
                  throw new PairedServiceError(code);
              } else {
                const checked = registryMcpCredentialResponseSchema.safeParse(body);
                if (checked.success) return checked.data;
              }
            } catch (error) {
              if (error instanceof PairedServiceError) throw error;
            }
            throw new PairedServiceError(
              input.operation === 'status'
                ? 'mcp_credential_store_unavailable'
                : 'mcp_registry_credential_outcome_unknown',
            );
          }
        : undefined;
    const registryPackageConfiguration =
      isDesktopPairedStartup(startup) && bootstrap.storeId
        ? async (input: RegistryPackageConfigurationRequest) => {
            if (closing) throw new PairedServiceError('service_draining');
            if (input.expectedStoreId !== bootstrap.storeId)
              throw new PairedServiceError('store_identity_mismatch');
            try {
              const response = await fetch(new URL(registryPackageConfigurationPath, endpoint), {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(input),
                redirect: 'error',
                signal: AbortSignal.timeout(20000),
              });
              if (response.status === 404)
                throw new PairedServiceError('mcp_registry_package_config_unavailable');
              const body = await response.json();
              if (response.ok) {
                const checked = registryPackageConfigurationResponseSchema.safeParse(body);
                if (checked.success) return checked.data;
              } else {
                const code = body && typeof body === 'object' && 'code' in body ? body.code : null;
                if (
                  typeof code === 'string' &&
                  (code === 'invalid_request' || registryPackageConfigurationErrors.includes(code))
                )
                  throw new PairedServiceError(code);
              }
            } catch (error) {
              if (error instanceof PairedServiceError) throw error;
            }
            throw new PairedServiceError(
              input.operation === 'status'
                ? 'mcp_registry_package_config_unavailable'
                : 'mcp_registry_package_config_outcome_unknown',
            );
          }
        : undefined;
    const registryPython =
      isDesktopPairedStartup(startup) && bootstrap.storeId
        ? async (input: RegistryPythonRequest) => {
            if (closing) throw new PairedServiceError('service_draining');
            if (input.expectedStoreId !== bootstrap.storeId)
              throw new PairedServiceError('store_identity_mismatch');
            try {
              const response = await fetch(new URL(registryPythonPath, endpoint), {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(input),
                redirect: 'error',
                signal: AbortSignal.timeout(30000),
              });
              if (response.status === 404)
                throw new PairedServiceError('mcp_registry_python_unavailable');
              const body = await response.json();
              if (response.ok) {
                const checked = registryPythonResponseSchema.safeParse(body);
                if (checked.success) return checked.data;
              } else {
                const code = body && typeof body === 'object' && 'code' in body ? body.code : null;
                if (typeof code === 'string' && registryPythonErrors.includes(code))
                  throw new PairedServiceError(code);
              }
            } catch (error) {
              if (error instanceof PairedServiceError) throw error;
            }
            throw new PairedServiceError(
              input.operation === 'status'
                ? 'mcp_registry_python_unavailable'
                : 'mcp_registry_python_outcome_unknown',
            );
          }
        : undefined;
    const publishMarketplace =
      isDesktopPairedStartup(startup) && bootstrap.storeId
        ? async (input: MarketplacePublicationRequest) => {
            if (closing) throw new PairedServiceError('service_draining');
            if (input.expectedStoreId !== bootstrap.storeId)
              throw new PairedServiceError('store_identity_mismatch');
            try {
              const response = await fetch(new URL(marketplacePublicationPath, endpoint), {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(input),
                redirect: 'error',
                signal: AbortSignal.timeout(20000),
              });
              if (response.status === 204) return;
              const body = await response.json();
              const code = body && typeof body === 'object' && 'code' in body ? body.code : null;
              if (typeof code === 'string' && marketplacePublicationErrors.includes(code))
                throw new PairedServiceError(code);
            } catch (error) {
              if (error instanceof PairedServiceError) throw error;
            }
            throw new PairedServiceError('plugin_update_outcome_unknown');
          }
        : undefined;
    const setUserSkillEnabled =
      isDesktopPairedStartup(startup) && bootstrap.storeId
        ? async (input: UserSkillEnablement) => {
            if (closing) throw new PairedServiceError('service_draining');
            if (input.expectedStoreId !== bootstrap.storeId)
              throw new PairedServiceError('store_identity_mismatch');
            try {
              const response = await fetch(new URL(userSkillEnablementPath, endpoint), {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(input),
                redirect: 'error',
                signal: AbortSignal.timeout(20000),
              });
              if (response.status === 204) return;
              const body = await response.json();
              const code = body && typeof body === 'object' && 'code' in body ? body.code : null;
              if (typeof code === 'string' && userSkillEnablementErrors.includes(code))
                throw new PairedServiceError(code);
            } catch (error) {
              if (error instanceof PairedServiceError) throw error;
            }
            throw new PairedServiceError('skill_enablement_outcome_unknown');
          }
        : undefined;
    const stdoutTask = (async () => {
      try {
        while (true) {
          const next = await stdout.read();
          if (next.done) return;
          if (next.value.byteLength) throw new PairedServiceError('unexpected_bootstrap_data');
        }
      } catch {
        if (!closing) await closeFailedLaunch();
      }
    })();
    void stdoutTask.catch(() => {});
    return {
      client,
      bootstrap,
      readStorage:
        isDesktopPairedStartup(startup) && bootstrap.storeId
          ? async (expectedStoreId: string) => {
              if (closing || expectedStoreId !== bootstrap.storeId)
                throw new PairedServiceError('storage_unavailable');
              const response = await fetch(new URL(storageUsagePath, endpoint), {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ expectedStoreId }),
                redirect: 'error',
                signal: AbortSignal.timeout(120_000),
              });
              if (!response.ok) throw new PairedServiceError('storage_unavailable');
              const usage = storageUsageResponse.parse(await response.json());
              if (usage.storeId !== expectedStoreId)
                throw new PairedServiceError('store_identity_mismatch');
              return usage;
            }
          : undefined,
      readReplyPreview:
        isDesktopPairedStartup(startup) && bootstrap.storeId
          ? async (input: z.infer<typeof replyPreviewRequest>) => {
              if (closing || input.expectedStoreId !== bootstrap.storeId)
                throw new PairedServiceError('service_draining');
              const response = await fetch(new URL(replyPreviewPath, endpoint), {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(input),
                redirect: 'error',
                signal: AbortSignal.timeout(3000),
              });
              if (!response.ok) throw new PairedServiceError('reply_preview_unavailable');
              return replyPreviewResponse.parse(await response.json());
            }
          : undefined,
      desktopShell,
      desktopSandbox:
        options.windowsDesktop && bootstrap.storeId
          ? async (enabled?: boolean) => {
              if (closing) throw new PairedServiceError('service_draining');
              const response = await fetch(new URL(desktopSandboxPath, endpoint), {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ expectedStoreId: bootstrap.storeId, enabled }),
                redirect: 'error',
                signal: AbortSignal.timeout(10000),
              });
              if (!response.ok) throw new PairedServiceError('sandbox_guard_unavailable');
              return desktopSandboxReply.parse(await response.json());
            }
          : undefined,
      desktopWorktreeSettings,
      startupWorktree,
      registryMcpCredential,
      pluginCatalogue,
      pluginAuthorization,
      googleWorkspace,
      registryPackageConfiguration,
      registryPython,
      publishMarketplace,
      setUserSkillEnabled,
      async showComputerGuide() {
        if (closing || process.platform !== 'darwin' || !isDesktopPairedStartup(startup))
          return false;
        const program = desktopRuntime(options.entrypoint)?.desktopCli;
        return program ? showMacComputerGuide(program) : false;
      },
      pid: child.pid,
      exited,
      get diagnostics() {
        return diagnostics();
      },
      get startupDiagnostic() {
        return parseServiceStartupDiagnostic(stderr);
      },
      async idleShutdownStatus() {
        if (!lifecycle || closing) throw new PairedServiceError('service_draining');
        if (idleShutdownAccepted || (idleShutdownUnknown && childExitCode === 0)) {
          idleShutdownAccepted = true;
          return 'sealed' as const;
        }
        const status = await lifecycle.getStatus({ signal: AbortSignal.timeout(2000) });
        if (idleShutdownUnknown && (status.state === 'draining' || status.state === 'closed')) {
          idleShutdownAccepted = true;
          return 'sealed' as const;
        }
        if (status.state !== 'accepting') throw new PairedServiceError('service_draining');
        return status.busy ? ('busy' as const) : ('idle' as const);
      },
      async tryShutdownIfIdle() {
        if (!lifecycle || closing) throw new PairedServiceError('service_draining');
        try {
          await lifecycle.shutdown('if_idle', { signal: AbortSignal.timeout(2000) });
          idleShutdownAccepted = true;
          return true;
        } catch (error) {
          if (error instanceof ClientError && error.code === 'lifecycle_busy') return false;
          if (error instanceof ClientError && error.code === 'network_outcome_unknown')
            idleShutdownUnknown = true;
          throw error;
        }
      },
      close,
    };
  } catch (error) {
    if (!retainedArtifact) await closeFailedLaunch();
    else {
      try {
        await closeFailedLaunch();
      } catch (cleanupError) {
        const code =
          cleanupError instanceof PairedServiceError ? cleanupError.code : 'paired_close_failed';
        throw Object.assign(new PairedServiceError(code, parseServiceStartupDiagnostic(stderr)), {
          cause: new AggregateError([error, cleanupError]),
        });
      }
    }
    const startupDiagnostic = parseServiceStartupDiagnostic(stderr);
    if (error instanceof PairedServiceError)
      throw new PairedServiceError(error.code, startupDiagnostic);
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String(error.code)
        : 'paired_startup_failed';
    throw new PairedServiceError(
      /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : 'paired_startup_failed',
      startupDiagnostic,
    );
  }
}
