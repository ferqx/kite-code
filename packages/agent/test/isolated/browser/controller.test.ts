import { expect, test } from 'bun:test';
import type { Json } from '../../../src/extensions';
import {
  BrowserTransportError,
  createBrowserController,
  createBrowserExtension,
} from '../../../src/tools/browser';
import {
  barrier,
  cleanups,
  current,
  initialNavigationRecoveryFixture,
  runOwnerFixture,
  snapshot,
  started,
  toolContext,
  transport,
} from './controller/fixture';
import { registerNavigationTests } from './controller/navigation.cases';

registerNavigationTests();

test('explicit Native browser stop cancels the original Run with the verified user authority', async () => {
  const owner = runOwnerFixture();
  const fake = transport();
  const cancellations: Parameters<import('../../../src/runtime').AgentRuntime['cancelRun']>[0][] =
    [];
  let input: Json = {};
  let subjectId = 'other-user';
  const controller = createBrowserController({
    sharedPage: true,
    createTransport: () => fake.native,
    observationMode: async () => 'on-demand',
    runtime: () => ({
      ...owner.host,
      getExecution: async (id) =>
        id === 'stop-action'
          ? {
              ...(await owner.host.getExecution('job'))!,
              id,
              definitionId: 'builtin.browser/browser.close',
              originCommandId: 'stop-command',
            }
          : owner.host.getExecution(id),
      getCommand: async (id) =>
        id === 'stop-command'
          ? {
              ...(await owner.host.getCommand(id))!,
              kind: 'extension.invoke',
              sessionId: 'session',
              subjectId,
              request: { actionId: 'browser.close', input },
            }
          : owner.host.getCommand(id),
      async cancelRun(request) {
        cancellations.push(request);
        return (await owner.host.getCommand(request.commandId))!;
      },
    }),
  });
  const signal = new AbortController().signal;
  const handle = await controller.job.start(
    { browserId: 'browser', url: 'https://example.test/' },
    { sessionId: 'session', executionId: 'job', signal },
  );
  cleanups.push(() => controller.job.cancel(handle));
  await controller.command('session', controller.view('session')!, { action: 'snapshot' }, signal);
  const { browserId, generation } = controller.view('session')!;
  const target = { browserId, generation };
  input = target;

  expect((await controller.stopTask!('session', target, 'stop-action')).outcome).toBe('failed');
  expect(cancellations).toEqual([]);
  expect(fake.closes).toBe(0);
  subjectId = 'user';
  expect((await controller.stopTask!('session', target, 'stop-action')).outcome).toBe('succeeded');
  expect(cancellations).toEqual([
    {
      expectedStoreId: 'store',
      sessionId: 'session',
      runId: 'run',
      subjectId: 'user',
      commandId: expect.any(String),
    },
  ]);
  expect(fake.closes).toBe(1);
});

test('model browser close only releases its browser lease even with a Run owner', async () => {
  const owner = runOwnerFixture();
  const fake = transport();
  let cancellationAttempted = false;
  const controller = createBrowserController({
    sharedPage: true,
    createTransport: () => fake.native,
    observationMode: async () => 'on-demand',
    runtime: () => ({
      ...owner.host,
      async cancelRun() {
        cancellationAttempted = true;
        throw Error('model close must not cancel the Run');
      },
    }),
  });
  const signal = new AbortController().signal;
  const handle = await controller.job.start(
    { browserId: 'browser', url: 'https://example.test/' },
    { sessionId: 'session', executionId: 'job', signal },
  );
  cleanups.push(() => controller.job.cancel(handle));
  await controller.command('session', controller.view('session')!, { action: 'snapshot' }, signal);
  expect((await controller.close('session', controller.view('session')!)).outcome).toBe(
    'succeeded',
  );
  expect(cancellationAttempted).toBe(false);
  expect(fake.closes).toBe(1);
});

