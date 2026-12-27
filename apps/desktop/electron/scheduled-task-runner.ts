import { createHash } from 'node:crypto';
import {
  type AgentClient,
  ClientError,
  type Command,
  canonicalCallerCommandRequest,
  readOrdinaryCommandApplication,
  type SessionView,
  type StartCommandRequest,
} from '@kite-ai/client';
import { legacyProjectlessWorkspaceId } from '../src/native-projectless';
import type { NativeScheduledResult } from '../src/scheduled-bridge';
import type {
  ScheduledTaskRun,
  ScheduledTaskRunUpdate,
  ScheduledTaskSaveInput,
} from '../src/scheduled-task-types';
import type { StartupWorktreePort } from './conversation-worktree';
import type { PrivateData } from './private-data';
import { registerProjectlessWorkspace } from './projectless-workspace';
import { jobReportCommandId } from './recovery';
import {
  type NativeScheduledTaskData,
  parseScheduledTaskInput,
  validateScheduledTaskInput,
} from './scheduled-tasks';
import { scheduledWorktree, worktreeError, worktreeProgress } from './scheduled-worktree';

export type ScheduledTaskClock = {
  now(): number;
  setTimeout(callback: () => void, delay: number): unknown;
  clearTimeout(handle: unknown): void;
};
const clock: ScheduledTaskClock = {
  now: Date.now,
  setTimeout: (callback, delay) => setTimeout(callback, delay),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
const runWorkspaceId = (run: ScheduledTaskRun) =>
  run.task.workspaceId ?? run.workspaceId ?? legacyProjectlessWorkspaceId(run.sessionId);
const startRequest = (run: ScheduledTaskRun): StartCommandRequest => ({
  kind: 'run.start',
  expectedStoreId: run.task.storeId,
  commandId: run.startCommandId,
  content: run.task.prompt,
  modelId: run.task.modelId,
  ...(run.task.reasoningEffort === undefined ? {} : { reasoningEffort: run.task.reasoningEffort }),
});
const requestDigest = (run: ScheduledTaskRun) =>
  createHash('sha256')
    .update(canonicalCallerCommandRequest(startRequest(run)))
    .digest('hex');
const terminal = (run: Pick<ScheduledTaskRun, 'status'>) =>
  ['completed', 'failed', 'cancelled'].includes(run.status);
const errorCode = (error: unknown) =>
  error instanceof ClientError ? error.code : 'scheduled_outcome_unknown';
const rejected = (error: unknown) =>
  error instanceof ClientError &&
  !!error.problem &&
  error.status !== undefined &&
  error.status >= 400 &&
  error.status < 500 &&
  ![408, 425, 429].includes(error.status);

/** Desktop-owned scheduling only. All model work and permissions remain ordinary Service work. */
export class ScheduledTaskRunner {
  private readonly clock: ScheduledTaskClock;
  private timer?: unknown;
  private stopped = true;
  private claimsPaused = false;
  private work?: Promise<void>;
  private readonly active = new Map<string, Promise<void>>();
  private readonly manual = new Set<Promise<unknown>>();
  private readonly deleted = new Set<string>();
  private readonly legacyChecks = new Map<string, number>();
  private legacyCheckSequence = 0;
  private readonly client: AgentClient;
  private readonly data: NativeScheduledTaskData &
    Pick<PrivateData, 'begin' | 'finish'> &
    Partial<Pick<PrivateData, 'configurations'>>;
  private readonly options: {
    worktree?: StartupWorktreePort;
    clock?: ScheduledTaskClock;
    timeZone?: () => string;
    pollMs?: number;
    changed?: () => void;
    projectlessRoot?: string;
  };
  constructor(
    client: AgentClient,
    data: NativeScheduledTaskData &
      Pick<PrivateData, 'begin' | 'finish'> &
      Partial<Pick<PrivateData, 'configurations'>>,
    options: {
      worktree?: StartupWorktreePort;
      clock?: ScheduledTaskClock;
      timeZone?: () => string;
      pollMs?: number;
      changed?: () => void;
      projectlessRoot?: string;
    } = {},
  ) {
    this.client = client;
    this.data = data;
    this.options = options;
    this.clock = options.clock ?? clock;
  }
  list() {
    this.syncLocalClock();
    const result: NativeScheduledResult = {
      kind: 'scheduled.tasks',
      tasks: this.data.scheduledTasks(),
      runs: [],
    };
    // Budget actual UTF-8 JSON, including escaping, below the IPC envelope limit.
    const budget = 3 * 1024 * 1024;
    let bytes = Buffer.byteLength(JSON.stringify(result));
    if (bytes > budget) throw Error('scheduled_result_too_large');
    const counts = new Map<string, number>();
    const candidates = this.data
      .scheduledTaskRuns()
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
    for (const { task, ...history } of candidates) {
      const persisted = { ...history, originStoreId: task.storeId };
      const run =
        terminal(persisted) &&
        persisted.settlementVersion !== 1 &&
        task.storeId === this.client.serverInfo?.storeId
          ? {
              ...persisted,
              status: 'unknown' as const,
              error: persisted.error ?? 'scheduled_task_history_unverified',
            }
          : persisted;
      if (result.runs.length >= 128) break;
      const count = counts.get(run.taskId) ?? 0;
      if (count >= 20) continue;
      const added = Buffer.byteLength(JSON.stringify(run)) + (result.runs.length ? 1 : 0);
      if (bytes + added > budget) break;
      result.runs.push(run);
      counts.set(run.taskId, count + 1);
      bytes += added;
    }
    return result;
  }
  private assertStore(storeId: string) {
    if (!storeId || this.client.serverInfo?.storeId !== storeId)
      throw new ClientError('store_identity_mismatch');
  }
  private localTimeZone() {
    return this.options.timeZone?.() ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  }
  private syncLocalClock() {
    const storeId = this.client.serverInfo?.storeId;
    if (storeId)
      this.data.syncScheduledTaskTimeZone(this.localTimeZone(), this.clock.now(), storeId);
  }
  async save(input: ScheduledTaskSaveInput, operation: 'create' | 'update') {
    this.syncLocalClock();
    const candidate = structuredClone(input);
    const original = parseScheduledTaskInput({
      ...candidate,
      schedule: {
        ...candidate.schedule,
        timeZone: candidate.schedule.fixedTimeZone ?? this.localTimeZone(),
      },
    });
    const resolveSaveInput = () => {
      const existing = this.data.scheduledTasks().find((task) => task.id === original.id);
      if ((original.id && this.deleted.has(original.id)) || (operation === 'update' && !existing))
        throw Error('scheduled_task_not_found');
      // A legacy create retry or an edit without a new choice keeps its original mode.
      const defaultMode = existing && existing.permissionMode === undefined ? undefined : 'auto';
      const permissionMode =
        original.permissionMode ??
        (operation === 'update' ? existing?.permissionMode : defaultMode);
      const resolved = validateScheduledTaskInput({
        ...original,
        permissionMode,
        schedule: {
          ...original.schedule,
          // Editing an older task must not turn a skipped occurrence into a catch-up run.
          missed: operation === 'update' ? existing?.schedule.missed : undefined,
        },
      });
      if (
        operation === 'create' &&
        existing &&
        JSON.stringify(validateScheduledTaskInput(existing)) !==
          JSON.stringify({
            ...resolved,
            schedule: { ...resolved.schedule, timeZone: existing.schedule.timeZone },
          })
      )
        throw Error('scheduled_task_identity_conflict');
      return resolved;
    };
    resolveSaveInput();
    this.assertStore(original.storeId);
    if (original.independentWorktree && !this.options.worktree)
      throw Error('scheduled_worktree_unavailable');
    if (original.workspaceId === null && !this.options.projectlessRoot)
      throw Error('scheduled_projectless_unavailable');
    const [workspaces, models] = await Promise.all([
      original.workspaceId === null ? undefined : this.client.listAllWorkspaces(),
      this.client.getModelSettings('user', { storeId: original.storeId }),
    ]);
    this.assertStore(original.storeId);
    if (workspaces && !workspaces.some((workspace) => workspace.id === original.workspaceId))
      throw Error('scheduled_workspace_missing');
    const model = models.models.find(
      (model) => model.id === original.modelId && model.enabled && model.configured,
    );
    if (!model) throw Error('scheduled_model_unavailable');
    if (
      original.reasoningEffort !== undefined &&
      !model.reasoningEffortChoices?.includes(original.reasoningEffort) &&
      original.reasoningEffort !== model.reasoningEffort
    )
      throw Error('scheduled_reasoning_effort_unavailable');
    // Explicit creates preserve the renderer retry identity; updates never recreate a
    // deleted target after their read-only validation, including outside NativeCaller.
    const resolved = resolveSaveInput();
    this.data.saveScheduledTask(
      {
        ...resolved,
        schedule: {
          ...resolved.schedule,
          timeZone: resolved.schedule.fixedTimeZone ?? this.localTimeZone(),
        },
      },
      this.clock.now(),
    );
    this.changed();
    return this.list();
  }
  delete(id: string) {
    this.data.deleteScheduledTask(id);
    this.deleted.add(id);
    this.changed();
    return this.list();
  }
  private pendingRemoval(storeId: string, modelId: string) {
    return this.data
      .configurations?.()
      .some(
        (row) =>
          row.kind === 'provider' &&
          row.input.expectedStoreId === storeId &&
          row.detachModelIds?.includes(modelId),
      );
  }
  async toggle(id: string, enabled: boolean) {
    this.syncLocalClock();
    const task = this.data.scheduledTasks().find((task) => task.id === id);
    if (!task) throw Error('scheduled_task_missing');
    const { nextRunAt: _next, createdAt: _created, updatedAt: _updated, ...input } = task;
    if (!task.modelId) {
      if (enabled) throw Error('scheduled_model_unavailable');
      return this.list();
    }
    // Pausing must remain possible even when the configured model is unavailable.
    if (!enabled) {
      this.data.saveScheduledTask({ ...input, enabled }, this.clock.now());
      this.changed();
      return this.list();
    }
    return this.save({ ...input, enabled }, 'update');
  }
  runNow(id: string) {
    this.syncLocalClock();
    const work = this.runManual(id);
    this.manual.add(work);
    void work.then(
      () => this.manual.delete(work),
      () => this.manual.delete(work),
    );
    return work;
  }
  private async runManual(id: string) {
    if (this.stopped) throw Error('scheduled_runner_stopped');
    if (this.claimsPaused) throw Error('service_draining');
    const task = this.data.scheduledTasks().find((item) => item.id === id);
    if (task) this.assertStore(task.storeId);
    if (
      this.data
        .scheduledTaskRuns(id)
        .some(
          (run) =>
            run.task.storeId === this.client.serverInfo?.storeId &&
            terminal(run) &&
            run.settlementVersion !== 1,
        )
    ) {
      await this.verifyLegacy(new Set([id]));
      if (this.stopped) throw Error('scheduled_runner_stopped');
    }
    if (
      this.data
        .scheduledTaskRuns(id)
        .some(
          (run) =>
            run.task.storeId === this.client.serverInfo?.storeId &&
            terminal(run) &&
            run.settlementVersion !== 1,
        )
    )
      throw Error('scheduled_task_history_unverified');
    if (this.claimsPaused) throw Error('service_draining');
    const current = this.data.scheduledTasks().find((task) => task.id === id);
    if (current && this.pendingRemoval(current.storeId, current.modelId))
      throw Error('configuration_mutation_pending');
    const run = this.data.claimScheduledTask(id, this.clock.now(), {
      manual: true,
      storeId: this.client.serverInfo?.storeId,
    });
    if (!run) throw Error('scheduled_task_not_started');
    await this.launch(run);
    this.changed();
    return this.list();
  }
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    void this.tick().catch(() => {});
  }
  pauseClaimsIfIdle(): (() => void) | undefined {
    if (this.active.size || this.manual.size || this.claimsPaused) return undefined;
    this.claimsPaused = true;
    return () => {
      this.claimsPaused = false;
    };
  }
  async stop() {
    this.stopped = true;
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer);
    this.timer = undefined;
    await this.work;
    await Promise.allSettled(this.manual);
    await Promise.all(this.active.values());
  }
  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.work) return this.work;
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer);
    this.timer = undefined;
    this.work = this.cycle().finally(() => {
      this.work = undefined;
      this.arm();
    });
    return this.work;
  }
  private arm() {
    if (this.stopped || this.timer !== undefined) return;
    this.timer = this.clock.setTimeout(() => {
      this.timer = undefined;
      void this.tick().catch(() => {});
    }, this.options.pollMs ?? 1000);
  }
  private changed() {
    this.options.changed?.();
  }
  private update(run: ScheduledTaskRun, update: ScheduledTaskRunUpdate) {
    const result = this.data.updateScheduledTaskRun(run.id, update, this.clock.now());
    this.changed();
    return result;
  }
  private async verifyLegacy(taskIds: ReadonlySet<string>) {
    const bindings = new Set(
      this.data
        .scheduledTasks()
        .filter((task) => taskIds.has(task.id) && task.storeId === this.client.serverInfo?.storeId)
        .map((task) => task.id),
    );
    const candidates = this.data
      .scheduledTaskRuns()
      .filter(
        (run) =>
          bindings.has(run.taskId) &&
          run.task.storeId === this.client.serverInfo?.storeId &&
          terminal(run) &&
          run.settlementVersion !== 1,
      );
    candidates.sort(
      (a, b) =>
        (this.legacyChecks.get(a.id) ?? -1) - (this.legacyChecks.get(b.id) ?? -1) ||
        a.createdAt - b.createdAt ||
        a.id.localeCompare(b.id),
    );
    // Global per-cycle budget, with fair retry ordering. A failed or unknown group is
    // never marked verified; subsequent occurrences remain due until all gates clear.
    for (const run of candidates.slice(0, 4)) {
      if (this.stopped) return;
      this.legacyChecks.set(run.id, ++this.legacyCheckSequence);
      await this.observe(run);
    }
  }
  private async cycle() {
    this.syncLocalClock();
    for (const run of this.data.scheduledTaskRuns().filter((run) => !terminal(run))) {
      if (this.stopped) return;
      // Restored records retain their original identity and are read-only history.
      if (run.task.storeId !== this.client.serverInfo?.storeId) continue;
      if (!this.active.has(run.id)) await this.observe(run);
    }
    await this.verifyLegacy(
      new Set(
        this.data
          .scheduledTasks()
          .filter(
            (task) => task.enabled && task.nextRunAt !== null && task.nextRunAt <= this.clock.now(),
          )
          .map((task) => task.id),
      ),
    );
    // Observation yields to the host; refresh the binding before claiming due work.
    this.syncLocalClock();
    for (const task of this.data.scheduledTasks()) {
      if (this.stopped || this.claimsPaused) return;
      if (!task.enabled || task.nextRunAt === null || task.nextRunAt > this.clock.now()) continue;
      if (task.storeId !== this.client.serverInfo?.storeId) continue;
      if (this.pendingRemoval(task.storeId, task.modelId)) continue;
      const run = this.data.claimScheduledTask(task.id, this.clock.now(), {
        storeId: this.client.serverInfo?.storeId,
      });
      if (run) {
        await this.launch(run);
        // A launch also yields. The next claim rereads its task from storage, so
        // rebinding here prevents the loop snapshot from authorizing stale work.
        this.syncLocalClock();
      }
    }
  }
  private launch(run: ScheduledTaskRun) {
    const pending = this.active.get(run.id);
    if (pending) return pending;
    const work = this.execute(run).finally(() => this.active.delete(run.id));
    this.active.set(run.id, work);
    return work;
  }
  private async execute(run: ScheduledTaskRun) {
    let mutation: 'create' | 'start' | undefined;
    try {
      this.assertStore(run.task.storeId);
      if (run.task.independentWorktree && !this.options.worktree) {
        this.update(run, {
          status: 'failed',
          error: 'scheduled_worktree_unavailable',
          settlementVersion: 1,
        });
        return;
      }
      const tree = run.task.independentWorktree
        ? scheduledWorktree(run, this.options.worktree)
        : undefined;
      const input = {
        expectedStoreId: run.task.storeId,
        commandId: run.createCommandId,
        sessionId: run.sessionId,
        workspaceId: runWorkspaceId(run),
        title: run.task.name,
        ...(tree && { firstInputCommandId: run.startCommandId }),
      };
      this.update(run, { status: 'creating' });
      const intent = this.data.begin(input);
      if (!intent.created) {
        await this.observe(run);
        return;
      }
      if (run.task.workspaceId === null) {
        try {
          const root = this.options.projectlessRoot;
          if (!root) throw Error('scheduled_projectless_unavailable');
          await registerProjectlessWorkspace(this.client, root, intent.value.input, () => {
            this.assertStore(run.task.storeId);
            if (this.stopped) throw Error('scheduled_runner_stopped');
          });
        } catch {
          this.assertStore(run.task.storeId);
          const error = 'scheduled_projectless_unavailable';
          this.data.finish(run.createCommandId, 'rejected', error);
          this.update(run, { status: 'failed', error, settlementVersion: 1 });
          return;
        }
      }
      mutation = 'create';
      const reservation = await tree?.reserve();
      if (reservation && reservation.phase !== 'reserved') {
        await this.observe(run);
        return;
      }
      if (reservation) {
        mutation = undefined;
        this.data.finish(run.createCommandId, 'created');
      }
      const view = tree ? await this.client.getView(run.sessionId) : undefined;
      if (tree && (!view || view.storeId !== run.task.storeId || view.session.deletedAt !== null))
        throw Error('scheduled_identity_mismatch');
      const session = view ? view.session : await this.client.createSession(intent.value.input);
      mutation = undefined;
      this.assertStore(run.task.storeId);
      if (
        session.id !== run.sessionId ||
        session.workspaceId !== runWorkspaceId(run) ||
        session.parentSessionId !== null
      )
        throw Error('scheduled_identity_mismatch');
      if (!reservation) this.data.finish(run.createCommandId, 'created');
      // A shutdown between effects must not start new model work. Recovery is GET-only.
      if (this.stopped) {
        if (tree) {
          await tree.fail('scheduled_stopped_before_start');
          await this.observe(run);
          return;
        }
        this.update(run, { status: 'unknown', error: 'scheduled_stopped_before_start' });
        return;
      }
      if (run.task.permissionMode !== undefined) {
        const error = await this.applyRunPermission(run, run.task.permissionMode);
        this.assertStore(run.task.storeId);
        if (tree && (error || this.stopped)) {
          await tree.fail(error ?? 'scheduled_stopped_before_start');
          await this.observe(run);
          return;
        }
        if (this.stopped) {
          this.update(run, { status: 'unknown', error: 'scheduled_stopped_before_start' });
          return;
        }
        if (error) {
          // Regardless of the permission receipt, no run.start has been sent.
          this.update(run, { status: 'failed', error, settlementVersion: 1 });
          return;
        }
      }
      this.update(run, { status: 'starting' });
      mutation = 'start';
      if (tree) {
        const row = await tree.submit(startRequest(run));
        this.assertStore(run.task.storeId);
        const progress = worktreeProgress(row);
        if (progress) this.update(run, progress);
        else await this.observeCommand(run, await this.client.getCommand(run.startCommandId));
        return;
      }
      const command = await this.client.startRun(run.sessionId, startRequest(run));
      mutation = undefined;
      await this.observeCommand(run, command);
    } catch (error) {
      if (run.task.storeId !== this.client.serverInfo?.storeId) return;
      const code = (error as { code?: unknown } | null)?.code;
      const refused =
        run.task.independentWorktree &&
        mutation === 'create' &&
        typeof code === 'string' &&
        [
          'workspace_missing',
          'workspace_removed',
          'workspace_untrusted',
          'workspace_access_unavailable',
        ].includes(code);
      const known =
        refused || (!run.task.independentWorktree && mutation !== undefined && rejected(error));
      const reason = refused
        ? worktreeError(code)
        : run.task.independentWorktree
          ? 'scheduled_worktree_unconfirmed'
          : errorCode(error);
      if (mutation === 'create')
        this.data.finish(run.createCommandId, known ? 'rejected' : 'unknown', reason);
      this.update(run, {
        status: known ? 'failed' : 'unknown',
        error: reason,
        ...(known ? { settlementVersion: 1 as const } : {}),
      });
    }
  }
  private async applyRunPermission(
    run: ScheduledTaskRun,
    mode: NonNullable<ScheduledTaskRun['task']['permissionMode']>,
  ) {
    const storeId = run.task.storeId;
    try {
      const current = await this.client.getPermissionMode(run.sessionId, { storeId });
      this.assertStore(storeId);
      if (this.stopped) return 'scheduled_stopped_before_start';
      if (
        current.storeId !== storeId ||
        current.sessionId !== run.sessionId ||
        current.scopeSessionId !== run.sessionId
      )
        return 'scheduled_permission_failed';
      // Pin even a matching default so later changes to it cannot affect this run.
      const receipt = await this.client.setPermissionMode(run.sessionId, {
        expectedStoreId: storeId,
        commandId: `st_p_${createHash('sha256').update(run.id).digest('hex')}`,
        mode,
        ifRevision: current.revision,
        makeDefault: false,
        ifDefaultRevision: current.defaultRevision,
      });
      if (receipt.state === 'applied') return;
      return receipt.state === 'failed'
        ? 'scheduled_permission_failed'
        : 'scheduled_permission_unknown';
    } catch (error) {
      return rejected(error) ? 'scheduled_permission_failed' : 'scheduled_permission_unknown';
    }
  }
  /** Never replay a mutation, including a claim persisted just before process death. */
  private async observe(run: ScheduledTaskRun) {
    try {
      this.assertStore(run.task.storeId);
      if (!run.serviceRunId) {
        if (run.task.independentWorktree) {
          const row = await scheduledWorktree(run, this.options.worktree).lookup();
          this.assertStore(run.task.storeId);
          this.data.finish(run.createCommandId, 'created');
          const progress = worktreeProgress(row);
          if (progress) {
            if (run.status !== progress.status || progress.error !== (run.error ?? null))
              this.update(run, progress);
            return;
          }
        }
        const creation = await this.client.getCommand(run.createCommandId);
        this.assertStore(run.task.storeId);
        if (
          creation.id !== run.createCommandId ||
          creation.sessionId !== run.sessionId ||
          creation.originStoreId !== run.task.storeId ||
          creation.kind !== 'session.create'
        )
          throw Error('scheduled_identity_mismatch');
        if (creation.status === 'rejected') {
          this.data.finish(run.createCommandId, 'rejected');
          this.update(run, {
            status: 'failed',
            error: 'scheduled_creation_rejected',
            settlementVersion: 1,
          });
          return;
        }
        if (creation.status === 'applied') {
          const view = await this.client.getView(run.sessionId);
          this.assertStore(run.task.storeId);
          if (
            view.storeId !== run.task.storeId ||
            view.session.id !== run.sessionId ||
            view.session.workspaceId !== runWorkspaceId(run) ||
            view.session.parentSessionId !== null ||
            view.session.deletedAt !== null
          )
            throw Error('scheduled_identity_mismatch');
          this.data.finish(run.createCommandId, 'created');
        }
      }
      const command = await this.client.getCommand(run.startCommandId);
      await this.observeCommand(run, command);
    } catch (error) {
      if (run.task.storeId !== this.client.serverInfo?.storeId) return;
      this.update(run, { status: 'unknown', error: errorCode(error) });
    }
  }
  private async observeCommand(run: ScheduledTaskRun, command: Command) {
    this.assertStore(run.task.storeId);
    if (
      command.id !== run.startCommandId ||
      command.originStoreId !== run.task.storeId ||
      command.sessionId !== run.sessionId ||
      command.kind !== 'run.start' ||
      command.requestDigest !== requestDigest(run)
    )
      throw Error('scheduled_identity_mismatch');
    if (command.status === 'rejected') {
      if (run.serviceRunId) throw Error('scheduled_identity_mismatch');
      this.update(run, {
        status: 'failed',
        error: 'scheduled_command_rejected',
        settlementVersion: 1,
      });
      return;
    }
    const application = await readOrdinaryCommandApplication(this.client, command);
    if (!application?.run || application.observation) {
      const waiting = ['accepted', 'needs_review'].includes(command.status);
      this.update(run, {
        status: waiting ? 'waiting' : 'unknown',
        ...(waiting ? { error: null } : {}),
      });
      return;
    }
    const actual = application.run;
    const controlledWorkId =
      actual.rootWorkCommandId ??
      (application.sourceCommandId === run.startCommandId ? run.startCommandId : undefined);
    this.assertStore(run.task.storeId);
    if (
      actual.sessionId !== run.sessionId ||
      actual.originStoreId !== run.task.storeId ||
      !controlledWorkId
    )
      throw Error('scheduled_identity_mismatch');
    // A human handoff finishes the technical Run, not the scheduled business work.
    let status: ScheduledTaskRunUpdate['status'] =
      actual.status === 'completed'
        ? actual.reason === 'human_work_deferred'
          ? 'unknown'
          : 'completed'
        : actual.status === 'cancelled'
          ? 'cancelled'
          : actual.status === 'failed' || actual.status === 'interrupted'
            ? 'failed'
            : actual.status === 'waiting_interaction' || actual.status === 'waiting_execution'
              ? 'waiting'
              : 'running';
    if (['completed', 'failed', 'cancelled'].includes(status)) {
      // A foreground Run may finish while its tools, detached jobs or child work remain
      // unresolved. Read the exact original group before releasing the next occurrence.
      const background = await this.client.listAllBackgroundExecutions({
        workspaceId: runWorkspaceId(run),
        rootSessionId: run.sessionId,
      });
      this.assertStore(run.task.storeId);
      const views: SessionView[] = [await this.client.getView(run.sessionId)];
      this.assertStore(run.task.storeId);
      const root = views[0]!;
      if (
        root.storeId !== run.task.storeId ||
        root.session.id !== run.sessionId ||
        root.session.workspaceId !== runWorkspaceId(run) ||
        root.session.parentSessionId !== null ||
        root.session.deletedAt !== null
      )
        throw Error('scheduled_identity_mismatch');
      let pending = false,
        unknown = false;
      const children = new Set<string>();
      for (const item of background) {
        if (
          item.execution.rootSessionId !== run.sessionId ||
          item.rootSession.id !== run.sessionId ||
          item.session.workspaceId !== runWorkspaceId(run)
        )
          throw Error('scheduled_identity_mismatch');
        if (
          item.execution.originStoreId !== run.task.storeId ||
          item.execution.rootWorkCommandId !== controlledWorkId
        )
          continue;
        unknown ||= item.execution.status === 'outcome_unknown';
        pending ||= ['planned', 'dispatching', 'running'].includes(item.execution.status);
        pending ||= !!item.childRun?.isActive;
        // Terminal after-turn jobs can still admit another Run in this same group.
        // Their report is registered atomically with settlement; ordinary pending
        // results have no report and must not permanently block future occurrences.
        if (item.execution.delivery === 'pending') {
          const reportId = jobReportCommandId(item.execution);
          try {
            const report = await this.client.getCommand(reportId);
            this.assertStore(run.task.storeId);
            if (
              report.id !== reportId ||
              report.kind !== 'job.report' ||
              report.originStoreId !== run.task.storeId ||
              report.sessionId !== item.execution.sessionId
            )
              throw Error('scheduled_identity_mismatch');
            // Even if this report just applied, reobserve next cycle. Its new work
            // may postdate the background snapshot read above.
            pending = true;
          } catch (error) {
            this.assertStore(run.task.storeId);
            if (
              !(error instanceof ClientError) ||
              error.status !== 404 ||
              error.code !== 'command_not_found'
            )
              throw error;
          }
        }
        if (item.childSession) children.add(item.childSession.id);
      }
      for (const childId of children) {
        const view = await this.client.getView(childId);
        this.assertStore(run.task.storeId);
        if (
          view.storeId !== run.task.storeId ||
          view.session.id !== childId ||
          view.session.rootSessionId !== run.sessionId ||
          view.session.workspaceId !== runWorkspaceId(run) ||
          view.session.parentSessionId === null ||
          view.session.deletedAt !== null
        )
          throw Error('scheduled_identity_mismatch');
        views.push(view);
      }
      for (const view of views) {
        // Public SessionView Runs omit root-work identity. Any active Run in the
        // exact original/linked child Session conservatively keeps settlement open,
        // including a report Run admitted before its first execution is planned.
        pending ||= view.runs.some((item) => item.isActive);
        for (const execution of view.executions) {
          if (
            execution.originStoreId !== run.task.storeId ||
            (execution.rootWorkCommandId !== controlledWorkId && execution.runId !== actual.id)
          )
            continue;
          if (execution.sessionId !== view.session.id) throw Error('scheduled_identity_mismatch');
          unknown ||= execution.status === 'outcome_unknown';
          pending ||= ['planned', 'dispatching', 'running'].includes(execution.status);
        }
      }
      if (unknown) status = 'unknown';
      else if (pending) status = 'waiting';
    }
    this.update(run, {
      status,
      serviceRunId: actual.id,
      ...(['completed', 'failed', 'cancelled'].includes(status)
        ? { settlementVersion: 1 as const }
        : {}),
      error: actual.reason ?? (status === 'unknown' ? 'scheduled_outcome_unknown' : null),
    });
  }
}
