import { afterEach, expect } from 'bun:test';
import type { JobContext, Json, ToolContext } from '../../../../src/extensions';
import {
  type BrowserController,
  BrowserTransportError,
  createBrowserController,
  type NativeBrowserTransport,
} from '../../../../src/tools/browser';

export const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
export const barrier = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
export function transport(
  options: {
    pendingReady?: boolean;
    stopConfirmed?: boolean;
    request?: (command: Record<string, Json>) => Promise<Json>;
  } = {},
) {
  const ready = barrier<void>(),
    completion = barrier<{ confirmed: boolean }>();
  if (!options.pendingReady) ready.resolve();
  const requests: Record<string, Json>[] = [];
  let closes = 0,
    captures = 0,
    disposes = 0;
  const native: NativeBrowserTransport = {
    ready: ready.promise,
    completion: completion.promise,
    async request(command): Promise<Json> {
      requests.push(command);
      return options.request
        ? options.request(command)
        : {
            success: true,
            data: command.action === 'snapshot' ? { snapshot: '- button "Submit" [ref=e1]' } : {},
          };
    },
    async capture() {
      captures++;
      return {
        frame: { mimeType: 'image/jpeg', data: 'bounded-jpeg', width: 960, height: 540 },
        annotations: [
          {
            ref: '@e1',
            number: 1,
            role: 'button',
            name: 'Submit',
            box: { x: 10, y: 20, width: 60, height: 30 },
          },
        ],
      };
    },
    async close() {
      closes++;
      const end = { confirmed: options.stopConfirmed !== false };
      completion.resolve(end);
      ready.resolve();
      return end;
    },
    async dispose() {
      disposes++;
    },
  };
  return {
    native,
    requests,
    ready,
    completion,
    get closes() {
      return closes;
    },
    get captures() {
      return captures;
    },
    get disposes() {
      return disposes;
    },
  };
}

export function semanticOrderFixture(
  snapshot: (read: number) => { snapshot: string; refs: Record<string, Json> },
) {
  let reads = 0;
  const fake = transport({
    request: async (command): Promise<Json> => ({
      success: true,
      data:
        command.action === 'snapshot'
          ? snapshot(++reads)
          : command.action === 'url'
            ? { url: 'https://example.test/' }
            : {},
    }),
  });
  Object.assign(fake.native, { sharedPage: true });
  const controller = createBrowserController({
    createTransport: () => fake.native,
    observationMode: async () => 'on-demand',
    captureIntervalMs: 60000,
  });
  const signal = new AbortController().signal;
  return {
    fake,
    controller,
    signal,
    async start() {
      const handle = await controller.job.start(
        { browserId: 'ordered-page', url: 'https://example.test/' },
        { sessionId: 'ordered-session', executionId: 'ordered-job', signal },
      );
      cleanups.push(() => controller.job.cancel(handle));
      return controller.command(
        'ordered-session',
        controller.view('ordered-session')!,
        { action: 'snapshot' },
        signal,
      );
    },
  };
}

export function orderedSemanticData(count: number, reverse = false) {
  const documentOrder = [30, 31, 32, 65];
  for (let ref = 1; ref <= count; ref++) if (!documentOrder.includes(ref)) documentOrder.push(ref);
  const metadata = (ref: number) => ({
    role: ref === 65 ? 'textbox' : 'link',
    name: ref === 65 ? 'City search' : `Page link ${ref}`,
  });
  const keys = Array.from({ length: count }, (_, index) => `e${index + 1}`).sort();
  if (reverse) keys.reverse();
  return {
    snapshot: documentOrder
      .map((ref) => `- ${metadata(ref).role} "${metadata(ref).name}" [ref=e${ref}]`)
      .join('\n'),
    refs: Object.fromEntries(keys.map((ref) => [ref, metadata(Number(ref.slice(1)))])) as Record<
      string,
      Json
    >,
  };
}