for (const end of ['completed', 'cancelled', 'unverifiable'] as const)
  test(`the original Browser Job retains a human page while its Run waits and closes on ${end}`, async () => {
    const owner = runOwnerFixture(),
      fake = transport();
    Object.assign(fake.native, { sharedPage: true, handoff: async () => {} });
    const controller = createBrowserController({
      createTransport: () => fake.native,
      runtime: () => owner.host,
      observationMode: async () => 'on-demand',
      captureIntervalMs: 100,
    });
    const handle = await controller.job.start(
      { browserId: 'browser', url: 'https://example.test/' },
      { sessionId: 'session', executionId: 'job', signal: new AbortController().signal },
    );
    cleanups.push(() => controller.job.cancel(handle));
    await controller.command(
      'session',
      controller.view('session')!,
      { action: 'snapshot' },
      new AbortController().signal,
    );
    expect(
      (
        await controller.handoff(
          'session',
          controller.view('session')!,
          new AbortController().signal,
        )
      ).outcome,
    ).toBe('succeeded');
    owner.run.status = 'waiting_execution';
    await Bun.sleep(125);
    expect(controller.view('session')?.state).toBe('human');
    expect(fake.closes).toBe(0);
    expect(fake.captures).toBe(0);
    if (end === 'unverifiable') owner.unavailable();
    else if (end === 'completed') owner.run.isActive = false;
    else owner.cancel();
    for (let n = 0; n < 30 && fake.closes === 0; n++) await Bun.sleep(10);
    expect(fake.closes).toBe(1);
    expect(controller.view('session')?.state).toBe('closed');
  });

test('a foreign parent Run cannot acquire a browser transport under a local Job identity', async () => {
  const owner = runOwnerFixture(true),
    fake = transport();
  let creates = 0;
  const controller = createBrowserController({
    createTransport() {
      creates++;
      return fake.native;
    },
    runtime: () => owner.host,
    observationMode: async () => 'on-demand',
  });
  const handle = await controller.job.start(
    { browserId: 'browser', url: 'https://example.test/' },
    { sessionId: 'session', executionId: 'job', signal: new AbortController().signal },
  );
  cleanups.push(() => controller.job.cancel(handle));
  const events = controller.job.observe(handle)[Symbol.asyncIterator]();
  await events.next();
  expect((await events.next()).value).toMatchObject({
    type: 'terminal',
    result: { outcome: 'failed' },
  });
  expect(creates).toBe(0);
  expect(fake.requests).toHaveLength(0);
});

test('the pre-admission barrier preserves the same active Run and refuses a different or unverifiable owner', async () => {
  const owner = runOwnerFixture(),
    fake = transport();
  const controller = createBrowserController({
    runtime: () => owner.host,
    createTransport: () => fake.native,
    observationMode: async () => 'on-demand',
    captureIntervalMs: 60000,
  });
  const handle = await controller.job.start(
    { browserId: 'browser', url: 'https://example.test/' },
    { sessionId: 'session', executionId: 'job', signal: new AbortController().signal },
  );
  cleanups.push(() => controller.job.cancel(handle));
  await controller.command(
    'session',
    controller.view('session')!,
    { action: 'snapshot' },
    new AbortController().signal,
  );
  await controller.prepareRun!('session', 'run');
  expect(fake.closes).toBe(0);
  await expect(controller.prepareRun!('session', 'different-run')).rejects.toThrow(
    'browser_session_already_owned',
  );
  expect(fake.closes).toBe(0);
  owner.unavailable();
  await expect(controller.prepareRun!('session', 'different-run')).rejects.toThrow(
    'browser_owner_run_unverifiable',
  );
  expect(fake.closes).toBe(0);
});

