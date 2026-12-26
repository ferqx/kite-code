import {
  type JobContext,
  type JobDefinition,
  type JobHandle,
  JobStartError,
  type StopConfirmation,
} from '../extensions';
import type { RuntimeCapabilities } from './capabilities';
import {
  markProjectLimit,
  offerShellRecovery,
  type RecoveryGrant,
  type RecoveryHost,
} from './diagnosis';
import { recoveryContext } from './grants';
import { processListeners } from './listeners';
import { PortManager } from './ports';
import type { HostShellExecutionScope } from './sandbox';

type ManagedStart = (owners: WeakMap<JobHandle, JobDefinition>) => Promise<JobHandle>;
type Launch =
  | { kind: 'preview' | 'direct'; start: ManagedStart }
  | {
      kind: 'worktree' | 'shell' | 'office';
      projectValidation?: boolean;
      command: string;
      backend: JobDefinition;
      scope: HostShellExecutionScope;
    }
  | {
      kind: 'recovery';
      command: string;
      backend: JobDefinition;
      grant: RecoveryGrant;
      original: JobHandle;
    };
export type ExecutionPlan = Readonly<{
  context: JobContext;
  cwd: string;
  launch: Launch;
}>;
interface Attempt {
  plan: ExecutionPlan;
  backend: JobDefinition;
  cancel?: Promise<StopConfirmation>;
  disposal?: Promise<void>;
}