export function releasedPagesFixture(readReleasedPage?: BrowserController['refreshReleasedPage']) {
  const documents = new Map<string, { url: string; value: string; loads: number }>();
  const queue: NativeBrowserTransport[] = [];
  const acquisitions: { url: string; identity: unknown }[] = [];
  const controller = createBrowserController({
    sharedPage: true,
    readReleasedPage,
    observationMode: async () => 'on-demand',
    captureIntervalMs: 60000,
    createTransport(context, binding) {
      acquisitions.push({
        url: binding.url,
        identity: controller.releasedPage!(context.sessionId, binding.url)?.identity,
      });
      return queue.shift()!;
    },
  });
  let sequence = 0;
  async function start(
    url: string,
    identity: { pageId: string; incarnation: string },
    sessionId = 'session',
    confirmed = true,
  ) {
    const key = JSON.stringify(identity);
    if (!documents.has(key)) documents.set(key, { url: 'about:blank', value: '', loads: 0 });
    const document = documents.get(key)!;
    const fake = transport({
      stopConfirmed: confirmed,
      request: async (command): Promise<Json> => {
        if (command.action === 'navigate') {
          document.url = new URL(String(command.url)).href;
          document.loads++;
        }
        return {
          success: true,
          data:
            command.action === 'snapshot'
              ? {
                  snapshot: `- textbox "Plain text" ${document.value}`,
                  refs: {},
                  url: document.url,
                }
              : command.action === 'url' || command.action === 'navigate'
                ? { url: document.url, title: identity.pageId }
                : {},
        };
      },
    });
    Object.assign(fake.native, { sharedPage: true, sharedPageIdentity: () => identity });
    queue.push(fake.native);
    const signal = new AbortController().signal;
    const handle = await controller.job.start(
      { browserId: `browser-${++sequence}`, url },
      { sessionId, executionId: `job-${sequence}`, signal },
    );
    let disposed = false;
    cleanups.push(() => (disposed ? Promise.resolve() : controller.job.cancel(handle)));
    const snapshot = await controller.command(
      sessionId,
      controller.view(sessionId)!,
      { action: 'snapshot' },
      signal,
    );
    expect(snapshot.outcome).toBe('succeeded');
    return {
      fake,
      document,
      snapshot,
      async close() {
        const result = await controller.close(sessionId, controller.view(sessionId)!);
        if (confirmed) {
          await controller.job.dispose(handle);
          disposed = true;
        }
        return result;
      },
    };
  }
  return {
    controller,
    acquisitions,
    start,
    async visit(
      url: string,
      identity: { pageId: string; incarnation: string },
      sessionId = 'session',
    ) {
      const page = await start(url, identity, sessionId);
      await page.close();
      return page;
    },
  };
}

export async function started(
  options: Parameters<typeof transport>[0] = {},
  captureIntervalMs = 60000,
) {
  const fake = transport(options),
    abort = new AbortController();
  let factories = 0;
  const controller = createBrowserController({
    createTransport() {
      factories++;
      return fake.native;
    },
    captureIntervalMs,
  });
  const context: JobContext = {
    sessionId: 'session-one',
    executionId: 'job-one',
    signal: abort.signal,
  };
  const handle = await controller.job.start(
    { browserId: 'browser-one', url: 'https://example.test/' },
    context,
  );
  cleanups.push(async () => {
    await controller.job.cancel(handle);
  });
  return {
    controller,
    fake,
    abort,
    handle,
    context,
    get factories() {
      return factories;
    },
  };
}
export const current = (controller: BrowserController) => {
  const view = controller.view('session-one')!;
  return { browserId: view.browserId, generation: view.generation };
};
export async function snapshot(controller: BrowserController) {
  return controller.command(
    'session-one',
    current(controller),
    { action: 'snapshot' },
    new AbortController().signal,
  );
}
export function toolContext() {
  const values = new Map<string, Record<string, unknown>>();
  let revision = 0;
  const context = {
    sessionId: 'session-one',
    executionId: 'tool-one',
    signal: new AbortController().signal,
    records: {
      async get(key: string) {
        return values.get(key) ?? null;
      },
      async write(value: Record<string, unknown>) {
        const existing = values.get(String(value.key));
        if ((existing?.revision ?? null) !== value.expectedRevision)
          throw Error('revision_conflict');
        const saved = { ...value, revision: String(++revision) };
        values.set(String(value.key), saved);
        return saved;
      },
    },
  } as unknown as ToolContext;
  return { context, values };
}