test('Run ownership is supervised without accelerating a sixty-second preview interval', async () => {
  const owner = runOwnerFixture(),
    fake = transport();
  const controller = createBrowserController({
    runtime: () => owner.host,
    createTransport: () => fake.native,
    captureIntervalMs: 60000,
  });
  const handle = await controller.job.start(
    { browserId: 'browser', url: 'https://example.test/' },
    { sessionId: 'session', executionId: 'job', signal: new AbortController().signal },
  );
  cleanups.push(() => controller.job.cancel(handle));
  await Bun.sleep(0);
  expect(controller.view('session')?.state).toBe('agent');
  expect(fake.captures).toBe(1);
  await Bun.sleep(650);
  expect(fake.captures).toBe(1);
  expect(fake.closes).toBe(0);
  owner.run.isActive = false;
  for (let n = 0; n < 50 && fake.closes === 0; n++) await Bun.sleep(10);
  expect(fake.closes).toBe(1);
  expect(fake.captures).toBe(1);
});

test('a second Run joins the failed first Run browser close and gets fresh references on the retained page', async () => {
  const owner = runOwnerFixture();
  const secondRun = {
    ...owner.run,
    id: 'run-two',
    originCommandId: 'second-command',
    rootWorkCommandId: 'second-command',
    rootWorkSeq: '2',
  };
  owner.runs.set(secondRun.id, secondRun);
  const secondJob = {
    ...owner.executions.get('job')!,
    id: 'job-two',
    originCommandId: 'second-command',
    rootWorkCommandId: 'second-command',
    rootWorkSeq: '2',
    parentExecutionId: 'second-open',
    runId: null,
  };
  owner.executions.set('job-two', secondJob);
  owner.executions.set('second-open', {
    ...secondJob,
    id: 'second-open',
    kind: 'tool',
    definitionId: 'browser.open',
    parentExecutionId: null,
    runId: 'run-two',
  });
  let failedRead = true,
    creates = 0;
  const first = transport({
      request: async (command): Promise<Json> => {
        if (command.action === 'url')
          return { success: true, data: { url: 'https://example.test/' } };
        if (command.action === 'snapshot' && failedRead) {
          failedRead = false;
          throw new BrowserTransportError('browser_page_read_stale', true);
        }
        return { success: true, data: {} };
      },
    }),
    second = transport({
      request: async (command): Promise<Json> => ({
        success: true,
        data:
          command.action === 'url'
            ? { url: 'https://example.test/' }
            : command.action === 'snapshot'
              ? {
                  snapshot: '- button "Fresh" [ref=e1]',
                  refs: { e1: { role: 'button', name: 'Fresh' } },
                }
              : {},
      }),
    });
  Object.assign(first.native, { sharedPage: true });
  Object.assign(second.native, { sharedPage: true });
  const controller = createBrowserController({
    runtime: () => owner.host,
    observationMode: async () => 'on-demand',
    captureIntervalMs: 60000,
    createTransport() {
      if (++creates === 1) return first.native;
      expect(first.closes).toBe(1);
      expect(first.disposes).toBe(1);
      return second.native;
    },
  });
  const firstHandle = await controller.job.start(
    { browserId: 'first-browser', url: 'https://example.test/' },
    { sessionId: 'session', executionId: 'job', signal: new AbortController().signal },
  );
  cleanups.push(() => controller.job.cancel(firstHandle));
  const old = controller.view('session')!;
  expect((await controller.observe!('session', old, new AbortController().signal)).content).toBe(
    'browser_page_read_stale',
  );
  owner.run.isActive = false;
  await controller.prepareRun!('session', 'run-two');
  expect(first.closes).toBe(1);
  expect(first.disposes).toBe(1);
  const secondHandle = await controller.job.start(
    { browserId: 'second-browser', url: 'https://example.test/' },
    { sessionId: 'session', executionId: 'job-two', signal: new AbortController().signal },
  );
  cleanups.push(() => controller.job.cancel(secondHandle));
  const fresh = controller.view('session')!;
  expect(await controller.observe!('session', fresh, new AbortController().signal)).toMatchObject({
    outcome: 'succeeded',
    details: { browserId: 'second-browser', elements: [{ ref: '@e1', name: 'Fresh' }] },
  });
  expect(
    (
      await controller.command(
        'session',
        old,
        { action: 'click', ref: '@e1', seq: old.seq },
        new AbortController().signal,
      )
    ).content,
  ).toBe('browser_stale_or_foreign_target');
  expect(second.requests.filter((r) => r.action === 'click')).toHaveLength(0);
  await controller.job.dispose(firstHandle);
  expect(controller.view('session')?.browserId).toBe('second-browser');
  expect(first.disposes).toBe(1);
  expect(creates).toBe(2);
  cleanups.shift();
});