// A runtime belongs to one host/workspace binding. Only a live handle selects
// its backend. Process IDs, stored references and model inputs cannot do so.
export class ExecutionRuntime {
  readonly ports = new PortManager();
  private readonly active = new WeakMap<JobHandle, Attempt>();
  private readonly recoverable = new WeakMap<
    JobHandle,
    { plan: ExecutionPlan; grant: RecoveryGrant }
  >();
  private readonly running = new Map<string, Map<string, JobHandle | undefined>>();
  private readonly onDispose?: (handle: JobHandle) => void;
  readonly capabilities: RuntimeCapabilities;
  constructor(capabilities: RuntimeCapabilities, onDispose?: (handle: JobHandle) => void) {
    this.onDispose = onDispose;
    this.capabilities = capabilities;
  }
  offerRecovery(handle: JobHandle, host: RecoveryHost) {
    const { plan } = this.attempt(handle);
    if (
      !this.capabilities.recovery ||
      plan.launch.kind !== 'shell' ||
      plan.launch.scope.network !== 'none' ||
      plan.launch.scope.filesystem !== 'workspace_write' ||
      plan.launch.scope.gui
    )
      return;
    const nativeAvailable =
      host.nativeAvailable &&
      this.capabilities.nativeValidation &&
      this.capabilities.seatbelt !== 'blocked';
    offerShellRecovery(handle, {
      ...host,
      nativeAvailable,
      hasBundledRuntime: this.capabilities.hasBundledRuntime,
      loginSession: this.capabilities.loginSession,
      prepare: async (grant) => {
        if (grant.kind === 'native' && !nativeAvailable)
          throw new JobStartError(undefined, 'shell_recovery_unavailable');
        const launch = await host.prepare(grant);
        // Hand over a one-shot launch only after the coordinator has both
        // a committed approval and a confirmed stop of the original.
        return async () => {
          this.recoverable.set(handle, { plan, grant });
          try {
            return await launch();
          } finally {
            this.recoverable.delete(handle);
          }
        };
      },
    });
  }
  async start(plan: ExecutionPlan): Promise<JobHandle> {
    const { context, launch } = plan;
    const { sessionId, executionId, signal } = context;
    if (signal.aborted) throw new JobStartError(undefined, 'shell_start_cancelled');
    const existing = this.running.get(sessionId) ?? new Map<string, JobHandle | undefined>();
    if (existing.has(executionId)) throw new JobStartError(undefined, 'execution_already_running');
    if (launch.kind === 'recovery') {
      const prior = this.recoverable.get(launch.original);
      if (
        !prior ||
        prior.plan.context !== context ||
        prior.plan.cwd !== plan.cwd ||
        prior.grant !== launch.grant ||
        prior.plan.launch.kind !== 'shell' ||
        prior.plan.launch.command !== launch.command
      )
        throw new JobStartError(undefined, 'shell_recovery_unavailable');
      this.recoverable.delete(launch.original);
    }
    existing.set(executionId, undefined);
    this.running.set(sessionId, existing);
    let backend: JobDefinition | undefined;
    try {
      let handle: JobHandle;
      if ('backend' in launch) {
        backend = launch.backend;
        const actual =
          launch.kind === 'recovery'
            ? recoveryContext(context, launch.grant, launch.original)
            : context;
        try {
          handle = await backend.start({ command: launch.command }, actual);
        } catch (error) {
          // Only a bounded copy that exhausted its budget before dispatch
          // qualifies. An unverified file, changed link or I/O error is final.
          if (
            launch.kind !== 'shell' ||
            !launch.projectValidation ||
            !this.capabilities.nativeValidation ||
            !(error instanceof JobStartError) ||
            error.handle ||
            error.message !== 'project_view_unavailable' ||
            !(error.cause instanceof Error) ||
            error.cause.message !== 'project_view_limit'
          )
            throw error;
          handle = {
            reference: { executionId, preparation: 'project_view_limit', processStarted: false },
          };
          markProjectLimit(handle);
          backend = {
            ...backend,
            async *observe() {
              yield {
                type: 'terminal',
                supervision: 'ended',
                result: {
                  outcome: 'failed',
                  content: 'project_view_limit',
                  details: { processStarted: false, reason: 'project_view_limit' },
                },
              };
            },
            async cancel() {
              return { status: 'already_finished' };
            },
            async dispose() {},
          };
        }
      } else {
        const owners = new WeakMap<JobHandle, JobDefinition>();
        handle = await launch.start(owners);
        backend = owners.get(handle);
        if (!backend) throw Error('missing_execution_owner');
      }
      existing.set(executionId, handle);
      this.active.set(handle, { plan, backend });
      return handle;
    } catch (error) {
      if (error instanceof JobStartError && error.handle && backend)
        this.active.set(error.handle, { plan, backend });
      else this.release(context);
      throw error;
    }
  }
  private release({ sessionId, executionId }: JobContext) {
    const ids = this.running.get(sessionId);
    ids?.delete(executionId);
    if (!ids?.size) this.running.delete(sessionId);
  }
  private attempt(handle: JobHandle) {
    const attempt = this.active.get(handle);
    if (!attempt) throw Error('invalid_execution_handle');
    return attempt;
  }
  async listening(sessionId: string, executionId: string) {
    const handle = this.running.get(sessionId)?.get(executionId);
    if (!handle) return;
    const { launch } = this.attempt(handle).plan;
    if (launch.kind !== 'shell' && launch.kind !== 'recovery') return;
    if (
      process.platform === 'darwin' &&
      (launch.kind === 'recovery'
        ? !['local_ip', 'internet'].includes(launch.grant.network)
        : launch.scope.network === 'none')
    )
      return;
    const sockets = await this.listeners(handle);
    return sockets?.slice(0, 16).map(({ address, port }) => ({ address, port }));
  }
  async listeners(handle: JobHandle) {
    const attempt = this.attempt(handle);
    if (attempt.disposal || attempt.cancel) return;
    const endpoints = await processListeners(handle, attempt.plan.context);
    if (this.active.get(handle) === attempt && !attempt.disposal && !attempt.cancel)
      return endpoints;
    return undefined;
  }
  observe(handle: JobHandle) {
    return this.attempt(handle).backend.observe(handle);
  }
  cancel(handle: JobHandle) {
    const attempt = this.attempt(handle);
    attempt.cancel ??= attempt.backend.cancel(handle).finally(() => {
      attempt.cancel = undefined;
    });
    return attempt.cancel;
  }
  async dispose(handle: JobHandle) {
    const attempt = this.active.get(handle);
    if (!attempt) return;
    attempt.disposal ??= this.close(handle, attempt).catch((error) => {
      attempt.disposal = undefined;
      throw error;
    });
    return attempt.disposal;
  }
  private async close(handle: JobHandle, attempt: Attempt) {
    this.onDispose?.(handle);
    await attempt.backend.dispose(handle);
    this.active.delete(handle);
    this.release(attempt.plan.context);
  }
}