export function runOwnerFixture(foreign = false) {
  const base = {
    originStoreId: 'store',
    sessionId: 'session',
    rootWorkCommandId: 'root-command',
    rootWorkSeq: '1',
    cancelRequestedAt: null,
    status: 'running',
  };
  const executions = new Map([
    [
      'job',
      {
        ...base,
        id: 'job',
        kind: 'job',
        definitionId: 'browser.session',
        definitionVersion: '1',
        originCommandId: 'open-command',
        parentExecutionId: 'open',
        runId: null,
      },
    ],
    [
      'open',
      {
        ...base,
        id: 'open',
        kind: 'tool',
        definitionId: 'browser.open',
        definitionVersion: '1',
        originCommandId: 'open-command',
        parentExecutionId: 'execute',
        runId: null,
      },
    ],
    [
      'execute',
      {
        ...base,
        id: 'execute',
        kind: 'tool',
        definitionId: 'browser.execute',
        definitionVersion: '1',
        originStoreId: foreign ? 'other-store' : 'store',
        originCommandId: 'root-command',
        parentExecutionId: null,
        runId: 'run',
      },
    ],
  ]);
  const run = {
    ...base,
    id: 'run',
    originCommandId: 'root-command',
    contextSelectionId: 'selection',
    isActive: true,
  };
  const runs = new Map([[run.id, run]]);
  let unavailable = false,
    commandCancelledAt: number | null = null;
  const host = {
    getExecution: async (id: string) => executions.get(id) ?? null,
    getCommand: async (id: string) => ({
      id,
      originStoreId: 'store',
      subjectId: 'user',
      cancelRequestedAt: commandCancelledAt,
    }),
    getRun: async (id: string) => {
      if (unavailable) throw Error('store_unavailable');
      return runs.get(id) ?? null;
    },
  } as unknown as Pick<
    import('../../../../src/runtime').AgentRuntime,
    'getExecution' | 'getCommand' | 'getRun'
  >;
  return {
    host,
    run,
    runs,
    executions,
    unavailable() {
      unavailable = true;
    },
    cancel() {
      commandCancelledAt = Date.now();
    },
  };
}