test('a second Run cannot conceal an unknown first navigation by acquiring a replacement browser', async () => {
  const owner = runOwnerFixture();
  let creates = 0;
  const fake = transport({
    request: async (command): Promise<Json> => {
      if (command.action === 'navigate') throw new BrowserTransportError('response_lost', true);
      return { success: true, data: {} };
    },
  });
  const controller = createBrowserController({
    runtime: () => owner.host,
    observationMode: async () => 'on-demand',
    createTransport() {
      creates++;
      return fake.native;
    },
  });
  const handle = await controller.job.start(
    { browserId: 'first-browser', url: 'https://example.test/' },
    { sessionId: 'session', executionId: 'job', signal: new AbortController().signal },
  );
  cleanups.push(() => controller.job.cancel(handle));
  const events = controller.job.observe(handle)[Symbol.asyncIterator]();
  await events.next();
  expect((await events.next()).value).toMatchObject({
    type: 'terminal',
    result: { outcome: 'outcome_unknown' },
  });
  owner.run.isActive = false;
  await expect(controller.prepareRun!('session', 'run-two')).rejects.toThrow(
    'browser_previous_cleanup_unconfirmed',
  );
  await expect(
    controller.job.start(
      { browserId: 'second-browser', url: 'https://example.test/' },
      { sessionId: 'session', executionId: 'job-two', signal: new AbortController().signal },
    ),
  ).rejects.toThrow('browser_previous_cleanup_unconfirmed');
  expect(creates).toBe(1);
  expect(fake.requests.filter((r) => r.action === 'navigate')).toHaveLength(1);
  expect(controller.view('session')?.state).toBe('outcome_unknown');
});

test('only a disposed original initial-navigation unknown can rebind its accurate retained page for a fresh snapshot', async () => {
  const f = await initialNavigationRecoveryFixture({ failRecoverySnapshot: true });
  const originalResult = structuredClone(f.terminal);
  await f.controller.job.dispose(f.original);
  expect(f.first.disposes).toBe(1);
  expect(f.controller.releasedPages!('session')).toEqual([]);
  await expect(f.controller.prepareRun!('session', 'run-two')).rejects.toThrow(
    'browser_previous_cleanup_unconfirmed',
  );
  expect(() => f.controller.releasedPage!('session', f.actualUrl)).toThrow(
    'browser_page_recovery_required',
  );
  await f.endOriginalRun();
  expect(f.controller.view('session')?.state).toBe('outcome_unknown');
  await expect(f.controller.prepareRun!('session', 'run')).rejects.toThrow(
    'browser_control_released',
  );
  expect(f.controller.releasedPages!('session')).toEqual([
    {
      url: f.actualUrl,
      title: 'Original current document',
      identity: f.identity,
      observationRequired: true,
    },
  ]);
  for (const url of [f.requestedUrl, 'https://example.test/unrelated'])
    expect(() => f.controller.releasedPage!('session', url)).toThrow(
      'browser_page_recovery_required',
    );
  await expect(
    f.controller.job.start(
      { browserId: 'forbidden-replacement', url: f.requestedUrl },
      { sessionId: 'session', executionId: 'job-two', signal: f.signal },
    ),
  ).rejects.toThrow('browser_page_recovery_required');
  expect(f.creates).toBe(1);
  await f.bindRecovered();
  const target = f.controller.view('session')!;
  for (const operation of [
    { action: 'press', key: 'Enter' },
    { action: 'pointer', imageRef: 'old-image', kind: 'click', from: { x: 0, y: 0 } },
  ] as const)
    expect(await f.controller.control!('session', target, operation, f.signal)).toMatchObject({
      outcome: 'failed',
      content: 'browser_page_observation_required',
    });
  expect(
    await f.controller.command(
      'session',
      target,
      { action: 'navigate', url: f.requestedUrl },
      f.signal,
    ),
  ).toMatchObject({ outcome: 'failed', content: 'browser_page_observation_required' });
  await expect(f.controller.image!('session', target, f.signal)).rejects.toThrow(
    'browser_page_observation_required',
  );
  expect(f.images).toBe(0);
  expect(await f.controller.observe!('session', target, f.signal)).toMatchObject({
    outcome: 'failed',
    content: 'browser_page_document_not_ready',
  });
  expect(
    await f.controller.control!('session', target, { action: 'press', key: 'Enter' }, f.signal),
  ).toMatchObject({ outcome: 'failed', content: 'browser_page_observation_required' });
  expect((await f.controller.observe!('session', target, f.signal)).outcome).toBe('succeeded');
  expect(
    await f.controller.control!('session', target, { action: 'press', key: 'Tab' }, f.signal),
  ).toMatchObject({ outcome: 'succeeded' });
  expect(await f.controller.image!('session', target, f.signal)).toMatchObject({
    data: 'fresh-image',
  });
  expect(f.images).toBe(1);
  expect(f.first.requests.filter((request) => request.action === 'navigate')).toHaveLength(1);
  expect(f.second.requests.filter((request) => request.action === 'navigate')).toEqual([]);
  expect(f.second.requests.filter((request) => request.action === 'press')).toEqual([
    { action: 'press', key: 'Tab' },
  ]);
  expect(f.controller.releasedPages!('session')).toEqual([]);
  expect(f.terminal).toEqual(originalResult);
  expect(f.creates).toBe(2);
});

