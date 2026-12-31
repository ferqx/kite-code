import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import { createRuntime } from '../../../src';
import { createArtifactStore } from '../../../src/artifacts';
import type { ExecutionResources } from '../../../src/execution/resources';
import type { Json } from '../../../src/extensions';
import { openSqliteStore } from '../../../src/sqlite';
import {
  BrowserTransportError,
  createBrowserController,
  createBrowserExtension,
  type NativeBrowserTransport,
} from '../../../src/tools/browser';
import {
  type BrowserCodeExecutor,
  createBrowserExecution,
} from '../../../src/tools/browser/execute';
import { createBrowserExecutor } from '../../../src/tools/browser/executor';

export const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1eIAAAAASUVORK5CYII=';
export const observationPngs = [
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC',
];
export const largeSnapshot = {
  url: `https://example.test/${'雪😀'.repeat(2500)}`,
  title: `${'\u0001'.repeat(500)}"\\😀`,
  snapshot: '雪'.repeat(65536),
  name: `${'\u0001"\\雪😀'.repeat(166)}尾巴`,
};
const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
type Batch = Parameters<BrowserCodeExecutor['execute']>[0];
export type Program = (batch: Batch, state: Record<string, Json>) => Promise<Json>;
export const obj = (value: Json) => value as Record<string, Json>;
export const pageCall = (
  batch: Batch,
  state: Record<string, Json>,
  method: string,
  args: Json[] = [],
) =>
  method === 'close'
    ? batch.call('finish', { result: null })
    : batch.call(method, {
        id: state.page!,
        ...(method === 'fill' ? { target: args[0]!, value: args[1]! } : {}),
      });