export async function initialNavigationRecoveryFixture(
  options: {
    receipt?: 'missing' | 'wrong-identity' | 'invalid-url' | 'throws' | 'blank';
    navigationCause?: string;
    stopConfirmed?: boolean;
    disposeFails?: boolean;
    shared?: boolean;
    ownerMissing?: boolean;
    phase?: 'input' | 'later-navigation';
    failRecoverySnapshot?: boolean;
    replacementIdentity?: boolean;
    duplicateActualUrl?: boolean;
  } = {},
) {
  const owner = runOwnerFixture();
  const nextRun = {
    ...owner.run,
    id: 'run-two',
    originCommandId: 'second-command',
    rootWorkCommandId: 'second-command',
    rootWorkSeq: '2',
  };
  owner.runs.set(nextRun.id, nextRun);
  const nextJob = {
    ...owner.executions.get('job')!,
    id: 'job-two',
    originCommandId: 'second-command',
    rootWorkCommandId: 'second-command',
    rootWorkSeq: '2',
    parentExecutionId: 'second-open',
    runId: null,
  };
  owner.executions.set(nextJob.id, nextJob);
  owner.executions.set('second-open', {
    ...nextJob,
    id: 'second-open',
    kind: 'tool',
    definitionId: 'browser.open',
    parentExecutionId: null,
    runId: nextRun.id,
  });
  const requestedUrl = 'https://example.test/requested',
    actualUrl = 'https://example.test/redirected',
    identity = { pageId: 'original-main-page', incarnation: 'original-main-incarnation' };
  const first = transport({
    stopConfirmed: options.stopConfirmed,
    request: async (command): Promise<Json> => {
      if (command.action === 'navigate' || (options.phase === 'input' && command.action === 'fill'))
        throw new BrowserTransportError(
          options.navigationCause ?? 'browser_native_response_lost',
          true,
        );
      return {
        success: true,
        data:
          command.action === 'url'
            ? { url: options.phase ? requestedUrl : 'about:blank' }
            : command.action === 'snapshot'
              ? {
                  snapshot: '- textbox "Original" [ref=e1]',
                  refs: { e1: { role: 'textbox', name: 'Original' } },
                }
              : {},
      };
    },
  });
  if (options.disposeFails) {
    const dispose = first.native.dispose;
    first.native.dispose = async () => {
      await dispose();
      throw Error('original_dispose_unconfirmed');
    };
  }
  Object.assign(first.native, {
    ...(options.shared === false ? {} : { sharedPage: true }),
    sharedPageIdentity: () => identity,
    releasedSharedPage: () => {
      if (options.receipt === 'throws') throw Error('private_receipt_unavailable');
      if (options.receipt === 'missing' || !first.disposes) return null;
      return {
        url:
          options.receipt === 'blank'
            ? 'about:blank'
            : options.receipt === 'invalid-url'
              ? 'file:///private/original'
              : actualUrl,
        title: 'Original current document',
        identity: {
          ...identity,
          ...(options.receipt === 'wrong-identity' ? { incarnation: 'another-incarnation' } : {}),
        },
      };
    },
  });
  let snapshots = 0,
    images = 0,
    creates = 0;
  const second = transport({
    request: async (command): Promise<Json> => {
      if (command.action === 'snapshot' && ++snapshots === 1 && options.failRecoverySnapshot)
        throw new BrowserTransportError('browser_page_document_not_ready', true);
      return {
        success: true,
        data:
          command.action === 'url'
            ? { url: actualUrl }
            : command.action === 'snapshot'
              ? {
                  snapshot: '- textbox "Fresh current document" [ref=e1]',
                  refs: { e1: { role: 'textbox', name: 'Fresh current document' } },
                  origin: actualUrl,
                }
              : {},
      };
    },
  });
  Object.assign(second.native, {
    sharedPage: true,
    sharedPageIdentity: () => ({
      ...identity,
      ...(options.replacementIdentity ? { incarnation: 'replacement-incarnation' } : {}),
    }),
    async capturePng() {
      images++;
      return { data: 'fresh-image', width: 1, height: 1 };
    },
  });
  let seedPending = options.duplicateActualUrl === true;
  const seed = transport({
    request: async (command): Promise<Json> => ({
      success: true,
      data:
        command.action === 'url'
          ? { url: actualUrl }
          : command.action === 'snapshot'
            ? { snapshot: '- paragraph "Other page"', refs: {} }
            : {},
    }),
  });
  Object.assign(seed.native, {
    sharedPage: true,
    sharedPageIdentity: () => ({ pageId: 'another-main-page', incarnation: 'another-incarnation' }),
  });
  const controller = createBrowserController({
    ...(options.shared === false ? {} : { sharedPage: true }),
    ...(options.ownerMissing ? {} : { runtime: () => owner.host }),
    observationMode: async () => 'on-demand',
    createTransport: () => {
      if (seedPending) {
        seedPending = false;
        return seed.native;
      }
      return ++creates === 1 ? first.native : second.native;
    },
    captureIntervalMs: 60000,
  });
  const signal = new AbortController().signal;
  if (options.duplicateActualUrl) {
    const seedRun = {
      ...owner.run,
      id: 'seed-run',
      originCommandId: 'seed-command',
      rootWorkCommandId: 'seed-command',
      rootWorkSeq: '0',
    };
    owner.runs.set(seedRun.id, seedRun);
    owner.executions.set('seed-job', {
      ...owner.executions.get('job')!,
      id: 'seed-job',
      originCommandId: 'seed-command',
      rootWorkCommandId: 'seed-command',
      rootWorkSeq: '0',
      runId: seedRun.id,
      parentExecutionId: null,
    });
    const handle = await controller.job.start(
      { browserId: 'other-browser', url: actualUrl },
      { sessionId: 'session', executionId: 'seed-job', signal },
    );
    await controller.observe!('session', controller.view('session')!, signal);
    await controller.close('session', controller.view('session')!);
    await controller.job.dispose(handle);
    seedRun.isActive = false;
    seedRun.status = 'completed';
  }
  const original = await controller.job.start(
    { browserId: 'original-browser', url: requestedUrl },
    { sessionId: 'session', executionId: 'job', signal },
  );
  cleanups.push(() => controller.job.cancel(original).catch(() => {}));
  if (options.phase) {
    const target = controller.view('session')!;
    expect((await controller.observe!('session', target, signal)).outcome).toBe('succeeded');
    const current = controller.view('session')!;
    await controller.command(
      'session',
      current,
      options.phase === 'input'
        ? { action: 'fill', seq: current.seq, ref: '@e1', value: 'once' }
        : { action: 'navigate', url: actualUrl },
      signal,
    );
  }
  const events = controller.job.observe(original)[Symbol.asyncIterator]();
  await events.next();
  const terminal = (await events.next()).value;
  expect(terminal).toMatchObject({ type: 'terminal', result: { outcome: 'outcome_unknown' } });
  return {
    owner,
    first,
    second,
    controller,
    original,
    terminal,
    signal,
    requestedUrl,
    actualUrl,
    identity,
    get creates() {
      return creates;
    },
    get images() {
      return images;
    },
    async endOriginalRun() {
      owner.run.status = 'completed';
      owner.run.isActive = false;
      await controller.prepareRun!('session', nextRun.id);
    },
    async bindRecovered() {
      const handle = await controller.job.start(
        { browserId: 'recovered-browser', url: actualUrl },
        { sessionId: 'session', executionId: nextJob.id, signal },
      );
      cleanups.push(() => controller.job.cancel(handle).catch(() => {}));
      return handle;
    },
  };
}