for (const [name, options] of [
  ['missing receipt', { receipt: 'missing' }],
  ['wrong original identity', { receipt: 'wrong-identity' }],
  ['invalid current URL', { receipt: 'invalid-url' }],
  ['failed passive metadata read', { receipt: 'throws' }],
  ['unconfirmed stop', { stopConfirmed: false }],
  ['failed dispose', { disposeFails: true }],
  ['independent browser', { shared: false }],
  ['unverifiable original Run', { ownerMissing: true }],
  ['business input unknown', { phase: 'input' }],
  ['navigation unknown after Agent admission', { phase: 'later-navigation' }],
] as const)
  test(`${name} cannot turn an unknown result into a retained-page recovery`, async () => {
    const f = await initialNavigationRecoveryFixture(options);
    await f.controller.job.dispose(f.original).catch(() => {});
    await expect(f.endOriginalRun()).rejects.toThrow('browser_previous_cleanup_unconfirmed');
    expect(f.controller.releasedPages!('session')).toEqual([]);
    expect(f.controller.view('session')?.state).toBe('outcome_unknown');
    expect(f.creates).toBe(1);
  });

test('a same-URL replacement never inherits a retained startup-navigation recovery', async () => {
  const f = await initialNavigationRecoveryFixture({ replacementIdentity: true });
  await f.controller.job.dispose(f.original);
  await f.endOriginalRun();
  const recovered = await f.bindRecovered();
  const events = f.controller.job.observe(recovered)[Symbol.asyncIterator]();
  await events.next();
  expect((await events.next()).value).toMatchObject({
    type: 'terminal',
    result: { outcome: 'failed', content: 'browser_page_existing_mismatch' },
  });
  expect(f.second.requests).toEqual([]);
});

test('another retained page at the same URL cannot disambiguate or replace an unknown original', async () => {
  const f = await initialNavigationRecoveryFixture({ duplicateActualUrl: true });
  await f.controller.job.dispose(f.original);
  await f.endOriginalRun();
  expect(f.controller.releasedPages!('session')).toHaveLength(2);
  expect(() => f.controller.releasedPage!('session', f.actualUrl)).toThrow(
    'browser_page_existing_ambiguous',
  );
  await expect(f.bindRecovered()).rejects.toThrow('browser_page_existing_ambiguous');
  expect(f.creates).toBe(1);
  expect(f.second.requests).toEqual([]);
});

