import { availableParallelism, totalmem } from 'node:os';
import type { ResourceCapacity, ResourceRequest } from '../extensions';
import { AgentError } from '../storage/types';
import type { WorkspaceSerialLocks } from './resource-port';

const noop = () => {};

export function hostResourceBudget(
  processors = availableParallelism(),
  memoryBytes = Math.min(totalmem(), process.constrainedMemory() || Infinity),
) {
  const gibibyte = 1024 ** 3;
  return {
    // Leave headroom for the service and its concurrent in-process work.
    process: Math.max(1, Math.min(Math.floor(processors / 2), Math.floor(memoryBytes / gibibyte))),
    // Both lanes can fill at once. Budget at most one pair per GiB.
    modelPreparation: Math.max(1, Math.min(processors, Math.floor(memoryBytes / gibibyte))),
  };
}

export class Semaphore {
  private used = 0;
  private readonly waiters: {
    resolve: (release: () => void) => void;
    reject: (error: unknown) => void;
    signal: AbortSignal;
    abort: () => void;
  }[] = [];
  private readonly capacity: number;
  constructor(capacity: number) {
    this.capacity = capacity;
  }
  get idle(): boolean {
    return this.used === 0 && this.waiters.length === 0;
  }
  async acquire(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    const immediate = this.tryAcquire();
    if (immediate) return immediate;
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        signal,
        abort: () => {
          const index = this.waiters.indexOf(waiter);
          if (index !== -1) this.waiters.splice(index, 1);
          reject(signal.reason);
        },
      };
      signal.addEventListener('abort', waiter.abort, { once: true });
      this.waiters.push(waiter);
    });
  }
  tryAcquire(): (() => void) | undefined {
    if (this.used >= this.capacity || this.waiters.length) return undefined;
    this.used++;
    return this.releaseOnce();
  }
  private releaseOnce(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const waiter = this.waiters.shift();
      if (waiter) {
        waiter.signal.removeEventListener('abort', waiter.abort);
        waiter.resolve(this.releaseOnce());
      } else this.used--;
    };
  }
}

/** The supported leaf set is one serial key, then one slot category. */
export class ExecutionResources {
  readonly capacity: ResourceCapacity;
  private readonly serial = new Map<string, Semaphore>();
  private readonly model?: Semaphore;
  private readonly titleModel?: { permits: Semaphore; waitingLimit: number };
  private titleWaiting = 0;
  private readonly process: Semaphore;
  private readonly workspace?: WorkspaceSerialLocks;
  constructor(
    modelSlots?: number,
    processSlots = hostResourceBudget().process,
    workspace?: WorkspaceSerialLocks,
  ) {
    if (
      (modelSlots !== undefined && (!Number.isInteger(modelSlots) || modelSlots < 1)) ||
      !Number.isInteger(processSlots) ||
      processSlots < 1
    )
      throw new AgentError('invalid_capacity');
    this.capacity = Object.freeze({
      ...(modelSlots === undefined ? {} : { model: modelSlots }),
      process: processSlots,
    });
    if (modelSlots !== undefined) {
      this.model = new Semaphore(modelSlots);
      const titleSlots = Math.min(modelSlots, 4);
      this.titleModel = { permits: new Semaphore(titleSlots), waitingLimit: titleSlots * 7 };
    }
    this.process = new Semaphore(processSlots);
    this.workspace = workspace;
  }
  private async acquireScoped(
    slots: Map<string, Semaphore>,
    key: string,
    capacity: number,
    signal: AbortSignal,
  ): Promise<() => void> {
    let semaphore = slots.get(key);
    if (!semaphore) {
      semaphore = new Semaphore(capacity);
      slots.set(key, semaphore);
    }
    const original = semaphore;
    const discardIdle = () => {
      if (original.idle && slots.get(key) === original) slots.delete(key);
    };
    try {
      const release = await original.acquire(signal);
      return () => {
        release();
        discardIdle();
      };
    } finally {
      // A pre-aborted acquire has no holder; a handoff retains its reserved permit.
      discardIdle();
    }
  }
  /** Only explicit host limits retain a separate queue for tool-free titles. */
  async acquireTitleModel(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    const titleModel = this.titleModel;
    if (!titleModel) return noop;
    const immediate = titleModel.permits.tryAcquire();
    if (immediate) return immediate;
    if (this.titleWaiting >= titleModel.waitingLimit)
      throw new AgentError('session_title_capacity_exceeded');
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(
      () => controller.abort(new AgentError('session_title_queue_timeout')),
      8000,
    );
    timer.unref();
    this.titleWaiting++;
    try {
      return await titleModel.permits.acquire(controller.signal);
    } finally {
      this.titleWaiting--;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }
  async acquire(
    request: ResourceRequest | undefined,
    scope: { sessionId: string; workspaceId: string },
    signal: AbortSignal,
  ): Promise<() => void> {
    const raw = request as Record<string, unknown> | undefined;
    if (
      raw &&
      (typeof raw !== 'object' ||
        Array.isArray(raw) ||
        Object.keys(raw).some((key) => key !== 'serial' && key !== 'slot'))
    )
      throw new AgentError('unsupported_resource_combination');
    if (request?.slot !== undefined && request.slot !== 'model' && request.slot !== 'process')
      throw new AgentError('unsupported_resource_combination');
    if (request?.serial !== undefined) {
      if (
        !request.serial ||
        typeof request.serial !== 'object' ||
        Array.isArray(request.serial) ||
        Object.keys(request.serial).some((key) => key !== 'scope' && key !== 'key') ||
        !['runtime', 'workspace', 'session'].includes(request.serial.scope) ||
        typeof request.serial.key !== 'string' ||
        !request.serial.key ||
        request.serial.key.length > 256
      )
        throw new AgentError('unsupported_resource_combination');
      if (request.serial.scope === 'workspace' && !this.workspace)
        throw new AgentError('workspace_resource_lock_unavailable');
    }
    const releases: (() => void)[] = [];
    try {
      if (request?.serial) {
        if (request.serial.scope === 'workspace') {
          releases.push(
            await this.workspace!.acquire(
              { workspaceId: scope.workspaceId, key: request.serial.key },
              signal,
            ),
          );
        } else {
          const key = `${request.serial.scope}:${request.serial.scope === 'session' ? scope.sessionId : ''}:${request.serial.key}`;
          releases.push(await this.acquireScoped(this.serial, key, 1, signal));
        }
      }
      if (request?.slot === 'process') {
        releases.push(await this.process.acquire(signal));
      } else if (request?.slot === 'model') {
        signal.throwIfAborted();
        if (this.model) releases.push(await this.model.acquire(signal));
      }
      return () => {
        for (const release of releases.reverse()) release();
      };
    } catch (error) {
      for (const release of releases.reverse()) release();
      throw error;
    }
  }
}
