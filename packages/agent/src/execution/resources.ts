import { availableParallelism, totalmem } from 'node:os';
import type { ResourceCapacity, ResourceRequest } from '../extensions';
import { AgentError } from '../storage/types';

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

/** Capacity limits only. Legacy serial declarations never block dispatch. */
export class ExecutionResources {
  readonly capacity: ResourceCapacity;
  private readonly model?: Semaphore;
  private readonly titleModel?: { permits: Semaphore; waitingLimit: number };
  private titleWaiting = 0;
  private readonly process: Semaphore;
  constructor(modelSlots?: number, processSlots = hostResourceBudget().process) {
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
    _scope: { sessionId: string; workspaceId: string },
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
    signal.throwIfAborted();
    if (request?.slot === 'process') return this.process.acquire(signal);
    if (request?.slot === 'model' && this.model) return this.model.acquire(signal);
    return noop;
  }
}