for (const status of ['running', 'cancelling', 'interrupted'])
  test(`a ${status} original Run cannot activate a disposed navigation recovery`, async () => {
    const f = await initialNavigationRecoveryFixture();
    await f.controller.job.dispose(f.original);
    f.owner.run.status = status;
    f.owner.run.isActive = status !== 'interrupted';
    f.owner.cancel();
    await expect(f.controller.prepareRun!('session', 'run-two')).rejects.toThrow(
      'browser_previous_cleanup_unconfirmed',
    );
    expect(f.controller.releasedPages!('session')).toEqual([]);
    expect(f.creates).toBe(1);
  });

test('releasing after a failed recovery snapshot does not authorize another page or old input', async () => {
  const f = await initialNavigationRecoveryFixture({ failRecoverySnapshot: true });
  await f.controller.job.dispose(f.original);
  await f.endOriginalRun();
  const handle = await f.bindRecovered();
  const target = f.controller.view('session')!;
  expect((await f.controller.observe!('session', target, f.signal)).outcome).toBe('failed');
  await f.controller.close('session', f.controller.view('session')!);
  await f.controller.job.dispose(handle);
  expect(f.controller.releasedPages!('session')[0]).toMatchObject({ observationRequired: true });
  expect(() => f.controller.releasedPage!('session', f.requestedUrl)).toThrow(
    'browser_page_recovery_required',
  );
  expect(
    f.second.requests.filter((request) =>
      ['navigate', 'fill', 'press'].includes(String(request.action)),
    ),
  ).toEqual([]);
});

test('confirmed later absence of a navigation recovery candidate cannot clear the original unknown fence', async () => {
  const f = await initialNavigationRecoveryFixture();
  await f.controller.job.dispose(f.original);
  await f.endOriginalRun();
  expect(f.controller.invalidateMissingReleasedPage!('session', f.identity)).toBe(true);
  expect(f.controller.releasedPages!('session')).toEqual([]);
  await expect(f.controller.prepareRun!('session', 'run-two')).rejects.toThrow(
    'browser_previous_cleanup_unconfirmed',
  );
  expect(f.controller.view('session')?.state).toBe('outcome_unknown');
  expect(f.creates).toBe(1);
});

