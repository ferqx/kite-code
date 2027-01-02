import { createHash, randomUUID } from 'node:crypto';
import { Semaphore } from '../../execution/resources';
import type {
  ArtifactRef,
  JobDefinition,
  JobHandle,
  Json,
  OperationRef,
  ResourceCapacity,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../../extensions';
import { AgentError } from '../../storage/types';
import { toolImageByteLimit } from '../../tool-images';
import { boundOperation } from './bound-operation';
import { browserScriptCodeBytes } from './executor/limits';
import { BrowserExecutorFailure } from './executor-failure';
import { browserBatchImageLimit, createBrowserControlTool, sameObservationPage } from './page-api';
import type { BrowserPageState } from './page-operations';
import { preparePageOutput } from './receipt-artifact';
import { explainBrowserExecutionResult } from './result-explanation';
import {
  BrowserScriptInputError,
  needsUserHandoff,
  type ScriptEnd,
  scriptDescription,
  scriptDispatch,
} from './script-api';
import { inspectBatchTabs } from './script-batch';
import { deliverScriptBody, readScriptBody } from './script-delivery';
import { browserDifferenceImage, compareBrowserImages, cropBrowserImage } from './script-image';
import {
  linkNavigationReceipt,
  scriptFailure,
  scriptInputReceipt,
  scriptResultBytes,
} from './script-result';
import { snapshotTextPrefix } from './snapshot-text';
import type {
  BrowserController,
  BrowserObservationPage,
  BrowserReleasedPage,
  BrowserSharedPageIdentity,
  BrowserTarget,
} from './types';

export type BrowserCodeResult =
  | { value: Json; output: string; failure?: never }
  | { value: null; output: string; failure: { kind: 'api' | 'evaluation'; message: string } };
export interface BrowserCodeExecutor {
  execute(input: {
    code: string;
    signal: AbortSignal;
    call(method: string, args: Json): Promise<Json>;
    /** Trusted Host classification; never supplied to the interpreter. */
    recoverableFailure?(error: unknown): { message: string } | undefined;
  }): Promise<BrowserCodeResult>;
  close(): Promise<{ confirmed: boolean }>;
}
type BoundPage = {
  target: BrowserTarget;
  refs: Map<string, { ref: string; seq: string }>;
  images?: Map<string, string>;
  pendingDownload?: string;
  resumeObservationRequired?: string;
};
type PendingPage = {
  bindingUrl: string;
  candidateKey?: string;
  identity?: BrowserSharedPageIdentity;
  newPage?: true | 'webMCP';
  binding?: Promise<BoundPage>;
  resumeAfter?: string;
};
const pageIdentityKey = (identity: BrowserSharedPageIdentity) =>
  JSON.stringify([identity.pageId, identity.incarnation]);
type Page = BoundPage | PendingPage;
type CodeEnvironment = {
  releaseAdmission(confirmed: boolean): void;
  executor: BrowserCodeExecutor;
  admit(): void;
  completion: Promise<boolean>;
  finish(confirmed: boolean): void;
};
type Environment = {
  code?: CodeEnvironment;
  commandId: string;
  sessionId: string;
  pages: Map<string, Page>;
  unwatch: (() => void)[];
  stopped: boolean;
  releasing?: boolean;
  isActive(): Promise<boolean>;
  supervision?: ReturnType<typeof setTimeout>;
  closing?: Promise<{ confirmed: boolean }>;
  abort: AbortController;
  pending: Set<() => Promise<boolean>>;
  pageState: BrowserPageState;
  // Host-confirmed bindings for release and display. They cannot select or grant a page.
  scriptTask?: { id: string; pages: Map<string, string> };
};
// One interpreter lifetime at a time for the exact owning Session by default.
class BrowserAdmissions {
  private readonly slots: Semaphore;
  private readonly exhausted = new AbortController();
  private remaining: number;

  constructor(capacity: number) {
    this.remaining = capacity;
    this.slots = new Semaphore(capacity);
  }

  get idle() {
    return this.slots.idle;
  }

  async acquire(signal: AbortSignal) {
    const release = await this.slots.acquire(AbortSignal.any([signal, this.exhausted.signal]));
    return (confirmed: boolean) => {
      if (confirmed) release();
      // Unknown processes still own their permits. Once no permit can ever
      // return, wake queued callers without starting another executor.
      else if (--this.remaining === 0)
        this.exhausted.abort(new AgentError('browser_admission_exhausted'));
    };
  }
}
const sharedPoolAdmissions = new WeakMap<ResourceCapacity, BrowserAdmissions>();
// A Core resource manager owns the frozen identity. Retained unknown cleanup
// must survive different Browser bindings on the same Runtime and Session.
const sessionAdmissions = new WeakMap<ResourceCapacity, Map<string, BrowserAdmissions>>();

async function acquireEnvironment(
  capacity: ResourceCapacity,
  sessionId: string,
  signal: AbortSignal,
  shareProcessPool: boolean,
) {
  if (shareProcessPool) {
    let admission = sharedPoolAdmissions.get(capacity);
    if (!admission) {
      admission = new BrowserAdmissions(Math.floor(capacity.process / 2));
      sharedPoolAdmissions.set(capacity, admission);
    }
    return admission.acquire(signal);
  }

  let sessions = sessionAdmissions.get(capacity);
  if (!sessions) {
    sessions = new Map();
    sessionAdmissions.set(capacity, sessions);
  }
  let admission = sessions.get(sessionId);
  if (!admission) {
    admission = new BrowserAdmissions(1);
    sessions.set(sessionId, admission);
  }
  const current = admission;
  const discardIdle = () => {
    if (current.idle && sessions.get(sessionId) === current) sessions.delete(sessionId);
  };
  try {
    const release = await current.acquire(signal);
    return (confirmed: boolean) => {
      release(confirmed);
      discardIdle();
    };
  } finally {
    discardIdle();
  }
}
const validationFailures = new WeakSet<Error>();
function invalid(code: string) {
  const error = Error(code);
  validationFailures.add(error);
  return error;
}
function object(value: unknown): Record<string, Json> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('browser_api_arguments');
  return value as Record<string, Json>;
}
function string(value: unknown, maximum = 16384): string {
  if (typeof value !== 'string' || !value || value.length > maximum || value.includes('\0'))
    throw Error('browser_api_arguments');
  return value;
}
function inputString(value: unknown, maximum: number) {
  try {
    return string(value, maximum);
  } catch {
    throw invalid('browser_api_arguments');
  }
}
function failed(code: string): ToolResult {
  return { outcome: 'failed', content: code, details: { code } };
}
const maximumSnapshotValueBytes = 96 * 1024;
/** One executable leaf. Every dynamic browser call remains an ordinary child Tool. */
export function createBrowserExecution(options: {
  controller: BrowserController;
  /** Trusted embedding only; use the same option on its Browser controller. */
  shareProcessPool?: true;
  createExecutor(scope: string): BrowserCodeExecutor;
}) {
  const environments = new Map<string, Environment>();
  const batches = new Map<string, Promise<void>>();
  const handles = new WeakMap<JobHandle, Environment>();
  const releasedPages = (sessionId: string) => {
    if (options.controller.releasedPages) return options.controller.releasedPages(sessionId);
    const page = options.controller.releasedPage?.(sessionId);
    return page ? [page] : [];
  };
  const canonicalUrl = (url: string) => {
    try {
      return new URL(url).href;
    } catch {
      return url;
    }
  };
  async function close(environment: Environment) {
    environment.closing ??= (async () => {
      environment.stopped = true;
      environment.abort.abort();
      clearTimeout(environment.supervision);
      for (const remove of environment.unwatch.splice(0)) remove();
      const code = environment.code;
      const stopping = code?.executor.close();
      const cancelled = await Promise.all(
        [...environment.pending].map((cancel) => cancel().catch(() => false)),
      );
      const result = await stopping;
      const confirmed = (result?.confirmed ?? true) && cancelled.every(Boolean);
      code?.finish(confirmed);
      code?.releaseAdmission(confirmed);
      return { confirmed };
    })();
    return environment.closing;
  }
  function supervise(environment: Environment) {
    if (environment.supervision !== undefined) return;
    const check = async () => {
      if (environment.stopped) return;
      try {
        if (!(await environment.isActive())) {
          await close(environment);
          return;
        }
      } catch {
        await close(environment);
        return;
      }
      if (!environment.stopped) environment.supervision = setTimeout(() => void check(), 250);
    };
    environment.supervision = setTimeout(() => void check(), 250);
  }
  const job: JobDefinition = {
    id: 'browser.code_session',
    version: '1',
    description:
      'Own the isolated persistent browser code interpreter for one hot Run; no cold code replay.',
    inputSchema: {
      type: 'object',
      properties: { runId: { type: 'string' } },
      required: ['runId'],
      additionalProperties: false,
    },
    ...(options.shareProcessPool ? { resources: { slot: 'process' } } : {}),
    async start(input, context) {
      const runId = string(object(input).runId, 128);
      const environment = environments.get(`${context.sessionId}/${runId}`);
      if (!environment?.code || environment.stopped)
        throw Error('browser_executor_scope_unavailable');
      context.signal.throwIfAborted();
      const handle: JobHandle = { reference: { runId, sessionId: context.sessionId } };
      handles.set(handle, environment);
      supervise(environment);
      environment.code.admit();
      return handle;
    },
    async *observe(handle) {
      const environment = handles.get(handle);
      if (!environment?.code) throw Error('browser_executor_handle_invalid');
      yield { type: 'progress', value: { state: 'ready' } };
      const confirmed = await environment.code.completion;
      yield {
        type: 'terminal',
        supervision: confirmed ? 'ended' : 'unknown',
        result: {
          outcome: confirmed ? 'cancelled' : 'outcome_unknown',
          content: confirmed
            ? 'The isolated browser code environment stopped and its process cleanup was confirmed. This is only the code environment lifecycle result; it does not establish whether the user cancelled the task or whether any browser action completed. Use the original Task and paired browser operation results for those outcomes.'
            : 'browser_executor_cleanup_unknown',
        },
      };
    },
    async cancel(handle) {
      const environment = handles.get(handle);
      if (!environment) throw Error('browser_executor_handle_invalid');
      return { status: (await close(environment)).confirmed ? 'stopped' : 'unknown' };
    },
    async dispose(handle) {
      const environment = handles.get(handle);
      if (!environment?.code || !(await environment.code.completion))
        throw Error('browser_executor_cleanup_unknown');
      handles.delete(handle);
    },
  };
  const imageTool: ToolDefinition = {
    id: 'browser.image',
    version: '1',
    model: { name: 'browser_image', hidden: true },
    description: 'Internal formal PNG observation of the exact currently controlled page.',
    inputSchema: {
      type: 'object',
      properties: { browserId: { type: 'string' }, generation: { type: 'string' } },
      required: ['browserId', 'generation'],
      additionalProperties: false,
    },
    async execute(input, context): Promise<ToolResult> {
      if (!context.artifacts || !options.controller.image)
        return failed('browser_image_unavailable');
      const value = object(input);
      let image: Awaited<ReturnType<NonNullable<BrowserController['image']>>>;
      try {
        image = await options.controller.image(
          context.sessionId,
          { browserId: string(value.browserId, 128), generation: string(value.generation, 128) },
          context.signal,
        );
      } catch (error) {
        if (context.signal.aborted)
          return { outcome: 'cancelled', content: 'browser_image_cancelled' };
        return failed(
          error instanceof Error && /^(?:browser_|desktop_browser_)[a-z_]+$/.test(error.message)
            ? error.message
            : 'browser_image_unavailable',
        );
      }
      const artifact = await context.artifacts.publish({
        key: 'browser-observation',
        content: Buffer.from(image.data, 'base64'),
        mediaType: 'image/png',
      });
      const { data: _, ...metadata } = image;
      return {
        outcome: 'succeeded',
        content: JSON.stringify(metadata),
        details: metadata as Json,
        artifactRefs: [artifact],
        modelImages: [artifact],
      };
    },
  };
  const tool: ToolDefinition = {
    id: 'browser.execute',
    version: '1',
    model: { name: 'browser_execute', resultVersion: '1' },
    formatModelResult: ({ result }) => result.content,
    description: `${scriptDescription} For large results, continue reading the immutable JSON body with browser_execute({resultRef, offset: nextOffset}); this does not run code or repeat a page action.`,
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', minLength: 1, maxLength: browserScriptCodeBytes },
        resultRef: { type: 'string', minLength: 1, maxLength: 4096 },
        offset: { type: 'integer', minimum: 0 },
        description: {
          type: 'string',
          description:
            'Optional action purpose for display in the user’s language. Omit to use the host summary. Describe the intended action without sensitive values; display length never changes execution.',
        },
      },
      oneOf: [
        {
          required: ['code'],
          not: { anyOf: [{ required: ['resultRef'] }, { required: ['offset'] }] },
        },
        { required: ['resultRef'], not: { required: ['code'] } },
      ],
      additionalProperties: false,
    },
    execute(input, context): Promise<ToolResult> {
      const request = object(input);
      if (request.resultRef !== undefined) {
        if (request.code !== undefined) return Promise.resolve(failed('browser_api_arguments'));
        return readScriptBody(request, context);
      }
      return executeBrowser(input, context);
    },
  };
  async function executeBrowser(input: Json, context: ToolContext): Promise<ToolResult> {
    if (!context.runId) return failed('browser_execution_run_required');
    if (options.shareProcessPool && context.resourceCapacity.process < 2)
      return failed('browser_resource_capacity_unavailable');
    const key = `${context.sessionId}/${context.runId}`;
    const previous = batches.get(key) ?? Promise.resolve();
    const task = previous.then(async (): Promise<ToolResult> => {
      context.signal.throwIfAborted();
      const code = string(object(input).code, browserScriptCodeBytes);
      if (!code.trim() || Buffer.byteLength(code) > browserScriptCodeBytes)
        return failed('browser_executor_code_limit');
      let environment = environments.get(key);
      if (environment?.stopped) {
        environments.delete(key);
        environment = undefined;
      }
      const own = await context.getExecution(context.executionId);
      if (!own?.originStoreId || !own.originCommandId)
        return failed('browser_execution_scope_unavailable');
      try {
        await options.controller.prepareRun?.(context.sessionId, context.runId!);
      } catch (error) {
        // These exact trusted admission refusals happen before this batch can
        // acquire a VM or a page. Unknown prior cleanup remains unknown.
        if (
          error instanceof Error &&
          ['browser_control_released', 'browser_session_already_owned'].includes(error.message)
        )
          return failed(error.message);
        if (
          error instanceof Error &&
          ['browser_previous_cleanup_unconfirmed', 'browser_owner_run_unverifiable'].includes(
            error.message,
          )
        )
          return {
            outcome: 'outcome_unknown',
            content: error.message,
            details: { code: error.message, dispatchCommitted: true, adapterAttempted: true },
          };
        throw error;
      }
      // The host owns held-page identity. A new interpreter (or a new
      // tab alias) cannot turn an unrelated input into a continuation.
      const held = () => releasedPages(context.sessionId).filter((p) => p.handoffAfter);
      const holds = held();
      const earliest = holds.reduce<bigint | undefined>((seq, page) => {
        const after = BigInt(page.handoffAfter!);
        return seq === undefined || after < seq ? after : seq;
      }, undefined);
      const resume =
        earliest !== undefined
          ? ((await options.controller.continuationSequence?.(
              context.sessionId,
              context.executionId,
              String(earliest),
              context.signal,
            )) ?? 0n)
          : 0n;
      context.signal.throwIfAborted();
      // Fresh owner input proves provenance, not intent or permission. Only
      // an explicit target selected by the model may re-observe a held page.
      const resumeAvailable = (page: BrowserReleasedPage) =>
        !!page.handoffAfter && !!page.identity && resume > BigInt(page.handoffAfter);
      const heldAddress = (url: string) => held().some((p) => canonicalUrl(p.url) === url);
      const journalKey = `code/${context.executionId}`;
      if (await context.records.get(journalKey))
        return {
          outcome: 'outcome_unknown',
          content:
            'browser_code_previous_attempt_unresolved; inspect original child results. Do not replay the batch.',
        };
      await context.records.write({
        key: journalKey,
        expectedRevision: null,
        contentType: 'application/vnd.kite.browser-code+json',
        contentVersion: 1,
        value: { status: 'started' },
      });
      if (!environment) {
        const runId = string(context.runId, 128);
        environment = {
          commandId: own.originCommandId,
          sessionId: context.sessionId,
          pages: new Map(),
          unwatch: [],
          stopped: false,
          abort: new AbortController(),
          pending: new Set(),
          pageState: {
            prefix: createHash('sha256').update(context.executionId).digest('hex').slice(0, 8),
            next: 0,
            elements: new Map(),
            tabIds: new Map(),
          },
          async isActive() {
            const run = await context.getRun(runId);
            return run?.id === runId && run.sessionId === context.sessionId && run.isActive;
          },
        };
        environments.set(key, environment);
      }
      if (!environment.code) {
        const signal = AbortSignal.any([context.signal, environment.abort.signal]);
        let releaseAdmission: (confirmed: boolean) => void;
        try {
          releaseAdmission = await acquireEnvironment(
            context.resourceCapacity,
            context.sessionId,
            signal,
            options.shareProcessPool === true,
          );
        } catch (error) {
          const stopped = signal.aborted;
          await close(environment);
          if (context.signal.aborted)
            return { outcome: 'cancelled', content: 'browser_execution_cancelled' };
          if (stopped) return failed('browser_execution_stopped');
          if (error instanceof AgentError && error.code === 'browser_admission_exhausted')
            return failed(error.code);
          throw error;
        }
        let admit!: () => void, finish!: (confirmed: boolean) => void;
        const ready = new Promise<void>((resolve) => {
          admit = resolve;
        });
        const completion = new Promise<boolean>((resolve) => {
          finish = resolve;
        });
        try {
          signal.throwIfAborted();
          environment.code = {
            releaseAdmission,
            executor: options.createExecutor(`${own.originStoreId}/${key}`),
            admit,
            completion,
            finish,
          };
        } catch (error) {
          releaseAdmission(true);
          await close(environment);
          throw error;
        }
        try {
          const ref = await context.operations.ensure({
            key: `code-${context.executionId}`,
            cancellation: 'attached',
            request: {
              kind: 'job',
              definitionId: job.id,
              definitionVersion: job.version,
              input: { runId: context.runId },
            },
          });
          while (true) {
            signal.throwIfAborted();
            const execution = await context.operations.get(ref);
            if (
              execution &&
              ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(execution.status)
            ) {
              await close(environment);
              return execution.status === 'succeeded'
                ? failed('browser_executor_ended_before_ready')
                : (object(execution.result) as unknown as ToolResult);
            }
            const admitted = await Promise.race([
              ready.then(() => true),
              new Promise<false>((resolve) => setTimeout(() => resolve(false), 20)),
            ]);
            if (admitted) break;
          }
        } catch (error) {
          await close(environment);
          throw error;
        }
      }
      const current = environment;
      let sequence = 0,
        blocked: ToolResult | undefined;
      const knownFailures = new WeakSet<object>();
      const images: ArtifactRef[] = [];
      let pdf: ArtifactRef | undefined;
      let download:
        | { ref: ArtifactRef; metadata: Record<string, Json>; page: BoundPage; id: string }
        | undefined;
      // Comparisons are limited to immutable images from this call, bound to
      // the original page and document. Evidence never renews a pointer proof.
      const imageSources = new Map<
        string,
        { page: BoundPage; navigation: number | undefined; region: string; bytes: Uint8Array }
      >();
      async function unchangedImage(
        page: BoundPage,
        navigation: number | undefined,
        region: string,
        content: Uint8Array,
        baseline: Json | undefined,
      ) {
        if (baseline === undefined) return;
        const params = object(baseline);
        const source = imageSources.get(inputString(params.ref, 256));
        if (
          !source ||
          source.page !== page ||
          source.navigation === undefined ||
          source.navigation !== navigation ||
          source.region !== region
        )
          throw invalid('browser_image_stale');
        const diff = await compareBrowserImages(
          source.bytes,
          content,
          Number(params.threshold),
          current.abort.signal,
        );
        context.signal.throwIfAborted();
        if (!diff.changedPixels)
          return { changed: false, evidenceOnly: true, width: diff.width, height: diff.height };
        return undefined;
      }
      const operations: Json[] = [];
      let frameHints: { page: BoundPage; refs: Json[] } | undefined;
      let opening: OperationRef | undefined;
      let lastRelease: BrowserSharedPageIdentity | undefined;
      const originalOpenResult = async (ref: OperationRef): Promise<ToolResult | undefined> => {
        const original = await context.operations.get(ref);
        if (
          !original ||
          !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(original.status)
        )
          return;
        const result = object(original.result) as unknown as ToolResult;
        return {
          ...(result.outcome === 'succeeded' ? failed('browser_ended_before_ready') : result),
          details: {
            original: result.details ?? null,
            originalJob: {
              ref,
              executionId: original.id,
              ...(original.kind === 'job' &&
              original.id === ref.executionId &&
              original.definitionId === 'browser.session' &&
              original.definitionVersion === '1'
                ? {
                    definitionId: original.definitionId,
                    definitionVersion: original.definitionVersion,
                  }
                : {}),
              result: original.result,
            },
          } as unknown as Json,
        };
      };
      const cancelOriginal = async (
        ref: OperationRef,
        original?: Record<string, Json>,
      ): Promise<boolean> => {
        if (!context.operations.cancel) return false;
        await context.operations.cancel(ref);
        const until = Date.now() + 30000;
        for (;;) {
          const execution = await context.operations.get(ref);
          if (!execution && (await context.operations.cancelledBeforeApply?.(ref))) {
            if (original) original.outcome = 'cancelled';
            return true;
          }
          if (
            execution &&
            ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(execution.status)
          ) {
            if (original) {
              const result = object(execution.result) as unknown as ToolResult;
              original.executionId = execution.id;
              original.outcome = result.outcome;
              if (
                result.outcome === 'outcome_unknown' ||
                (result.outcome === 'cancelled' && blocked?.outcome !== 'outcome_unknown')
              )
                blocked = result;
            }
            return true;
          }
          if (Date.now() >= until) return false;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      };
      const child = async (
        id: string,
        input: Record<string, Json>,
        returnFailure?: (result: ToolResult) => boolean,
      ): Promise<ToolResult> => {
        context.signal.throwIfAborted();
        if (current.stopped || blocked) throw Error('browser_batch_stopped');
        const planned = context.operations.ensure({
          key: `api-${context.executionId}-${++sequence}`,
          cancellation: 'attached',
          request: { kind: 'tool', definitionId: id, definitionVersion: '1', input },
        });
        let original: Record<string, Json> | undefined;
        let cancellation: Promise<boolean> | undefined;
        const cancel = () =>
          (cancellation ??= planned.then((ref) => cancelOriginal(ref, original)));
        current.pending.add(cancel);
        try {
          const ref = await planned;
          original = {
            commandId: ref.commandId,
            executionId: ref.executionId ?? null,
            definitionId: id,
            ...(id === 'browser.control'
              ? {
                  action:
                    object(input.operation).action === 'frameInput'
                      ? `frame.${object(object(input.operation).command).action}`
                      : object(input.operation).action!,
                }
              : {}),
            outcome: 'pending',
          };
          operations.push(original);
          if (current.abort.signal.aborted) {
            await cancel();
            current.abort.signal.throwIfAborted();
          }
          for (;;) {
            try {
              const execution = await context.operations.wait(ref, {
                signal: AbortSignal.any([context.signal, current.abort.signal]),
                timeoutMs: 30000,
              });
              const result = object(execution.result) as unknown as ToolResult;
              original.executionId = execution.id;
              original.outcome = result.outcome;
              if (
                id === 'browser.control' &&
                result.details &&
                typeof result.details === 'object' &&
                'inputDispatched' in result.details &&
                result.details.inputDispatched === false
              )
                original.inputDispatched = false;
              if (
                id === 'browser.click' &&
                result.outcome === 'succeeded' &&
                result.details &&
                typeof result.details === 'object' &&
                !Array.isArray(result.details)
              ) {
                const linkNavigation = linkNavigationReceipt(result.details.linkNavigation);
                if (linkNavigation) original.linkNavigation = linkNavigation;
              }
              if (
                id === 'browser.control' &&
                original.action === 'press' &&
                result.outcome === 'succeeded' &&
                result.details &&
                typeof result.details === 'object' &&
                !Array.isArray(result.details) &&
                result.details.keyReleaseSkipped === true
              )
                original.keyReleaseSkipped = true;
              if (
                result.outcome === 'failed' &&
                result.content === 'browser_user_action_required' &&
                current.pageState.active
              ) {
                original.inputDispatched = false;
                current.pageState.verification = {
                  page: current.pageState.active,
                  reason: 'verification',
                };
                delete current.pageState.checkAfterInput;
                throw new BrowserScriptInputError('browser_user_action_required');
              }
              if (result.outcome !== 'succeeded') {
                if (result.outcome === 'failed' && returnFailure?.(result)) {
                  if (result.content === 'browser_stale_element') original.inputDispatched = false;
                  return result;
                }
                blocked = result;
                const error = Error('browser_api_stopped');
                if (result.outcome === 'failed') knownFailures.add(error);
                throw error;
              }
              return result;
            } catch (error) {
              if (error instanceof AgentError && error.code === 'wait_timeout') continue;
              if (
                (context.signal.aborted || current.abort.signal.aborted) &&
                !(await cancel().catch(() => false))
              )
                blocked ??= {
                  outcome: 'outcome_unknown',
                  content: 'browser_operation_cancel_unconfirmed',
                };
              throw error;
            }
          }
        } finally {
          current.pending.delete(cancel);
        }
      };
      const bindPage = async (pending: PendingPage, pageId: string): Promise<BoundPage> => {
        if (
          [...current.pages.entries()].some(
            ([id, page]) => 'target' in page || (id !== pageId && page.binding !== undefined),
          )
        )
          throw invalid('browser_page_already_open');
        if (
          held().some(
            (page) =>
              (!pending.resumeAfter ||
                pending.resumeAfter !== page.handoffAfter ||
                !pending.identity ||
                !resumeAvailable(page)) &&
              (pending.identity
                ? page.identity &&
                  pageIdentityKey(page.identity) === pageIdentityKey(pending.identity)
                : canonicalUrl(page.url) === pending.bindingUrl),
          )
        )
          throw invalid('browser_waiting_for_user');
        const refresh = () =>
          pending.identity
            ? options.controller.refreshReleasedPage?.(
                { storeId: own.originStoreId!, sessionId: context.sessionId },
                pending.identity,
                AbortSignal.any([context.signal, current.abort.signal]),
              )
            : undefined;
        const currentAddress = await refresh();
        if (
          pending.resumeAfter &&
          (!currentAddress || currentAddress.handoffAfter !== pending.resumeAfter)
        )
          throw invalid('browser_page_existing_mismatch');
        const destination = currentAddress?.url ?? pending.bindingUrl;
        if (
          !pending.identity &&
          !pending.newPage &&
          releasedPages(context.sessionId).filter(
            (page) => canonicalUrl(page.url) === canonicalUrl(destination),
          ).length > 1
        )
          throw invalid('browser_page_existing_ambiguous');
        let browserId = randomUUID();
        const openAt = (url: string, returnClearedRetainedGrant = false) =>
          child(
            'browser.open',
            {
              key: browserId,
              url,
              ...(pending.identity ? { existingPage: { ...pending.identity } } : {}),
              ...(pending.newPage ? { newPage: pending.newPage } : {}),
            },
            returnClearedRetainedGrant
              ? (result) =>
                  result.content === 'browser_page_existing_mismatch' &&
                  (result.details as { retainedPageGrantCleared?: boolean } | undefined)
                    ?.retainedPageGrantCleared === true
              : undefined,
          );
        let opened = await openAt(destination, !!currentAddress);
        if (opened.outcome === 'failed') {
          const redirected = await refresh();
          if (!redirected || redirected.url === destination) {
            blocked = opened;
            throw Error('browser_open_stopped');
          }
          browserId = randomUUID();
          opened = await openAt(redirected.url);
        }
        const lifetime = object(object(opened.details).ref) as unknown as OperationRef;
        opening = lifetime;
        let acquired: ReturnType<BrowserController['view']>;
        for (;;) {
          // The original Job can still be awaiting authorization or a
          // process slot. Its transport startup deadline has not begun.
          // Observe that exact request, rather than cancelling it under
          // an unrelated page-handle timer.
          const terminal = await originalOpenResult(lifetime);
          if (terminal) {
            // The terminal receipt must remain consumable by its original Run.
            // Cancelling the already-ended Job here also cancels that delivery.
            opening = undefined;
            blocked = terminal;
            throw Error('browser_open_stopped');
          }
          context.signal.throwIfAborted();
          current.abort.signal.throwIfAborted();
          acquired = options.controller.view(context.sessionId);
          if (acquired?.browserId === browserId && ['pausing', 'human'].includes(acquired.state)) {
            // A real user handoff owns the page now. Ending this incomplete
            // code call cannot cancel that Browser Job or reclaim control.
            opening = undefined;
            blocked = failed('browser_control_handed_off');
            throw Error('browser_control_handed_off');
          }
          if (acquired?.browserId === browserId && acquired.state === 'agent') break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const page: BoundPage = {
          target: { browserId, generation: acquired.generation },
          refs: new Map(),
          ...(pending.resumeAfter ? { resumeObservationRequired: pending.resumeAfter } : {}),
        };
        current.pages.clear();
        current.pages.set(pageId, page);
        {
          const identity = options.controller.activePageIdentity?.(context.sessionId, page.target);
          current.scriptTask ??= { id: randomUUID(), pages: new Map() };
          const { pages } = current.scriptTask;
          if (identity && !pages.has(identity.incarnation)) {
            // Retain exact provenance for all currently known originals, not a
            // fixed number of recent acquisitions. Discard only identities no
            // longer present in the controller's released/current view.
            const live = new Set(
              releasedPages(context.sessionId).flatMap(({ identity }) =>
                identity ? [pageIdentityKey(identity)] : [],
              ),
            );
            const key = pageIdentityKey(identity);
            live.add(key);
            for (const [incarnation, stored] of pages)
              if (!live.has(stored)) pages.delete(incarnation);
            pages.set(identity.incarnation, key);
          }
        }

        current.unwatch.push(
          options.controller.watchControl(context.sessionId, page.target, (state) => {
            if (
              !current.releasing &&
              ['closing', 'closed', 'outcome_unknown', 'unavailable', 'human', 'pausing'].includes(
                state,
              )
            ) {
              void close(current);
            }
          }),
        );
        opening = undefined;
        return page;
      };
      const bindPending = async (pageId: string, pending: PendingPage): Promise<BoundPage> => {
        pending.binding ??= bindPage(pending, pageId);
        try {
          return await pending.binding;
        } catch (error) {
          // A failed candidate never acquired authority. Retire its handle
          // rather than reusing a rejected Promise in a later code batch.
          // Any new explicit open still follows ordinary host admission.
          if (current.pages.get(pageId) === pending) {
            if (current.pageState.active === pageId) delete current.pageState.active;
            if (error instanceof Error && validationFailures.has(error)) delete pending.binding;
            else current.pages.delete(pageId);
          }
          throw error;
        }
      };
      let pendingWait = false;
      const call = async (method: string, raw: Json): Promise<Json> => {
        if (pendingWait) throw invalid('browser_wait_pending');
        if (blocked || current.stopped) throw Error('browser_batch_stopped');
        try {
          let args: Record<string, Json>;
          try {
            args = method === 'pages' ? {} : object(raw);
          } catch {
            throw invalid('browser_api_arguments');
          }
          const positional = Array.isArray(args.args) ? args.args : [];
          if (
            !['pages', 'snapshot', 'observationPage', 'inspect', 'locate', 'screenshot'].includes(
              method,
            )
          )
            frameHints = undefined;
          if (method === 'fill') Object.assign(args, { ref: positional[0], value: positional[1] });
          else if (method === 'click') args.ref = positional[0]!;
          else if (method === 'scroll')
            Object.assign(args, { direction: positional[0], amount: positional[1] });
          else if (method === 'navigate') args.url = positional[0]!;
          else if (method === 'requestHuman') args.reason = positional[0]!;
          if (method === 'batchTabs') {
            const view = options.controller.view(context.sessionId);
            if (view && ['human', 'pausing'].includes(view.state))
              throw invalid('browser_control_is_human');
            if (!options.controller.refreshReleasedPage || !own.originStoreId)
              throw invalid('browser_batch_unavailable');
            return await inspectBatchTabs(
              current.pageState,
              args.ids,
              releasedPages(context.sessionId),
              current.scriptTask?.pages,
              pageIdentityKey,
              (identity) =>
                options.controller.refreshReleasedPage!(
                  { storeId: own.originStoreId!, sessionId: context.sessionId },
                  identity,
                  AbortSignal.any([context.signal, current.abort.signal]),
                  true,
                ),
            );
          }
          if (method === 'pages') {
            const view = options.controller.view(context.sessionId);
            if (view && ['human', 'pausing'].includes(view.state))
              throw invalid('browser_control_is_human');
            const released = releasedPages(context.sessionId);
            const pages: Json[] = [];
            if (view?.state === 'agent') {
              const existing = [...current.pages.entries()].find(
                ([, page]) =>
                  'target' in page &&
                  page.target.browserId === view.browserId &&
                  page.target.generation === view.generation,
              );
              const id = existing?.[0] ?? randomUUID();
              if (!existing) {
                const page: BoundPage = {
                  target: { browserId: view.browserId, generation: view.generation },
                  refs: new Map(),
                };
                current.pages.set(id, page);
                current.unwatch.push(
                  options.controller.watchControl(context.sessionId, page.target, (state) => {
                    if (!current.releasing && !['agent', 'starting'].includes(state)) {
                      void close(current);
                    }
                  }),
                );
              }
              const currentTarget = { browserId: view.browserId, generation: view.generation };
              const identity = options.controller.activePageIdentity?.(
                context.sessionId,
                currentTarget,
              );
              pages.push({
                id,
                identity: identity ? pageIdentityKey(identity) : id,
                url: canonicalUrl(view.url),
                title: snapshotTextPrefix(view.title.slice(0, 256), 512),
              });
            }
            return pages.concat(
              released.map((released, index) => {
                const bindingUrl = canonicalUrl(released.url);
                const identity = released.identity;
                const candidateKey = identity
                  ? pageIdentityKey(identity)
                  : JSON.stringify([bindingUrl, index]);
                const existing = [...current.pages.entries()].find(
                  ([, page]) => 'bindingUrl' in page && page.candidateKey === candidateKey,
                );
                const id = existing?.[0] ?? randomUUID();
                if (!existing)
                  current.pages.set(id, {
                    bindingUrl,
                    candidateKey,
                    ...(identity ? { identity } : {}),
                  });
                return {
                  id,
                  identity: candidateKey,
                  state: 'released',
                  ...(identity &&
                  current.scriptTask?.pages.get(identity.incarnation) === candidateKey
                    ? { taskBound: true }
                    : {}),
                  bindingRequired: true,
                  lastKnown: true,
                  ...(released.observationRequired ? { observationRequired: true } : {}),
                  ...(released.handoffAfter
                    ? {
                        waitingForUser: true,
                        ...(resumeAvailable(released) ? { resumeAvailable: true } : {}),
                      }
                    : {}),
                  ...(released.lastUserAction ? { lastUserAction: released.lastUserAction } : {}),
                  url: bindingUrl,
                  title: snapshotTextPrefix(released.title.slice(0, 256), 512),
                  guidance: released.observationRequired
                    ? 'The first navigation on this original page remains unknown, while its old control cleanup was confirmed. This URL and title were observed by Main at release, not a current existence proof. Bind this exact retained candidate and take a fresh snapshot before another open, input or screenshot. Do not repeat the earlier navigation. Old refs and coordinates are invalid.'
                    : 'Last-known existing-page binding candidate only; current existence is unverified and this id grants no control. browser.page(id) is inert. Its first snapshot binds only the retained existing page through Main and returns fresh refs; a missing or changed target fails without creating, refreshing or navigating a page. Before that snapshot no input is allowed.',
                };
              }),
            );
          }
          if (method === 'open') {
            const destination = canonicalUrl(inputString(args.url, 8192));
            const newPage = args.newPage === 'webMCP' ? 'webMCP' : args.newPage === true;
            // A URL alone never selects one of the identities cached by pages().
            const pageId = randomUUID();
            const pending: PendingPage = {
              bindingUrl: destination,
              ...(newPage ? { newPage } : {}),
            };
            current.pages.set(pageId, pending);
            await bindPending(pageId, pending);
            return pageId;
          }
          const pageId = inputString(args.page, 128);
          let page = current.pages.get(pageId);
          if (!page) throw invalid('browser_page_stale');
          if ('bindingUrl' in page) {
            if (method === 'resumePage') {
              const identity = page.identity;
              const original =
                identity &&
                held().find(
                  (p) => p.identity && pageIdentityKey(p.identity) === pageIdentityKey(identity),
                );
              if (!original || !resumeAvailable(original))
                throw invalid('browser_waiting_for_user');
              page.resumeAfter = original.handoffAfter;
              try {
                await bindPending(pageId, page);
                return null;
              } finally {
                delete page.resumeAfter;
              }
            }
            if (method !== 'snapshot') throw invalid('browser_page_binding_required');
            page = await bindPending(pageId, page);
          }
          const view = options.controller.view(context.sessionId);
          if (
            !view ||
            view.browserId !== page.target.browserId ||
            view.generation !== page.target.generation ||
            view.state !== 'agent'
          )
            throw invalid('browser_page_stale');
          const readObservationPage = () =>
            options.controller.observationPage?.(
              context.sessionId,
              page.target,
              AbortSignal.any([context.signal, current.abort.signal]),
            ) ?? Promise.resolve({ url: view.url, title: view.title });
          if (
            page.resumeObservationRequired &&
            !['snapshot', 'observationPage', 'close', 'switchAway'].includes(method)
          )
            throw invalid('browser_resume_observation_required');
          if (method === 'observationPage') return { ...(await readObservationPage()) };

          if (method === 'snapshot') {
            const result = await child(
              'browser.snapshot',
              { key: randomUUID(), ...page.target },
              (result) =>
                [
                  'browser_page_observation_changed',
                  'browser_page_read_stale',
                  'browser_page_dialog_pending',
                ].includes(result.content),
            );
            page.refs.clear();
            if (result.outcome === 'failed' && result.content === 'browser_page_dialog_pending') {
              current.pageState.dialogPending = true;
              delete current.pageState.checkAfterInput;
            }
            if (result.outcome === 'failed') throw new BrowserScriptInputError(result.content);
            const value = object(result.details);
            const refs = new Map<string, { ref: string; seq: string }>();
            const elements = (
              Array.isArray(value.elements)
                ? value.elements
                : Array.isArray(value.annotations)
                  ? value.annotations
                  : []
            ).map((item) => {
              const element = object(item),
                ref = randomUUID();
              refs.set(ref, { ref: string(element.ref, 128), seq: string(value.seq, 128) });
              return {
                ref,
                backendRef: element.ref!,
                role: element.role ?? null,
                name: element.name ?? null,
              };
            });
            const observation = {
              url: value.url ?? null,
              title: value.title ?? null,
              snapshot: value.snapshot ?? '',
              ...(Array.isArray(value.frames) && value.frames.length
                ? { frames: value.frames }
                : {}),
              elements,
              truncated: value.truncated ?? false,
              ...(value.textComplete === true ? { textComplete: true } : {}),
              ...(value.popupBlocked === true ? { popupBlocked: true } : {}),
            };
            // Keep a single Host response within the private IPC frame.
            // Count actual UTF8 JSON bytes including escaped page text.
            if (Buffer.byteLength(JSON.stringify(observation)) > maximumSnapshotValueBytes) {
              observation.truncated = true;
              delete observation.textComplete;
              observation.url =
                typeof observation.url === 'string'
                  ? snapshotTextPrefix(observation.url, 8194)
                  : null;
              observation.title =
                typeof observation.title === 'string'
                  ? snapshotTextPrefix(observation.title, 2 * 1024)
                  : null;
              observation.snapshot =
                typeof observation.snapshot === 'string'
                  ? snapshotTextPrefix(observation.snapshot, 64 * 1024)
                  : '';
              observation.elements = [];
              let size = Buffer.byteLength(JSON.stringify(observation));
              for (const element of elements) {
                const additional =
                  Buffer.byteLength(JSON.stringify(element)) +
                  (observation.elements.length ? 1 : 0);
                if (size + additional > maximumSnapshotValueBytes) continue;
                observation.elements.push(element);
                size += additional;
              }
            }
            for (const element of observation.elements)
              page.refs.set(element.ref, refs.get(element.ref)!);
            frameHints =
              observation.frames && !observation.truncated
                ? { page, refs: observation.frames }
                : undefined;
            if (page.resumeObservationRequired) {
              options.controller.completeResumedObservation?.(
                context.sessionId,
                page.target,
                page.resumeObservationRequired,
              );
              delete page.resumeObservationRequired;
            }
            return observation;
          }
          if (method === 'pageImage') {
            if (!context.artifacts || images.length >= browserBatchImageLimit)
              throw invalid('browser_image_limit');
            const options = object(positional[0]);
            const target =
              options.kind === 'element'
                ? page.refs.get(inputString(positional[1], 128))
                : undefined;
            if (options.kind === 'element' && (!target || target.seq !== view.seq))
              throw invalid('browser_stale_element');
            const result = await child('browser.control', {
              ...page.target,
              operation: { ...options, ...target, action: 'pageImage' },
            });
            const { publish, bytes, metadata } = await preparePageOutput(
              result,
              `browser-image-${images.length}`,
              context,
              current.abort.signal,
            );
            const region =
              options.kind === 'element' ? JSON.stringify(metadata.clip) : String(options.kind);
            const same = await unchangedImage(
              page,
              Number(options.navigation),
              region,
              bytes,
              positional[2],
            );
            if (same) return same;
            if (
              images.reduce((total, i) => total + Number(i.size), bytes.length) > toolImageByteLimit
            )
              throw invalid('browser_image_batch_bytes');
            const ref = await publish();
            images.push(ref);
            if (ref.mediaType === 'image/png')
              imageSources.set(ref.id, {
                page,
                bytes,
                region,
                navigation: Number(options.navigation),
              });
            return {
              ...metadata,
              imageRef: ref.id,
              evidenceOnly: true,
              ...(positional[2] !== undefined ? { changed: true } : {}),
            };
          }
          if (method === 'waitForDownload' && download) {
            if (download.page !== page || download.id !== positional[0])
              throw invalid('browser_download_unavailable');
            return { ...download.metadata, downloadId: download.id, completed: true };
          }
          if (method === 'upload' || method === 'download' || method === 'waitForDownload') {
            const awaiting = method === 'waitForDownload';
            if (
              method !== 'upload' &&
              (download ||
                !context.artifacts ||
                (awaiting ? page.pendingDownload !== positional[0] : !!page.pendingDownload))
            )
              throw invalid('browser_download_unavailable');
            const element = awaiting ? undefined : page.refs.get(inputString(positional[0], 128));
            if (!awaiting && (!element || element.seq !== view.seq))
              throw invalid('browser_stale_element');
            page.refs.clear();
            const result = await child('browser.control', {
              ...page.target,
              operation: {
                action: method,
                ...element,
                ...(awaiting ? { downloadId: positional[0]! } : {}),
                ...(method === 'upload' ? {} : { timeoutMs: positional[1]! }),
              },
            });
            if (method === 'upload') return result.details ?? null;
            const receipt = object(result.details);
            const id = inputString(receipt.downloadId, 128);
            if (awaiting && id !== page.pendingDownload)
              throw invalid('browser_download_unavailable');
            if (receipt.completed === false) {
              page.pendingDownload = id;
              return { downloadId: id, completed: false };
            }
            if (receipt.completed !== true) throw invalid('browser_download_unavailable');
            const { publish, metadata } = await preparePageOutput(
              result,
              'browser-download',
              context,
              current.abort.signal,
            );
            const ref = await publish();
            delete page.pendingDownload;
            download = { ref, metadata, page, id };
            return { ...metadata, downloadId: download.id, completed: true };
          }
          if (method === 'pdf') {
            if (pdf || !context.artifacts) throw invalid('browser_page_pdf_unavailable');
            const receipt = await child('browser.control', {
              ...page.target,
              operation: { action: 'pdf', navigation: positional[0]! },
            });
            const source = receipt.artifactRefs?.[0];
            if (
              !source ||
              receipt.artifactRefs?.length !== 1 ||
              source.mediaType !== 'application/pdf' ||
              !/^[1-9][0-9]{0,6}$/.test(source.size) ||
              Number(source.size) > 4194304
            )
              throw invalid('browser_page_pdf_invalid');
            const content = await context.artifacts.read(source);
            current.abort.signal.throwIfAborted();
            context.signal.throwIfAborted();
            if (content.byteLength !== Number(source.size))
              throw invalid('browser_page_pdf_invalid');
            pdf = await context.artifacts.publish({
              key: 'browser-page-pdf',
              mediaType: 'application/pdf',
              content,
            });
            return { name: 'page.pdf', mediaType: pdf.mediaType, bytes: pdf.size };
          }
          if (method === 'diffScreenshot' || method === 'diffUrlImages') {
            const before = imageSources.get(inputString(positional[0], 256)),
              after = imageSources.get(inputString(positional[1], 256));
            if (
              !before ||
              !after ||
              before.page !== page ||
              after.page !== page ||
              before.navigation === undefined ||
              after.navigation === undefined ||
              (method === 'diffScreenshot' && before.navigation !== after.navigation) ||
              before.region !== after.region
            )
              throw invalid('browser_image_stale');
            const diff = await compareBrowserImages(
              before.bytes,
              after.bytes,
              Number(positional[2]),
              current.abort.signal,
            );
            context.signal.throwIfAborted();
            if (positional[3] === true) {
              if (!context.artifacts || images.length >= browserBatchImageLimit)
                throw invalid('browser_image_limit');
              const content = await browserDifferenceImage(
                before.bytes,
                after.bytes,
                Number(positional[2]),
                current.abort.signal,
              );
              if (
                images.reduce((sum, ref) => sum + Number(ref.size), content.byteLength) >
                toolImageByteLimit
              )
                throw invalid('browser_image_batch_bytes');
              context.signal.throwIfAborted();
              const mask = await context.artifacts.publish({
                key: `browser-image-${images.length}`,
                mediaType: 'image/png',
                content,
              });
              context.signal.throwIfAborted();
              current.abort.signal.throwIfAborted();
              images.push(mask);
              return { ...diff, differenceImage: mask.id, evidenceOnly: true };
            }
            return { ...diff };
          }
          if (method === 'screenshot') {
            if (!context.artifacts || images.length >= browserBatchImageLimit)
              throw invalid('browser_image_limit');
            const expected = positional[0] as unknown as BrowserObservationPage;
            if (expected) {
              const before = await readObservationPage();
              if (!sameObservationPage(expected, before)) return { changedPage: { ...before } };
            }
            const result = await child(
              'browser.image',
              page.target as unknown as Record<string, Json>,
              expected?.navigation !== undefined ? () => true : undefined,
            );
            if (result.outcome === 'failed') {
              // Native can reject the stale read before returning any image metadata.
              // Keep the original failure unless the exact owned page proves a change.
              const after = await readObservationPage().catch(() => undefined);
              if (expected && after && !sameObservationPage(expected, after))
                return { changedPage: { ...after } };
              blocked = result;
              throw Error('browser_api_stopped');
            }
            const { imageRef: basis, seq: _seq, ...metadata } = object(result.details);
            if (expected) {
              const after = await readObservationPage();
              if (
                !sameObservationPage(expected, after) ||
                (expected.navigation !== undefined && metadata.navigation !== expected.navigation)
              )
                return { changedPage: { ...after } };
            }
            const source = result.modelImages?.[0];
            if (!source) throw Error('browser_image_unavailable');
            if (
              images.reduce((bytes, ref) => bytes + Number(ref.size), Number(source.size)) >
              toolImageByteLimit
            )
              throw invalid('browser_image_batch_bytes');
            const bytes = await context.artifacts.read(source);
            const clip = positional[1] as
              | { x: number; y: number; width: number; height: number }
              | undefined;
            const content = clip ? await cropBrowserImage(bytes, clip) : bytes;
            const same = await unchangedImage(
              page,
              expected?.navigation,
              JSON.stringify(clip ?? null),
              content,
              positional[2],
            );
            if (same) return same;
            if (
              images.reduce((total, image) => total + Number(image.size), content.byteLength) >
              toolImageByteLimit
            )
              throw invalid('browser_image_batch_bytes');
            context.signal.throwIfAborted();
            current.abort.signal.throwIfAborted();
            const artifact = await context.artifacts.publish({
              key: `browser-image-${images.length}`,
              content,
              mediaType: 'image/png',
            });
            context.signal.throwIfAborted();
            current.abort.signal.throwIfAborted();
            images.push(artifact);
            imageSources.set(artifact.id, {
              page,
              navigation: expected?.navigation,
              region: JSON.stringify(clip ?? null),
              bytes: content,
            });
            if (clip)
              return {
                imageRef: artifact.id,
                width: clip.width,
                height: clip.height,
                clip,
                ...(positional[2] !== undefined ? { changed: true } : {}),
                evidenceOnly: true,
              };
            if (typeof basis === 'string') {
              page.images ??= new Map();
              page.images.set(artifact.id, basis);
            }
            return {
              ...metadata,
              imageRef: artifact.id,
              ...(positional[2] !== undefined ? { changed: true } : {}),
            };
          }
          const operation = boundOperation(page, view.seq, method, positional, {
            inputString,
            object,
            invalid,
          });
          if (operation) {
            const result = await child(
              'browser.control',
              { ...page.target, operation },
              [
                'hover',
                'select',
                'check',
                'uncheck',
                'setvalue',
                'inspect',
                'locate',
                'type',
                'focus',
                'scrollintoview',
                'dblclick',
                'tap',
                'modifiedClick',
                'keyboard',
                'elementScroll',
                'highlight',
                'drag',
              ].includes(method)
                ? (result) => result.content === 'browser_stale_element'
                : undefined,
            );
            if (
              !['dialogs', 'locate', 'inspect', 'highlight', 'webMcpList', 'a11y'].includes(method)
            )
              page.refs.clear();
            if (result.outcome === 'failed')
              throw new BrowserScriptInputError('browser_stale_element');
            if (
              (method === 'wait' || method === 'waitFor') &&
              result.details &&
              object(result.details).waitExpired === true
            ) {
              // A deadline is not permission to run the next line of a script.
              pendingWait = true;
              throw invalid('browser_wait_pending');
            }
            return result.details ?? { content: result.content };
          }
          const parameters: Record<string, Json> = { key: randomUUID(), ...page.target };
          if (method === 'click' || method === 'fill') {
            const element = page.refs.get(inputString(args.ref, 128));
            if (!element || element.seq !== view.seq) throw invalid('browser_stale_element');
            Object.assign(parameters, element);
            if (method === 'fill') {
              if (
                typeof args.value !== 'string' ||
                args.value.length > 16384 ||
                args.value.includes('\0')
              )
                throw invalid('browser_api_arguments');
              parameters.value = args.value;
            }
          } else if (method === 'navigate') {
            parameters.url = inputString(args.url, 8192);
            if (heldAddress(canonicalUrl(parameters.url)))
              throw invalid('browser_waiting_for_user');
            {
              const expected = positional[1] as unknown as BrowserObservationPage | undefined;
              if (expected?.navigation !== undefined)
                parameters.expectedPage = { url: expected.url, navigation: expected.navigation };
            }
          } else if (method === 'scroll') {
            if (
              !['up', 'down', 'left', 'right'].includes(String(args.direction)) ||
              !Number.isInteger(args.amount) ||
              Number(args.amount) < 1 ||
              Number(args.amount) > 2000
            )
              throw invalid('browser_api_arguments');
            parameters.direction = args.direction!;
            parameters.amount = args.amount!;
          } else if (method === 'requestHuman') parameters.reason = inputString(args.reason, 1000);
          else if (method !== 'close' && !(method === 'switchAway'))
            throw invalid('browser_api_unavailable');
          if (method === 'switchAway') {
            parameters.switchPage = true;
            lastRelease = options.controller.activePageIdentity?.(context.sessionId, page.target);
          }
          if (method === 'close' || method === 'requestHuman' || method === 'switchAway')
            current.releasing = true;
          const result = await child(
            `browser.${method === 'requestHuman' ? 'request_human' : method === 'switchAway' ? 'close' : method}`,
            parameters,
            parameters.expectedPage
              ? (result) => result.content === 'browser_page_observation_changed'
              : method === 'click' || method === 'fill'
                ? (result) => result.content === 'browser_stale_element'
                : undefined,
          );
          page.refs.clear();
          if (result.outcome === 'failed') {
            if (result.content === 'browser_stale_element')
              throw new BrowserScriptInputError('browser_stale_element');
            const changed = await readObservationPage().catch(() => undefined);
            return { changedPage: changed ? { ...changed } : null };
          }
          if (method === 'switchAway') {
            current.pages.delete(pageId);
            current.releasing = false;
          }
          return result.details ?? { content: result.content };
        } catch (error) {
          if (
            !pendingWait &&
            !current.abort.signal.aborted &&
            !context.signal.aborted &&
            !(error instanceof BrowserScriptInputError)
          )
            blocked ??= failed(error instanceof Error ? error.message : 'browser_api_failed');
          throw error;
        }
      };
      let scriptEnd: ScriptEnd | undefined;
      let releaseConfirmed = false;
      let handingOff: Promise<void> | undefined;
      let observations: Json | undefined;
      const dispatch = scriptDispatch(
        current.pageState,
        call,
        (value, phase, reason, handoffTab) => {
          scriptEnd = { value, phase, reason };
          current.releasing = true;
          // The close child has settled. Record the page boundary here,
          // before any remaining interpreter code can throw or time out.
          if (phase === 'handoff') {
            const { pendingChecks, tabIds } = current.pageState;
            // A task can release on the draft tab after looking at the
            // intended destination. Protect all original bindings it used,
            // not unrelated candidates that the script merely listed.
            const pending = releasedPages(context.sessionId).flatMap(({ identity }) => {
              if (!identity) return [];
              const key = pageIdentityKey(identity);
              const observedReason = pendingChecks?.get(tabIds.get(key) ?? '');
              const selected = handoffTab !== undefined && tabIds.get(key) === handoffTab;
              const pageReason =
                observedReason ??
                (selected || (!handoffTab && lastRelease && pageIdentityKey(lastRelease) === key)
                  ? reason
                  : undefined);
              if (
                !observedReason &&
                (handoffTab
                  ? !selected
                  : current.scriptTask?.pages.get(identity.incarnation) !== key) &&
                (handoffTab || !lastRelease || pageIdentityKey(lastRelease) !== key)
              )
                return [];
              return [{ identity, reason: pageReason }];
            });
            handingOff = options.controller.holdForUser?.(context.sessionId, pending);
          }
        },
        {
          images: () => images.length,
          context,
          interrupted: (output) => {
            observations = JSON.parse(output);
          },
        },
      );
      const taskReceipt = (phase: 'active' | ScriptEnd['phase']): Record<string, Json> => {
        if (!current.scriptTask) return {};
        const { id, pages } = current.scriptTask;
        const { pendingChecks, tabIds } = current.pageState;
        // After a final independent read, the tab that needs attention
        // can differ from the last controlled page. Never infer it by URL.
        const handoffPage =
          phase === 'handoff' && pendingChecks?.size === 1
            ? [...pages].find(([, key]) => pendingChecks.has(tabIds.get(key) ?? ''))?.[0]
            : undefined;
        return {
          browserTask: {
            id,
            pages: [...pages.keys()],
            phase,
            ...(handoffPage ? { handoffPage } : {}),
          },
        };
      };
      let batchOutput: string | undefined;
      const retainConfirmedImages = (result: ToolResult): ToolResult => ({
        ...result,
        details: {
          ...(result.details ? object(result.details) : {}),
          ...taskReceipt(releaseConfirmed && scriptEnd ? scriptEnd.phase : 'active'),
          ...(releaseConfirmed && scriptEnd ? { releaseConfirmed: true } : {}),
          ...(observations ? { observations } : {}),
        },
        ...(images.length ? { artifactRefs: [...(result.artifactRefs ?? []), ...images] } : {}),
      });
      try {
        const result = await current.code!.executor.execute({
          code,
          signal: context.signal,
          call: dispatch,
          recoverableFailure(error) {
            if (
              opening ||
              current.stopped ||
              current.releasing ||
              current.abort.signal.aborted ||
              context.signal.aborted
            )
              return undefined;
            if (
              error instanceof Error &&
              (validationFailures.has(error) ||
                knownFailures.has(error) ||
                error instanceof BrowserScriptInputError)
            )
              return { message: blocked?.content ?? error.message };
            return undefined;
          },
        });
        batchOutput = result.output;
        if (handingOff) await handingOff;
        if (current.closing) await current.closing;
        if (blocked)
          return retainConfirmedImages({
            ...blocked,
            details: { original: blocked.details ?? null, operations, output: batchOutput },
          });
        if (current.stopped || context.signal.aborted)
          return retainConfirmedImages({
            outcome: context.signal.aborted ? 'cancelled' : 'failed',
            content: 'browser_execution_stopped',
            details: {
              operations,
            },
          });
        if (
          pendingWait &&
          result.failure?.kind === 'api' &&
          result.failure.message === 'browser_wait_pending'
        )
          return retainConfirmedImages({
            outcome: 'succeeded',
            content: JSON.stringify({
              state: 'pending',
              matched: false,
              released: false,
              replayAllowed: false,
              stoppedAt: 'wait',
              waitExpired: true,
              ...scriptInputReceipt(operations),
            }),
            details: { operations, output: batchOutput, waitExpired: true },
          });
        // A successful last read may be followed directly by a model answer.
        // Preserve a multi-tab continuation while other listed originals have
        // not yet been observed. The blocked tab still refuses input.
        if (
          !scriptEnd &&
          current.pageState.checkAfterInput &&
          !current.pageState.webMcpPending &&
          !result.failure
        ) {
          try {
            await dispatch('snapshot', {});
          } catch (error) {
            // The host's final verification read follows a confirmed input,
            // outside the interpreter's recoverableFailure hook. Preserve its
            // exact read-race receipt rather than stopping the whole task or
            // asking the model to replay the input.
            if (
              error instanceof BrowserScriptInputError &&
              [
                'browser_page_observation_changed',
                'browser_page_read_stale',
                'browser_page_dialog_pending',
              ].includes(error.message) &&
              !context.signal.aborted &&
              !current.abort.signal.aborted
            )
              return retainConfirmedImages({
                outcome: 'failed',
                content: error.message,
                details: { operations, output: batchOutput, failureKind: 'api' },
              });
            throw error;
          }
        }
        const needsUser = !scriptEnd && needsUserHandoff(current.pageState);
        const autoHandoff = needsUser && !current.pageState.unreadCandidates?.size;
        if (autoHandoff) await dispatch('handoff', {});
        if (current.releasing && (!result.failure || scriptEnd)) {
          if (handingOff) await handingOff;
          const end = await close(current);
          releaseConfirmed = !!scriptEnd && end.confirmed;
          if (!end.confirmed)
            return retainConfirmedImages({
              outcome: 'outcome_unknown',
              content: 'browser_executor_cleanup_unknown',
              details: { operations },
            });
        }
        // A host refusal at a newly discovered human step stopped this cell.
        // It is a normal handoff, not an evaluation error or a completed input.
        const paused =
          needsUser &&
          result.failure?.kind === 'api' &&
          result.failure.message === 'browser_user_action_required';
        if (result.failure && !paused)
          return retainConfirmedImages({
            outcome: 'failed',
            content: result.failure.message,
            details: { operations, output: batchOutput, failureKind: result.failure.kind },
          });
        const value = scriptEnd && !autoHandoff ? scriptEnd.value : result.value;
        if (Buffer.byteLength(JSON.stringify(value)) > scriptResultBytes)
          return retainConfirmedImages({
            outcome: 'failed',
            content: 'browser_script_result_limit',
            details: { operations, output: batchOutput },
          });
        const delivered = await deliverScriptBody(value, result.output, images, context);
        if (pdf) {
          delivered.artifactRefs = [...delivered.artifactRefs, pdf];
          delivered.details.browserPdf = { name: 'page.pdf', artifactId: pdf.id, bytes: pdf.size };
          delivered.summary.attachment = 'page.pdf';
        }
        if (download) {
          delivered.artifactRefs = [...delivered.artifactRefs, download.ref];
          delivered.details.browserDownload = { ...download.metadata, artifactId: download.ref.id };
          delivered.summary.download = download.metadata;
        }
        return {
          outcome: 'succeeded',
          content: JSON.stringify({
            ...delivered.summary,
            released: !!scriptEnd,
            ...(!scriptEnd &&
            !needsUser &&
            frameHints &&
            current.pages.get(current.pageState.active ?? '') === frameHints.page
              ? { frames: frameHints.refs }
              : {}),
            ...scriptInputReceipt(operations),
            ...(paused ? { stoppedAt: 'user_action_required', replayAllowed: false } : {}),
            ...(scriptEnd?.phase === 'ended'
              ? {
                  state: 'stopped',
                  reason: scriptEnd.reason,
                  ...(scriptEnd.reason === 'dialog_pending'
                    ? {
                        guidance:
                          'Control was released with an unanswered dialog. Release cancels the pending dialog. Any listed dialog was observed before release and is no longer available for the user to answer. Do not repeat the input.',
                      }
                    : {}),
                }
              : scriptEnd?.phase === 'handoff'
                ? {
                    state: 'waiting_for_user',
                    ...(scriptEnd.reason ? { reason: scriptEnd.reason } : {}),
                    ...(current.pageState.pendingChecks?.size === 1 &&
                    (current.scriptTask?.pages.size ?? 0) > 1
                      ? {
                          guidance:
                            'Stop now. When the user wants to continue, identify the original from a fresh browser.tabs.list() and explicitly resume it. Verify its live destination and userAction. Keep independent pages separate and collect all requested evidence before release.',
                        }
                      : {}),
                  }
                : needsUser
                  ? {
                      state: 'user_action_required',
                      guidance:
                        'Leave the blocked page untouched. Complete only other checks already requested on independent tabs, then use browser.handoff({result}). Do not poll or authorize.',
                    }
                  : {}),
          }),
          details: {
            ...delivered.details,
            operations,
            ...taskReceipt(scriptEnd?.phase ?? 'active'),
          },
          ...(delivered.artifactRefs.length ? { artifactRefs: delivered.artifactRefs } : {}),
          ...(images.length ? { modelImages: images } : {}),
        };
      } catch (error) {
        if (BrowserExecutorFailure.isInstance(error)) batchOutput = error.output;
        const end = await close(current);
        if (handingOff) await handingOff;
        releaseConfirmed = !!scriptEnd && end.confirmed;
        if (opening) {
          await cancelOriginal(opening);
          const original = await originalOpenResult(opening);
          if (
            original &&
            (original.outcome === 'outcome_unknown' ||
              !blocked ||
              (context.signal.aborted && blocked.outcome !== 'outcome_unknown'))
          )
            blocked = original;
        }
        if (blocked)
          return retainConfirmedImages({
            ...blocked,
            details: {
              original: blocked.details ?? null,
              operations,
              ...(batchOutput === undefined ? {} : { output: batchOutput }),
            },
          });
        return retainConfirmedImages({
          outcome: end.confirmed
            ? context.signal.aborted
              ? 'cancelled'
              : 'failed'
            : 'outcome_unknown',
          content: BrowserExecutorFailure.isInstance(error)
            ? error.message
            : 'browser_execution_failed',
          details: {
            operations,
            executorStopped: end.confirmed,
            ...(BrowserExecutorFailure.isInstance(error) && error.startupStage
              ? { startupStage: error.startupStage }
              : {}),
            ...(batchOutput === undefined ? {} : { output: batchOutput }),
          },
        });
      }
    });
    const tail = task.then(
      () => {},
      () => {},
    );
    batches.set(key, tail);
    void tail.then(() => {
      if (batches.get(key) === tail) batches.delete(key);
    });
    return task;
  }
  const execute = tool.execute;
  tool.execute = async (input, context) => {
    const result = explainBrowserExecutionResult(await execute.call(tool, input, context));
    if (result.outcome === 'succeeded') return result;
    return scriptFailure(result);
  };
  return {
    tools: [tool, imageTool, createBrowserControlTool(options.controller)],
    jobs: [job],
    async disposeCommand(sessionId: string, commandId: string) {
      for (const [key, environment] of environments)
        if (environment.sessionId === sessionId && environment.commandId === commandId) {
          const result = await close(environment);
          if (!result.confirmed) throw Error('browser_executor_cleanup_unknown');
          environments.delete(key);
        }
    },
  };
}