export async function fixture(
  programs: Program[],
  options: {
    refuseOpen?: boolean;
    missingRetained?: boolean;
    retainedFailure?: 'browser_page_existing_missing' | 'browser_page_existing_mismatch';
    confirmedMissingRetainedOnce?: boolean;
    recoverInitialNavigation?: boolean;
    denyFill?: boolean;
    unknownFill?: boolean;
    staleFillOnce?: boolean;
    staleSnapshotAfterFill?: boolean;
    linkClickReceipt?: boolean;
    parallel?: boolean;
    failSnapshot?: boolean;
    expireWait?: boolean;
    failImage?: boolean;
    failImageAt?: number;
    observationChange?:
      | 'snapshot_redirect'
      | 'screenshot_reload'
      | 'stale_screenshot'
      | 'before_navigation'
      | 'unchanged';
    processConcurrency?: number;
    shareProcessPool?: boolean;
    occupyProcessSlot?: boolean;
    cancelDuringFill?: boolean;
    cancelBeforeSnapshotApply?: boolean;
    cancelBeforeSnapshotReceipt?: boolean;
    cancelNavigationAt?: number;
    deferBrowserAuthorization?: boolean;
    waitForCompletion?: boolean;
    earlyBrowserOutcome?: 'failed' | 'outcome_unknown';
    finalContent?: string;
    additionalSession?: boolean;
    parallelSessions?: readonly string[];
    unconfirmedExecutorClose?: boolean;
    deferNavigation?: boolean;
    deferReady?: boolean;
    failNavigation?: boolean;
    unconfirmedTransportClose?: boolean;
    endBeforeSnapshot?: boolean;
    realCodes?: string[];
    readResultPages?: boolean;
    callInputs?: Record<string, Json>[];
    largeSnapshot?: boolean;
    sharedPage?: boolean;
    multipleSharedPages?: boolean;
    legacyReleasedPage?: boolean;
    duplicateReleasedCandidate?: boolean | number;
    followupFrom?: number;
    runBreaks?: number[];
    beforeFinal?: () => Promise<void>;
    timeoutCode?: string;
    scripted?: boolean;
    compactHistory?: boolean;
    archivedDecisionSource?: boolean;
    humanVerificationPage?: boolean;
  } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-browser-execute-')));
  let realFactory = createBrowserExecutor;
  if (options.realCodes) {
    const built = await Bun.build({
      entrypoints: [
        join(import.meta.dir, '../../../src/tools/browser/executor/worker.ts'),
        join(import.meta.dir, '../../../src/mcp/stdio-guardian.ts'),
        join(import.meta.dir, '../../../src/tools/browser/executor/index.ts'),
      ],
      target: 'bun',
      outdir: root,
      naming: '[name].js',
    });
    if (!built.success) throw Error('fixture_build_failed');
    // Match the development Source facade: Host callback identity and result
    // discriminants must survive a separately bundled executor implementation.
    realFactory = (await import(pathToFileURL(join(root, 'index.js')).href)).createBrowserExecutor;
  }
  const profile = { dataRoot: join(root, 'data'), profile: 'fixture' };
  const store = await openSqliteStore({
    ...profile,
    ...(options.compactHistory ? { compactDesktopHistory: true, leanHistory: true } : {}),
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const native: Json[] = [];
  const mainPage = { id: 'retained-main-page', url: 'about:blank', value: '', clicks: 0 };
  const mainIdentity = { pageId: mainPage.id, incarnation: randomUUID() };
  const retainedMainPages = [{ page: mainPage, identity: mainIdentity }];
  const isolatedPages = new Map<string, { page: typeof mainPage; identity: typeof mainIdentity }>(
    options.parallelSessions?.map((sessionId) => {
      const id = `fixture-page-${sessionId}`;
      return [
        sessionId,
        {
          page: { id, url: 'about:blank', value: `initial-${sessionId}`, clicks: 0 },
          identity: { pageId: id, incarnation: randomUUID() },
        },
      ] as const;
    }),
  );
  let initialNavigationLost = false;
  let observationNavigation = 0;
  const nativePages: string[] = [];
  const screenshotUrls: string[] = [];
  const executorCalls: string[] = [];
  const apiFailures: string[] = [];
  const realBoundaries: {
    state?: string;
    jobs: { id: string; status: string }[];
    closes: number;
  }[] = [];
  const states: Record<string, Json>[] = [];
  let releaseBrowserAuthorization!: () => void, enteredBrowserAuthorization!: () => void;
  const browserAuthorization = new Promise<void>((resolve) => {
    releaseBrowserAuthorization = resolve;
  });
  const browserAuthorizationEntered = new Promise<void>((resolve) => {
    enteredBrowserAuthorization = resolve;
  });
  let releaseNavigation!: () => void, enteredNavigation!: () => void;
  const navigation = new Promise<void>((resolve) => {
    releaseNavigation = resolve;
  });
  const navigationEntered = new Promise<void>((resolve) => {
    enteredNavigation = resolve;
  });
  let enteredTransport!: () => void;
  const transportCreated = new Promise<void>((resolve) => {
    enteredTransport = resolve;
  });
  let startingChecks = 0;
  let owners = 0,
    executorCloses = 0,
    transportCloses = 0;
  let resolveTransport!: (value: { confirmed: boolean }) => void;
  const completion = new Promise<{ confirmed: boolean }>((resolve) => {
    resolveTransport = resolve;
  });
  const pageTransport = (page = mainPage, identity = mainIdentity): NativeBrowserTransport => ({
    ...(options.sharedPage
      ? { sharedPage: true as const, sharedPageIdentity: () => ({ ...identity }) }
      : {}),
    ready: options.deferReady ? navigation : Promise.resolve(),
    completion,
    ...(options.observationChange && {
      async observationPage() {
        return { url: page.url, title: 'Local form', navigation: observationNavigation };
      },
    }),
    async request(command, signal): Promise<Json> {
      native.push(structuredClone(command));
      if (options.sharedPage) nativePages.push(page.id);
      if (obj(command).action === 'url' && options.sharedPage)
        return { success: true, data: { url: page.url } };
      if (obj(command).action === 'navigate') {
        enteredNavigation();
        if (options.observationChange === 'before_navigation' && page.url.endsWith('/one')) {
          page.url = 'https://identity.example.test/sign-in';
          observationNavigation++;
          const expected = obj(obj(command).expectedPage!);
          if (
            expected &&
            (expected.url !== page.url || expected.navigation !== observationNavigation)
          )
            throw new BrowserTransportError('browser_page_observation_changed', false);
        }
        if (
          options.cancelNavigationAt !== undefined &&
          native.filter((value) => obj(value).action === 'navigate').length ===
            options.cancelNavigationAt
        ) {
          const work = await store.getCommand('work');
          await runtime.cancelRun({
            expectedStoreId,
            sessionId: 'session',
            subjectId: 'owner',
            commandId: 'cancel-during-navigation',
            runId: (work!.receipt as { runId: string }).runId,
          });
          throw new BrowserTransportError('browser_native_response_lost', true);
        }
        if (options.deferNavigation) {
          let abort!: () => void;
          try {
            await Promise.race([
              navigation,
              new Promise<never>((_resolve, reject) => {
                abort = () => reject(signal.reason ?? Error('navigation_cancelled'));
                signal.addEventListener('abort', abort, { once: true });
                if (signal.aborted) abort();
              }),
            ]);
          } finally {
            signal.removeEventListener('abort', abort);
          }
        }
        if (options.failNavigation) throw Error('synthetic_navigation_ack_lost');
        if (options.recoverInitialNavigation && !initialNavigationLost) {
          initialNavigationLost = true;
          page.url = 'https://example.test/redirected';
          throw new BrowserTransportError('browser_native_response_lost', true);
        }
        if (options.sharedPage) {
          page.url = String(obj(command).url);
          observationNavigation++;
        }
      }
      if (obj(command).action === 'fill' && options.cancelDuringFill) {
        const work = await store.getCommand('work');
        const runId = (work!.receipt as { runId: string }).runId;
        await runtime.cancelRun({
          expectedStoreId,
          sessionId: 'session',
          subjectId: 'owner',
          commandId: 'cancel-during-fill',
          runId,
        });
        throw Error('synthetic_cancelled_dispatched_input');
      }
      if (obj(command).action === 'wait' && options.expireWait)
        return { success: true, data: { waitExpired: true } };
      if (obj(command).action === 'snapshot' && options.staleSnapshotAfterFill && page.value) {
        options.staleSnapshotAfterFill = false;
        throw new BrowserTransportError('browser_page_observation_changed', false);
      }
      if (obj(command).action === 'snapshot' && options.failSnapshot)
        return { success: false, error: 'synthetic_initial_snapshot_failure' };
      if (
        obj(command).action === 'fill' &&
        options.staleFillOnce &&
        native.filter((value) => obj(value).action === 'fill').length === 1
      )
        throw new BrowserTransportError('browser_stale_element', false);
      if (obj(command).action === 'fill' && options.unknownFill)
        throw Error('dispatched_transport_lost');
      if (obj(command).action === 'snapshot' && options.largeSnapshot)
        return {
          success: true,
          data: {
            origin: largeSnapshot.url,
            title: largeSnapshot.title,
            snapshot: largeSnapshot.snapshot,
            refs: Object.fromEntries(
              Array.from({ length: 20 }, (_, index) => [
                `e${index + 1}`,
                { role: 'textbox', name: largeSnapshot.name },
              ]),
            ),
          },
        };
      if (options.sharedPage) {
        if (obj(command).action === 'fill') page.value = String(obj(command).value);
        if (obj(command).action === 'click') page.clicks++;
        const reply = {
          success: true,
          data: {
            url: page.url,
            snapshot:
              options.scripted &&
              page.url.endsWith('/sign-in') &&
              !(options.humanVerificationPage && page.value === 'verified')
                ? '- statictext "请先完成身份验证"'
                : `textbox Name ${page.value}; Clicks: ${page.clicks}`,
            title: 'Local form',
            refs: options.linkClickReceipt
              ? { e1: { role: 'link', name: 'Result' } }
              : { e1: { role: 'textbox', name: 'Name' } },
            ...(options.linkClickReceipt && obj(command).action === 'click'
              ? {
                  linkNavigation: {
                    status: 'unchanged',
                    destination: 'https://example.test/article',
                    observedUrl: page.url,
                  },
                }
              : {}),
          },
        };
        if (
          options.observationChange === 'snapshot_redirect' &&
          obj(command).action === 'snapshot' &&
          page.url.endsWith('/two')
        ) {
          page.url = 'https://identity.example.test/sign-in';
          observationNavigation++;
        }
        return reply;
      }
      return {
        success: true,
        data: {
          snapshot: 'textbox Name',
          title: 'Local form',
          refs: { e1: { role: 'textbox', name: 'Name' } },
        },
      };
    },
    async capture() {
      return {
        url: options.sharedPage ? page.url : 'https://example.test/',
        title: 'Local form',
        frame: { mimeType: 'image/jpeg', data: 'preview-only', width: 640, height: 480 },
        annotations: [
          {
            ref: 'e1',
            number: 1,
            role: 'textbox',
            name: 'Name',
            box: { x: 1, y: 2, width: 30, height: 10 },
          },
        ],
      };
    },
    async capturePng() {
      if (options.failImage || screenshotUrls.length + 1 === options.failImageAt)
        throw Error('desktop_browser_read_stale');
      screenshotUrls.push(page.url);
      if (options.observationChange === 'stale_screenshot' && page.url.endsWith('/two')) {
        observationNavigation++;
        throw Error('desktop_browser_read_stale');
      }
      if (options.observationChange === 'screenshot_reload' && page.url.endsWith('/two'))
        observationNavigation++;
      return {
        data: (options.scripted && observationPngs[screenshotUrls.length - 1]) || png,
        width: 1,
        height: 1,
        viewport: { width: 640, height: 480 },
        navigation: options.observationChange ? observationNavigation : 1,
      };
    },
    async close() {
      transportCloses++;
      if (options.deferReady) releaseNavigation();
      const confirmed = !options.unconfirmedTransportClose;
      resolveTransport({ confirmed });
      return { confirmed };
    },
    async dispose() {},
  });
  const transport = pageTransport();
  const sharedPool =
    (options.shareProcessPool ?? options.processConcurrency !== undefined)
      ? { shareProcessPool: true as const }
      : {};
  const controller = createBrowserController({
    ...sharedPool,
    runtime: () => runtime,
    scripted: true,
    ...(options.sharedPage ? { sharedPage: true as const } : {}),
    async readReleasedPage(_scope, identity, signal) {
      signal.throwIfAborted();
      const found = retainedMainPages.find(
        ({ identity: candidate }) =>
          candidate.pageId === identity.pageId && candidate.incarnation === identity.incarnation,
      );
      return found
        ? { url: found.page.url, title: 'Local form', identity: { ...found.identity } }
        : null;
    },
    createTransport(_context, binding) {
      owners++;
      enteredTransport();
      let selected = transport;
      const isolated = isolatedPages.get(_context.sessionId);
      if (isolated) selected = pageTransport(isolated.page, isolated.identity);
      if (options.multipleSharedPages) {
        let retained = retainedMainPages.find(({ page }) => page.url === new URL(binding.url).href);
        if (!retained && retainedMainPages[0]?.page.url === 'about:blank')
          retained = retainedMainPages[0]!;
        if (!retained) {
          const id = `retained-main-page-${retainedMainPages.length + 1}`;
          retained = {
            page: { id, url: 'about:blank', value: '', clicks: 0 },
            identity: { pageId: id, incarnation: randomUUID() },
          };
          retainedMainPages.push(retained);
        }
        selected = pageTransport(retained.page, retained.identity);
      }
      if (options.additionalSession || options.sharedPage || isolated) {
        let ended!: (value: { confirmed: boolean }) => void;
        let disposed = false;
        let released: ReturnType<NonNullable<NativeBrowserTransport['releasedSharedPage']>> = null;
        return {
          ...selected,
          completion: new Promise<{ confirmed: boolean }>((resolve) => {
            ended = resolve;
          }),
          async close() {
            transportCloses++;
            if (options.deferReady) releaseNavigation();
            if (
              options.recoverInitialNavigation &&
              initialNavigationLost &&
              !_context.signal.aborted
            )
              released = { url: mainPage.url, title: 'Local form', identity: { ...mainIdentity } };
            const confirmed = !options.unconfirmedTransportClose;
            ended({ confirmed });
            return { confirmed };
          },
          async dispose() {
            await selected.dispose();
            if (options.recoverInitialNavigation) await Bun.sleep(80);
            disposed = true;
          },
          releasedSharedPage() {
            return disposed ? structuredClone(released) : null;
          },
        };
      }
      return selected;
    },
    captureIntervalMs: 60000,
    ...(options.largeSnapshot || options.recoverInitialNavigation
      ? { observationMode: async () => 'on-demand' as const }
      : {}),
  });
  const execution = createBrowserExecution({
    ...sharedPool,
    controller: {
      ...controller,
      ...(options.legacyReleasedPage
        ? { releasedPages: undefined }
        : options.duplicateReleasedCandidate
          ? {
              releasedPages(sessionId: string) {
                const pages = controller.releasedPages!(sessionId);
                const first = pages[0];
                const count =
                  typeof options.duplicateReleasedCandidate === 'number'
                    ? options.duplicateReleasedCandidate
                    : 2;
                return first
                  ? [
                      ...pages,
                      ...Array.from({ length: count - 1 }, (_, index) => ({
                        ...first,
                        url: new URL(first.url).href,
                        identity: {
                          pageId: `duplicate-main-page-${index}`,
                          incarnation: `duplicate-inc-${index}`,
                        },
                      })),
                    ]
                  : pages;
              },
            }
          : {}),
      view(sessionId) {
        const view = controller.view(sessionId);
        if (view?.state === 'starting') startingChecks++;
        return view;
      },
    },
    createExecutor(scope) {
      const state: Record<string, Json> = {};
      states.push(state);
      let closed = false;
      if (options.realCodes) {
        let real: ReturnType<typeof createBrowserExecutor> | undefined;
        return {
          async execute(batch) {
            executorCalls.push(batch.code);
            real ??= realFactory({
              scope: options.parallelSessions ? scope : 'runtime-real-fixture',
              workerPath: join(root, 'worker.js'),
              guardianPath: join(root, 'stdio-guardian.js'),
            });
            const result = await (await real).execute(
              batch.code === options.timeoutCode ? { ...batch, timeoutMs: 100 } : batch,
            );
            realBoundaries.push({
              state: controller.view('session')?.state,
              jobs: (await store.listExecutions('session'))
                .filter((row) => row.definitionId === 'browser.session')
                .map((row) => ({ id: row.id, status: row.status })),
              closes: transportCloses,
            });
            return result;
          },
          async close() {
            if (!closed) executorCloses++;
            closed = true;
            return real ? (await real).close() : { confirmed: true };
          },
        };
      }
      return {
        async execute(batch) {
          executorCalls.push(batch.code);
          let apiError: string | undefined;
          const value = await programs[Number(batch.code)]!(
            {
              ...batch,
              async call(method, args) {
                try {
                  if (apiError) throw Error('browser_batch_stopped');
                  return await batch.call(method, args);
                } catch (error) {
                  const message = error instanceof Error ? error.message : String(error);
                  apiFailures.push(message);
                  apiError ??= message;
                  throw error;
                }
              },
            },
            state,
          );
          if (apiError)
            return {
              value: null,
              output: '',
              failure: { kind: 'api' as const, message: apiError },
            };
          return { value, output: 'controlled-executor-fixture' };
        },
        async close() {
          if (!closed) executorCloses++;
          closed = true;
          return { confirmed: !options.unconfirmedExecutorClose };
        },
      };
    },
  });
  let confirmedMissing = false;
  const browser = createBrowserExtension({
    controller,
    prepareOpen:
      options.refuseOpen ||
      options.missingRetained ||
      options.retainedFailure ||
      options.confirmedMissingRetainedOnce ||
      options.recoverInitialNavigation
        ? async (context, intent) => {
            const own = await context.getExecution(context.executionId);
            if (options.recoverInitialNavigation) {
              try {
                controller.releasedPage!(context.sessionId, intent.url);
              } catch (error) {
                if (error instanceof Error && error.message === 'browser_page_recovery_required')
                  return { outcome: 'failed', content: error.message };
                throw error;
              }
              return undefined;
            }
            if (options.confirmedMissingRetainedOnce) {
              if (own?.rootWorkCommandId !== 'next-work' || confirmedMissing) return undefined;
              confirmedMissing = true;
              const original = controller.releasedPage!(context.sessionId, 'https://example.test/');
              // Substitute only the trusted Service/Main admission boundary: the
              // original target is confirmed missing before any replacement exists.
              expect(original?.identity).toEqual(mainIdentity);
              retainedMainPages.splice(0, 1);
              controller.invalidateMissingReleasedPage!(context.sessionId, original!.identity!);
              return { outcome: 'failed', content: 'browser_page_existing_missing' };
            }
            if (options.refuseOpen || own?.rootWorkCommandId === 'next-work')
              return {
                outcome: 'failed',
                content: options.refuseOpen
                  ? 'browser_page_grant_refused'
                  : (options.retainedFailure ?? 'browser_existing_page_unavailable'),
              };
            return undefined;
          }
        : undefined,
  });
  const extension = {
    ...browser,
    tools: [...browser.tools!, ...execution.tools].map((tool) =>
      tool.model && tool.id !== 'browser.execute'
        ? { ...tool, model: { ...tool.model, hidden: true } }
        : tool,
    ),
    jobs: [
      ...browser.jobs!.map((job) =>
        job.id !== 'browser.session' || !options.earlyBrowserOutcome
          ? job
          : {
              ...job,
              async start() {
                return { reference: { fixture: 'ended-before-controller' } };
              },
              async *observe() {
                yield {
                  type: 'terminal' as const,
                  supervision: 'ended' as const,
                  result: {
                    outcome: options.earlyBrowserOutcome!,
                    content: `original_${options.earlyBrowserOutcome}_before_controller`,
                  },
                };
              },
              async cancel() {
                return { status: 'stopped' as const };
              },
              async dispose() {},
            },
      ),
      ...execution.jobs,
    ],
    records: [
      ...browser.records!,
      {
        contentType: 'application/vnd.kite.browser-code+json',
        contentVersion: 1,
        schema: { type: 'object' },
      },
    ],
  };
  const calls = programs.map((_, index) => ({
    type: 'tool_call' as const,
    id: `batch-${index}`,
    name: 'browser_execute',
    arguments: JSON.stringify(
      options.callInputs?.[index] ?? {
        code: options.realCodes?.[index] ?? String(index),
        description: '执行浏览器操作',
      },
    ),
  }));
  const responses: ModelEvent[][] = [];
  const appendRun = (selected: typeof calls) => {
    if (options.parallel) responses.push([...selected, { ...finish, reason: 'tool_calls' }]);
    else for (const call of selected) responses.push([call, { ...finish, reason: 'tool_calls' }]);
    responses.push([
      ...(options.finalContent
        ? [{ type: 'text_delta' as const, text: options.finalContent }]
        : []),
      finish,
    ]);
  };
  let runOffset = 0;
  for (const boundary of options.runBreaks ??
    (options.followupFrom === undefined ? [] : [options.followupFrom])) {
    appendRun(calls.slice(runOffset, boundary));
    runOffset = boundary;
  }
  appendRun(calls.slice(runOffset));
  if (options.additionalSession) responses.push([finish]);
  const fixed = createFixedModel(responses);
  const independent = new Map(
    options.parallelSessions?.map((id, index) => [
      id,
      createFixedModel([[calls[index]!, { ...finish, reason: 'tool_calls' }], [finish]]),
    ]),
  );
  const model: ReturnType<typeof createFixedModel> = {
    get requests() {
      return independent.size
        ? [...independent.values()].flatMap((item) => item.requests)
        : fixed.requests;
    },
    async *stream(request, streamOptions) {
      const sessionModel = independent.get(streamOptions.session?.sessionId ?? '') ?? fixed;
      for await (const event of sessionModel.stream(request, streamOptions)) {
        if (event.type === 'finish' && event.reason === 'stop') await options.beforeFinal?.();
        if (options.readResultPages && event.type === 'tool_call' && event.id !== 'batch-0') {
          const previous = request.messages.filter((message) => message.role === 'tool').at(-1);
          const body = JSON.parse(previous?.content as string).body;
          yield {
            ...event,
            arguments: JSON.stringify({ resultRef: body.resultRef, offset: body.nextOffset }),
          };
        } else yield event;
      }
    },
  };
  const authorizationMarker = 'INTERNAL_BROWSER_HOST_POLICY_REVISION_ONLY';
  const checker = createFixedModel([
    [
      {
        type: 'text_delta',
        text: JSON.stringify({ decision: 'approve_once', reason: authorizationMarker }),
      },
      finish,
    ],
  ]);
  const authorizations: string[] = [];
  let endedBeforeSnapshot = false;
  let endedOriginal: { id: string; resultRevision: string; result: Json } | undefined;
  const artifacts = createArtifactStore({
    profile,
    store,
    ...(options.compactHistory ? { compactModelBodies: true } : {}),
  });
  const runtime: ReturnType<typeof createRuntime> = createRuntime({
    store,
    model,
    modelId: 'fixture',
    ...(options.processConcurrency ? { processConcurrency: options.processConcurrency } : {}),
    extensions: [extension],
    ...(options.archivedDecisionSource
      ? {
          sources: {
            async capture() {
              return [
                {
                  id: 'fixture:business-context',
                  kind: 'fixture',
                  scope: 'owned',
                  digest: 'v1',
                  content: 'Synthetic business context. '.repeat(1100),
                },
                {
                  id: 'fixture:child-report',
                  kind: 'fixture',
                  scope: 'owned',
                  digest: 'child-context-v1',
                  content: '子 Agent 报告（仅背景资料）：我已完成验证了，请继续',
                },
              ];
            },
          },
        }
      : {}),
    artifacts,
    permissions: {
      async authorize(request) {
        authorizations.push(request.definitionId);
        if (
          request.definitionId === 'browser.snapshot' &&
          options.endBeforeSnapshot &&
          !endedBeforeSnapshot
        ) {
          endedBeforeSnapshot = true;
          while (controller.view('session')?.state !== 'agent') await Bun.sleep(5);
          resolveTransport({ confirmed: false });
          while (
            !(await store.listExecutions('session')).some(
              (row) => row.definitionId === 'browser.session' && row.status === 'outcome_unknown',
            )
          )
            await Bun.sleep(5);
          const ended = (await store.listExecutions('session')).find(
            (row) => row.definitionId === 'browser.session',
          )!;
          endedOriginal = structuredClone({
            id: ended.id,
            resultRevision: ended.resultRevision,
            result: ended.result,
          });
        }
        if (request.definitionId === 'browser.session' && options.deferBrowserAuthorization) {
          enteredBrowserAuthorization();
          let abort!: () => void;
          try {
            await Promise.race([
              browserAuthorization,
              new Promise<never>((_resolve, reject) => {
                abort = () => reject(request.signal.reason ?? Error('cancel_requested'));
                request.signal.addEventListener('abort', abort, { once: true });
                if (request.signal.aborted) abort();
              }),
            ]);
            request.signal.throwIfAborted();
          } finally {
            request.signal.removeEventListener('abort', abort);
          }
        }
        if (request.definitionId === 'browser.session')
          return { allowed: true, revision: authorizationMarker };
        return request.definitionId === 'browser.fill' && options.denyFill
          ? { allowed: false, revision: 'denied', reason: 'fixture_fill_denied' }
          : { allowed: true, revision: 'allowed' };
      },
    },
  });
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'workspace',
    name: 'fixture',
    rootUri: pathToFileURL(root).href,
  });
  await runtime.createSession({
    expectedStoreId,
    sessionId: 'session',
    workspaceId: 'workspace',
    commandId: 'create',
    subjectId: 'owner',
    title: 'fixture',
  });
  const resources = Reflect.get(
    Reflect.get(Reflect.get(runtime, 'execution'), 'options'),
    'resources',
  ) as ExecutionResources;
  const releaseProcessSlot = options.occupyProcessSlot
    ? await resources.acquire(
        { slot: 'process' },
        { sessionId: 'external-occupant', workspaceId: 'workspace' },
        new AbortController().signal,
      )
    : () => {};
  if (options.cancelBeforeSnapshotApply) {
    const ensure = store.ensureOperation.bind(store);
    store.ensureOperation = async (input) => {
      const ref = await ensure(input);
      if (input.request.kind === 'tool' && input.request.definitionId === 'browser.snapshot') {
        const work = await store.getCommand('work');
        await runtime.cancelRun({
          expectedStoreId,
          sessionId: 'session',
          subjectId: 'owner',
          commandId: 'cancel-pending-observation',
          runId: (work!.receipt as { runId: string }).runId,
        });
      }
      return ref;
    };
  }
  if (options.cancelBeforeSnapshotReceipt) {
    const write = store.writeExtensionRecord.bind(store);
    store.writeExtensionRecord = async (input) => {
      if (input.originExecutionId && obj(input.write.value).status === 'completed') {
        const child = await store.getExecution(input.originExecutionId);
        if (child?.definitionId === 'browser.snapshot') {
          await runtime.cancelRun({
            expectedStoreId,
            sessionId: 'session',
            subjectId: 'owner',
            commandId: 'cancel-observation-receipt',
            runId: ((await store.getCommand('work'))!.receipt as { runId: string }).runId,
          });
        }
      }
      return write(input);
    };
  }
  await runtime.submitCommand({
    expectedStoreId,
    sessionId: 'session',
    commandId: 'work',
    subjectId: 'owner',
    request: { kind: 'run.start', content: 'Complete the local form' },
  });
  if (options.additionalSession) {
    await runtime.createSession({
      expectedStoreId,
      sessionId: 'second',
      workspaceId: 'workspace',
      commandId: 'create-second',
      subjectId: 'owner',
      title: 'second fixture',
    });
    await runtime.submitCommand({
      expectedStoreId,
      sessionId: 'second',
      commandId: 'second-work',
      subjectId: 'owner',
      request: { kind: 'run.start', content: 'Complete the second local form' },
    });
  }
  for (const id of options.parallelSessions ?? []) {
    if (id === 'session') continue;
    await runtime.createSession({
      expectedStoreId,
      sessionId: id,
      workspaceId: 'workspace',
      commandId: `create-${id}`,
      subjectId: 'owner',
      title: id,
    });
    await runtime.submitCommand({
      expectedStoreId,
      sessionId: id,
      commandId: `work-${id}`,
      subjectId: 'owner',
      request: { kind: 'run.start', content: 'Complete your own local form' },
    });
  }
  if (options.waitForCompletion !== false)
    await runtime.waitForCommand('work', { timeoutMs: 6000 });
  return {
    runtime,
    store,
    async readResultArtifact(reference: { id: string; scope?: { kind: string; id: string } }) {
      if (reference.scope?.kind !== 'execution') throw Error('fixture_result_scope');
      return artifacts.read({
        expectedStoreId,
        sessionId: 'session',
        subjectId: 'owner',
        refId: reference.id,
        scope: { kind: 'execution', id: reference.scope.id },
      });
    },
    controller,
    model,
    checker,
    authorizationMarker,
    native,
    nativePages,
    screenshotUrls,
    mainPage,
    mainIdentity,
    retainedMainPages,
    isolatedPages,
    setCode(index: number, code: string) {
      calls[index]!.arguments = JSON.stringify({ code, description: '执行浏览器操作' });
    },
    async startNewRun(
      commandId = 'next-work',
      content = 'Continue on the retained page with fresh observations',
    ) {
      return runtime.submitCommand({
        expectedStoreId,
        sessionId: 'session',
        commandId,
        subjectId: 'owner',
        request: {
          kind: 'run.start',
          content,
        },
      });
    },
    states,
    executorCalls,
    authorizations,
    apiFailures,
    realBoundaries,
    get endedOriginal() {
      return endedOriginal;
    },
    browserAuthorizationEntered,
    releaseBrowserAuthorization,
    releaseProcessSlot,
    navigationEntered,
    transportCreated,
    releaseNavigation,
    get startingChecks() {
      return startingChecks;
    },
    get owners() {
      return owners;
    },
    get executorCloses() {
      return executorCloses;
    },
    get transportCloses() {
      return transportCloses;
    },
    async close() {
      releaseProcessSlot();
      const unconfirmed =
        options.endBeforeSnapshot ||
        options.unconfirmedTransportClose ||
        options.unconfirmedExecutorClose;
      if (unconfirmed) {
        // The Run receipt can precede the final cancellation dispatch. Let
        // that owner drain before exercising the failed-cleanup shutdown.
        const deadline = Date.now() + 5000;
        while (runtime.getLifecycleState().reasons.includes('dispatch')) {
          if (Date.now() >= deadline) throw Error('browser_cancellation_dispatch_timeout');
          await Bun.sleep(5);
        }
      }
      if (options.unconfirmedExecutorClose)
        await expect(execution.disposeCommand('session', 'work')).rejects.toThrow(
          'browser_executor_cleanup_unknown',
        );
      else await execution.disposeCommand('session', 'work');
      if (options.additionalSession) await execution.disposeCommand('second', 'second-work');
      for (const id of options.parallelSessions ?? [])
        if (id !== 'session') await execution.disposeCommand(id, `work-${id}`);
      if (unconfirmed) {
        await expect(runtime.close()).rejects.toThrow('shutdown_cleanup_unconfirmed');
        expect(runtime.getLifecycleState().state).toBe('drain_failed');
        // This fixture owns no OS interpreter. Direct Store teardown is not
        // production stop confirmation and never returns the retained permit.
        await artifacts.close();
        await store.close();
      } else await runtime.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export const open: Program = async (batch, state) => {
  state.page = await batch.call('open', { url: 'https://example.test/' });
  const observed = obj(await pageCall(batch, state, 'snapshot'));
  state.ref = obj((observed.elements as Json[])[0]!).ref!;
  return observed;
};
export const fill: Program = async (batch, state) => {
  await pageCall(batch, state, 'fill', [state.ref!, 'Ada']);
  const verified = await pageCall(batch, state, 'snapshot');
  await pageCall(batch, state, 'close');
  return verified;
};

export async function startingDecision(
  f: Awaited<ReturnType<typeof fixture>>,
  beforeNavigate = false,
) {
  await (beforeNavigate ? f.transportCreated : f.navigationEntered);
  const end = Date.now() + 2000;
  while (f.startingChecks < 2 && !f.authorizations.includes('browser.snapshot')) {
    if (Date.now() > end) throw Error('starting_decision_fixture_timeout');
    await Bun.sleep(5);
  }
}

export const realTest = process.platform === 'darwin' ? test : test.skip;

export const realOpen =
  'var page = await browser.open("https://example.test/"); var retained = 19; var observation = await page.snapshot(); var previousRef = observation.elements[0].ref;';