for (const release of ['close', 'handoff'] as const)
  test(`explicit ${release} fences this Run while a new Run may reacquire the retained page`, async () => {
    const owner = runOwnerFixture();
    let creates = 0;
    const pageTransport = () =>
      transport({
        request: async (command): Promise<Json> => ({
          success: true,
          data:
            command.action === 'snapshot'
              ? {
                  snapshot: '- button "Fresh" [ref=e1]',
                  refs: { e1: { role: 'button', name: 'Fresh' } },
                }
              : {},
        }),
      });
    const fakes = [pageTransport(), pageTransport()];
    for (const fake of fakes)
      Object.assign(fake.native, { sharedPage: true, handoff: async () => {} });
    const controller = createBrowserController({
      runtime: () => owner.host,
      createTransport: () => fakes[creates++]!.native,
      observationMode: async () => 'on-demand',
      captureIntervalMs: 60000,
    });
    const firstHandle = await controller.job.start(
      { browserId: 'first-browser', url: 'https://example.test/' },
      { sessionId: 'session', executionId: 'job', signal: new AbortController().signal },
    );
    cleanups.push(() => controller.job.cancel(firstHandle));
    await controller.command(
      'session',
      controller.view('session')!,
      { action: 'snapshot' },
      new AbortController().signal,
    );
    const released =
      release === 'close'
        ? await controller.close('session', controller.view('session')!)
        : await controller.handoff(
            'session',
            controller.view('session')!,
            new AbortController().signal,
          );
    expect(released.outcome).toBe('succeeded');
    await expect(controller.prepareRun!('session', 'run')).rejects.toThrow(
      'browser_control_released',
    );
    expect(creates).toBe(1);
    if (release === 'close') {
      await controller.job.dispose(firstHandle);
      cleanups.shift();
      await expect(controller.prepareRun!('session', 'run')).rejects.toThrow(
        'browser_control_released',
      );
      owner.executions.set('duplicate-job', {
        ...owner.executions.get('job')!,
        id: 'duplicate-job',
      });
      const duplicate = await controller.job.start(
        { browserId: 'duplicate-browser', url: 'https://example.test/' },
        {
          sessionId: 'session',
          executionId: 'duplicate-job',
          signal: new AbortController().signal,
        },
      );
      const events = controller.job.observe(duplicate)[Symbol.asyncIterator]();
      await events.next();
      expect((await events.next()).value).toMatchObject({
        type: 'terminal',
        result: { outcome: 'failed', content: 'browser_control_released' },
      });
      expect(creates).toBe(1);
      await controller.job.dispose(duplicate);
      await expect(controller.prepareRun!('session', 'run')).rejects.toThrow(
        'browser_control_released',
      );
    }
    owner.run.isActive = false;
    const next = {
      ...owner.run,
      id: 'next-run',
      originCommandId: 'next-command',
      rootWorkCommandId: 'next-command',
      rootWorkSeq: '2',
      isActive: true,
    };
    owner.runs.set(next.id, next);
    const job = {
      ...owner.executions.get('job')!,
      id: 'next-job',
      originCommandId: 'next-command',
      rootWorkCommandId: 'next-command',
      rootWorkSeq: '2',
      parentExecutionId: 'next-open',
      runId: null,
    };
    owner.executions.set(job.id, job);
    owner.executions.set('next-open', {
      ...job,
      id: 'next-open',
      kind: 'tool',
      definitionId: 'browser.open',
      parentExecutionId: null,
      runId: 'next-run',
    });
    await controller.prepareRun!('session', 'next-run');
    const nextHandle = await controller.job.start(
      { browserId: 'next-browser', url: 'https://example.test/' },
      { sessionId: 'session', executionId: 'next-job', signal: new AbortController().signal },
    );
    cleanups.push(() => controller.job.cancel(nextHandle));
    expect(
      (
        await controller.command(
          'session',
          controller.view('session')!,
          { action: 'snapshot' },
          new AbortController().signal,
        )
      ).outcome,
    ).toBe('succeeded');
    expect(creates).toBe(2);
    expect(controller.view('session')).not.toHaveProperty('releasedRunId');
  });
test('human reason appears only after confirmed handoff; lifecycle observers never resume or authorize operations', async () => {
  const f = await started();
  await snapshot(f.controller);
  const pause = barrier<void>();
  let pauses = 0,
    resumes = 0;
  Object.assign(f.fake.native, {
    handoff: () => {
      pauses++;
      return pause.promise;
    },
    resume: async () => {
      resumes++;
    },
  });
  const abort = new AbortController();
  const old = current(f.controller);
  const pending = f.controller.handoff(
    'session-one',
    old,
    abort.signal,
    'Review this form and explicitly continue.',
  );
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(f.controller.view('session-one')?.state).toBe('pausing');
  expect(f.controller.view('session-one')?.humanRequest).toBeUndefined();
  pause.resolve();
  expect((await pending).outcome).toBe('succeeded');
  expect(f.controller.view('session-one')?.humanRequest).toBe(
    'Review this form and explicitly continue.',
  );
  const observed: string[] = [];
  const unwatch = f.controller.watchControl('session-one', current(f.controller), (state) =>
    observed.push(state),
  );
  expect(observed).toEqual(['human']);
  const before = f.fake.requests.length;
  expect(
    (
      await f.controller.command(
        'session-one',
        current(f.controller),
        { action: 'navigate', url: 'https://example.test/forbidden' },
        abort.signal,
      )
    ).outcome,
  ).toBe('failed');
  expect(f.fake.requests).toHaveLength(before);
  expect(resumes).toBe(0);
  expect(pauses).toBe(1);
  expect(
    (await f.controller.resume('session-one', current(f.controller), abort.signal)).outcome,
  ).toBe('succeeded');
  expect(observed).toEqual(['human', 'agent']);
  expect(resumes).toBe(1);
  expect(f.controller.view('session-one')?.humanRequest).toBeUndefined();
  expect(
    (await f.controller.command('session-one', old, { action: 'snapshot' }, abort.signal)).outcome,
  ).toBe('failed');
  unwatch();
  await f.controller.close('session-one', current(f.controller));
  expect(observed).toEqual(['human', 'agent']);
});

test('a model cannot request human continuation without a trusted host, and failed handoff never reports human control', async () => {
  const f = await started();
  await snapshot(f.controller);
  const extension = createBrowserExtension({ controller: f.controller });
  const { context } = toolContext();
  const tool = extension.tools!.find((tool) => tool.id === 'browser.request_human')!;
  expect(extension.tools!.some((tool) => tool.id === 'browser.resume')).toBe(false);
  expect(
    await tool.execute(
      { key: 'human', ...current(f.controller), reason: 'Review this form' },
      context,
    ),
  ).toMatchObject({ outcome: 'failed', content: 'browser_human_continuation_unavailable' });
  expect(f.controller.view('session-one')?.state).toBe('agent');
  Object.assign(f.fake.native, {
    handoff: async () => {
      throw Error('handoff_unconfirmed');
    },
  });
  expect(
    (
      await f.controller.handoff(
        'session-one',
        current(f.controller),
        context.signal,
        'Review this form',
      )
    ).outcome,
  ).toBe('outcome_unknown');
  expect(f.controller.view('session-one')?.state).not.toBe('human');
  expect(f.controller.view('session-one')?.humanRequest).toBeUndefined();
});

test('a confirmed blank release allows independent resources only after the navigation owner ends', async () => {
  const f = await initialNavigationRecoveryFixture({
    receipt: 'blank',
    navigationCause: 'browser_page_navigation_outcome_unknown',
  });
  await f.controller.job.dispose(f.original);
  await expect(f.controller.prepareRun!('session', 'run-two')).rejects.toThrow(
    'browser_previous_cleanup_unconfirmed',
  );
  await f.endOriginalRun();
  expect(f.controller.releasedPages!('session')).toEqual([]);
  expect(f.controller.view('session')?.state).toBe('outcome_unknown');
  await expect(f.controller.prepareRun!('session', 'run')).rejects.toThrow(
    'browser_control_released',
  );
  expect(() => f.controller.releasedPage!('session', f.requestedUrl)).toThrow(
    'browser_page_redirect_unresolved',
  );
  expect(() => f.controller.releasedPage!('session', f.requestedUrl + '#other')).toThrow(
    'browser_page_redirect_unresolved',
  );
  expect(f.controller.releasedPage!('session', 'https://weather.test/')).toBeNull();
  await expect(
    f.controller.job.start(
      { browserId: 'retry', url: f.requestedUrl, newPage: true },
      { sessionId: 'session', executionId: 'job-two', signal: f.signal },
    ),
  ).rejects.toThrow('browser_page_redirect_unresolved');
  expect(f.creates).toBe(1);
  const next = await f.controller.job.start(
    { browserId: 'weather', url: 'https://example.test/forecast' },
    { sessionId: 'session', executionId: 'job-two', signal: f.signal },
  );
  cleanups.push(() => f.controller.job.cancel(next));
  await f.controller.observe!('session', f.controller.view('session')!, f.signal);
  expect(f.second.requests.filter((r) => r.action === 'navigate')).toMatchObject([
    { url: 'https://example.test/forecast' },
  ]);
  expect(f.first.requests.filter((r) => r.action === 'navigate')).toHaveLength(1);
});

test('a blank release cannot override an unexplained transport loss', async () => {
  const f = await initialNavigationRecoveryFixture({ receipt: 'blank' });
  await expect(f.endOriginalRun()).rejects.toThrow('browser_previous_cleanup_unconfirmed');
});
