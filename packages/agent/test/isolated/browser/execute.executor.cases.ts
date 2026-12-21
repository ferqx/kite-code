import { expect, test } from 'bun:test';
import type { Json, ToolResult } from '../../../src/extensions';
import {
  fixture,
  largeSnapshot,
  obj,
  open,
  realOpen,
  realTest,
  startingDecision,
} from './execute.fixture';

export function registerExecutorTests() {
  for (const [count, images, accepted] of [
    [8, 0, true],
    [8, 4, true],
    [12, 0, true],
    [5, 5, false],
  ] as const) {
    realTest(
      `browser_execute observation limits: ${count} pages and ${images} images`,
      async () => {
        const items = Array.from({ length: count }, (_, index) => ({
          url: `https://example.test/${index}`,
          observe: index < images ? 'screenshot' : 'text',
        }));
        const f = await fixture([open], {
          sharedPage: true,
          scripted: true,
          realCodes: [`return await browser.observePages(${JSON.stringify(items)})`],
        });
        try {
          const rows = await f.store.listExecutions('session');
          const batch = rows.find((row) => row.definitionId === 'browser.execute')!;
          expect(batch.status).toBe(accepted ? 'succeeded' : 'failed');
          expect(f.native.filter((c) => obj(c).action === 'navigate')).toHaveLength(
            accepted ? count : 0,
          );
          expect(f.screenshotUrls).toHaveLength(accepted ? images : 0);
        } finally {
          await f.close();
        }
      },
      15000,
    );
  }
  for (const unconfirmedTransportClose of [false, true])
    realTest(
      `a real worker startup navigation losing confirmation reaches the next Model without replacement (unconfirmedStop=${unconfirmedTransportClose})`,
      async () => {
        const code =
          'try { var page = await browser.open("https://example.test/hang"); await page.snapshot(); } catch {} try { await browser.open("https://example.test/replacement"); } catch {}';
        const f = await fixture([async () => null], {
          realCodes: [code],
          deferNavigation: true,
          failNavigation: true,
          unconfirmedTransportClose,
          waitForCompletion: false,
          processConcurrency: 2,
          finalContent:
            'The page binding lost confirmation; I cannot confirm whether navigation completed.',
        });
        try {
          await startingDecision(f);
          expect(f.controller.view('session')?.state).toBe('starting');
          expect(f.model.requests).toHaveLength(1);
          expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(1);
          f.releaseNavigation();
          await f.runtime.waitForCommand('work', { timeoutMs: 6000 });
          const rows = await f.store.listExecutions('session');
          const original = rows.find((row) => row.definitionId === 'browser.session')!;
          const opened = rows.find((row) => row.definitionId === 'browser.open')!;
          const outer = rows.find((row) => row.definitionId === 'browser.execute')!;
          expect(original.status).toBe('outcome_unknown');
          expect(opened.status).toBe('succeeded');
          expect(original.parentExecutionId).toBe(opened.id);
          expect(opened.parentExecutionId).toBe(outer.id);
          const originalResult = JSON.parse(JSON.stringify(original.result)) as Json;
          expect(structuredClone(original.result)).toMatchObject(
            unconfirmedTransportClose
              ? {
                  outcome: 'outcome_unknown',
                  content: 'job_stop_unconfirmed',
                  details: {
                    actualResult: {
                      outcome: 'outcome_unknown',
                      details: { code: 'browser_stop_unconfirmed' },
                    },
                  },
                }
              : {
                  outcome: 'outcome_unknown',
                  content: expect.stringContaining('browser_startup_outcome_unknown'),
                  details: { code: 'browser_startup_outcome_unknown' },
                },
          );
          const result = outer.result as unknown as ToolResult;
          expect(outer.status).toBe('outcome_unknown');
          const diagnosticCode = unconfirmedTransportClose
            ? 'job_stop_unconfirmed'
            : 'browser_startup_outcome_unknown';
          expect(obj(result.details!).code).toBe(diagnosticCode);
          const retained = obj(obj(result.details!).original!).originalJob!;
          expect(obj(retained).executionId).toBe(original.id);
          expect(obj(obj(retained).ref!).executionId).toBe(original.id);
          expect(obj(retained).definitionId).toBe('browser.session');
          expect(obj(retained).definitionVersion).toBe('1');
          expect(obj(retained).result).toEqual(originalResult);
          expect(f.model.requests).toHaveLength(2);
          const delivered = f.model.requests[1]!.messages.find(
            (message) => message.toolCallId === 'batch-0',
          )!;
          expect(structuredClone(delivered)).toMatchObject({
            sourceIds: [outer.id],
            content: expect.stringContaining(result.content),
          });
          if (unconfirmedTransportClose) {
            expect(delivered.content).toContain('did not confirm that automation stopped');
            expect(result.details).toMatchObject({
              diagnostic: { code: 'browser_stop_unconfirmed' },
            });
            expect(delivered.content).not.toContain('browser_startup_outcome_unknown');
          } else {
            expect(delivered.content).toContain(
              'binding the target page or starting its navigation',
            );
            expect(delivered.content).toContain('may have closed');
          }
          expect(delivered.content).toContain('may or may not have completed');
          expect(delivered.content).toContain('Do not replay');
          expect(delivered.content).not.toContain('Diagnostic code:');
          expect(delivered.content).toContain(
            unconfirmedTransportClose ? 'browser_stop_unconfirmed' : diagnosticCode,
          );
          expect(delivered.content).not.toContain('user closed');
          expect(delivered.content).not.toContain('was not executed');
          expect(rows.filter((row) => row.definitionId === 'browser.session')).toHaveLength(1);
          expect(rows.filter((row) => row.definitionId === 'browser.open')).toHaveLength(1);
          expect(rows.filter((row) => row.definitionId === 'browser.snapshot')).toHaveLength(0);
          expect(f.native.filter((value) => obj(value).action === 'navigate')).toEqual([
            expect.objectContaining({ url: 'https://example.test/hang' }),
          ]);
          expect(
            f.native.filter((value) => ['fill', 'click'].includes(String(obj(value).action))),
          ).toHaveLength(0);
          expect(f.owners).toBe(1);
          expect(f.executorCalls).toEqual([code]);
          const interpreter = rows.find((row) => row.definitionId === 'browser.code_session')!;
          expect(interpreter.status).toBe('cancelled');
          expect(interpreter.result).toMatchObject({ outcome: 'cancelled' });
          const deliveredScope = f.model.requests[1]!.messages.find((message) =>
            message.content.includes('only the code environment lifecycle result'),
          )!;
          expect(deliveredScope.content).toContain('only the code environment lifecycle result');
          expect(deliveredScope.content).toContain('does not establish whether the user cancelled');
          expect(deliveredScope.content).toContain('whether any browser action completed');
          expect(deliveredScope.content).toContain('cancelled');
          const selected = await f.store.getModelContext({
            expectedStoreId: (await f.store.getMetadata()).storeId,
            sessionId: 'session',
          });
          expect(
            selected.resultSources.find((source) => source.id === deliveredScope.sourceIds?.[0]),
          ).toMatchObject({ executionId: interpreter.id, result: interpreter.result });
          const saved = await f.store.getExecution(original.id);
          expect(saved?.resultRevision).toBe(original.resultRevision);
          expect(saved?.result).toEqual(originalResult);
          expect(await f.store.getRun(outer.runId!)).toMatchObject({
            status: 'completed',
            isActive: false,
          });
        } finally {
          f.releaseNavigation();
          await f.close();
        }
      },
      15000,
    );

  for (const failure of [
    'stale',
    'parameter',
    'pointer-null',
    'pointer-image',
    'read',
    'denied',
  ] as const)
    realTest(
      `real worker and Runtime preserve the original page after known ${failure} failure`,
      async () => {
        const code =
          failure === 'stale'
            ? 'await page.snapshot(); try { await page.fill(previousRef, "Ada"); } catch {} try { await page.click(previousRef); } catch {}'
            : failure === 'parameter'
              ? 'await page.fill("", "Ada")'
              : failure === 'pointer-null'
                ? 'await page.pointer(null)'
                : failure === 'pointer-image'
                  ? 'await page.pointer({imageRef:null})'
                  : failure === 'read'
                    ? 'await page.screenshot()'
                    : 'await page.fill(previousRef, "Ada")';
        const codes = [
          realOpen,
          code,
          'console.log(retained); await page.snapshot()',
          'await browser.finish({result:true})',
        ];
        const f = await fixture(
          codes.map(() => async () => null),
          { realCodes: codes, failImage: failure === 'read', denyFill: failure === 'denied' },
        );
        try {
          const rows = await f.store.listExecutions('session');
          const batches = rows.filter((row) => row.definitionId === 'browser.execute');
          expect(batches.map((row) => row.status)).toEqual([
            'succeeded',
            'failed',
            'succeeded',
            'succeeded',
          ]);
          expect(f.realBoundaries.slice(0, 3).map((entry) => entry.state)).toEqual([
            'agent',
            'agent',
            'agent',
          ]);
          expect(f.realBoundaries.slice(0, 3).map((entry) => entry.closes)).toEqual([0, 0, 0]);
          expect(
            new Set(
              f.realBoundaries.slice(0, 3).flatMap((entry) => entry.jobs.map((job) => job.id)),
            ).size,
          ).toBe(1);
          expect(
            f.realBoundaries.slice(0, 3).flatMap((entry) => entry.jobs.map((job) => job.status)),
          ).toEqual(['running', 'running', 'running']);
          expect(
            f.native.filter((value) => ['fill', 'click'].includes(String(obj(value).action))),
          ).toHaveLength(0);
          expect((batches[2]!.result as unknown as ToolResult).content).toContain('19');
          const failureFeedback = f.model.requests[2]!.messages.find(
            (entry) => entry.role === 'tool' && entry.toolCallId === batches[1]!.callId,
          );
          expect(failureFeedback).toMatchObject({
            role: 'tool',
            sourceIds: [batches[1]!.id],
          });
          expect(failureFeedback!.content).toStartWith('The operation failed.');
          expect(failureFeedback!.content).toEndWith(
            (batches[1]!.result as unknown as ToolResult).content,
          );
          expect(await f.store.getRun(batches[0]!.runId!)).toMatchObject({ status: 'completed' });
          expect(rows.filter((row) => row.definitionId === 'browser.code_session')).toHaveLength(1);
          expect(f.executorCloses).toBe(1);
        } finally {
          await f.close();
        }
      },
    );

  realTest(
    'real worker and Runtime preserve variables after evaluation, syntax and UTF8 input failures',
    async () => {
      const codes = [
        realOpen,
        'throw new TypeError("recoverable_evaluation")',
        'var incomplete = ;',
        `//${'雪'.repeat(22000)}`,
        'console.log(retained); await page.snapshot()',
        'await browser.finish({result:true})',
      ];
      const f = await fixture(
        codes.map(() => async () => null),
        { realCodes: codes },
      );
      try {
        const rows = await f.store.listExecutions('session');
        const batches = rows.filter((row) => row.definitionId === 'browser.execute');
        expect(batches.map((row) => row.status)).toEqual([
          'succeeded',
          'failed',
          'failed',
          'failed',
          'succeeded',
          'succeeded',
        ]);
        expect(batches[3]!.result).toMatchObject({
          outcome: 'failed',
          details: { code: 'browser_executor_code_limit' },
        });
        expect(f.executorCalls).not.toContain(codes[3]!);
        expect(f.realBoundaries.slice(0, 4).map((entry) => entry.state)).toEqual([
          'agent',
          'agent',
          'agent',
          'agent',
        ]);
        expect(f.realBoundaries.slice(0, 4).map((entry) => entry.closes)).toEqual([0, 0, 0, 0]);
        expect((batches[4]!.result as unknown as ToolResult).content).toContain('19');
        expect(rows.filter((row) => row.definitionId === 'browser.session')).toHaveLength(1);
        expect(rows.filter((row) => row.definitionId === 'browser.code_session')).toHaveLength(1);
        expect(f.executorCloses).toBe(1);
        expect(await f.store.getRun(batches[0]!.runId!)).toMatchObject({ status: 'completed' });
      } finally {
        await f.close();
      }
    },
  );

  realTest('large valid snapshots fit Host and worker frames without ending the page', async () => {
    const codes = [
      'var page = await browser.open("https://example.test/"); var retained = 19;',
      'var observed = await page.snapshot(); ({...observed,snapshot:observed.snapshot.slice(0,1024),elements:observed.elements.slice(0,1),url:Array.from(observed.url).slice(0,512).join("")})',
      'var next = await page.snapshot(); ({retained, page: page.id, truncated: next.truncated})',
      'await browser.finish({result:true})',
    ];
    const f = await fixture(
      codes.map(() => async () => null),
      { realCodes: codes, largeSnapshot: true },
    );
    try {
      const rows = await f.store.listExecutions('session');
      const batches = rows.filter((row) => row.definitionId === 'browser.execute');
      expect(batches.map((row) => row.status)).toEqual([
        'succeeded',
        'succeeded',
        'succeeded',
        'succeeded',
      ]);
      const observation = obj(obj((batches[1]!.result as unknown as ToolResult).details!).value!);
      expect(observation.truncated).toBe(true);
      expect(largeSnapshot.url.startsWith(String(observation.url))).toBe(true);
      expect(String(observation.url).length).toBeLessThan(largeSnapshot.url.length);
      expect(String(observation.url)).toContain('😀');
      expect(Buffer.from(String(observation.url)).toString() === observation.url).toBe(true);
      expect(largeSnapshot.title.startsWith(String(observation.title))).toBe(true);
      expect(String(observation.title).length).toBeLessThan(largeSnapshot.title.length);
      expect(typeof observation.snapshot).toBe('string');
      expect(String(observation.snapshot).length).toBeLessThan(65536);
      expect(largeSnapshot.snapshot.length).toBe(65536);
      const elements = observation.elements as Json[];
      expect(elements.length).toBeGreaterThan(0);
      expect(elements.length).toBeLessThan(20);
      expect(elements.every((element) => /^e[0-9a-f]+-\d+$/.test(String(obj(element).ref)))).toBe(
        true,
      );
      expect(elements.every((element) => obj(element).name === largeSnapshot.name)).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(observation))).toBeLessThanOrEqual(96 * 1024);
      expect(
        Buffer.byteLength(JSON.stringify({ type: 'result', batch: 2, id: 3, value: observation })),
      ).toBeLessThan(131000);
      expect(
        Buffer.byteLength(
          JSON.stringify({ type: 'done', batch: 2, pending: 0, value: observation }),
        ),
      ).toBeLessThan(65536);
      expect(obj(obj((batches[2]!.result as unknown as ToolResult).details!).value!)).toMatchObject(
        {
          retained: 19,
          truncated: true,
        },
      );
      expect(f.realBoundaries.slice(0, 3).map((entry) => entry.state)).toEqual([
        'agent',
        'agent',
        'agent',
      ]);
      expect(f.realBoundaries.slice(0, 3).map((entry) => entry.closes)).toEqual([0, 0, 0]);
      expect(
        new Set(f.realBoundaries.slice(0, 3).flatMap((entry) => entry.jobs.map((job) => job.id)))
          .size,
      ).toBe(1);
      expect(
        f.native.filter((command) =>
          ['fill', 'click', 'scroll'].includes(String(obj(command).action)),
        ),
      ).toHaveLength(0);
      expect(f.native.filter((command) => obj(command).action === 'navigate')).toHaveLength(1);
      // Navigation, two explicit observations and the release guard.
      expect(f.native.filter((command) => obj(command).action === 'snapshot')).toHaveLength(4);
      expect(rows.filter((row) => row.definitionId === 'browser.code_session')).toHaveLength(1);
      expect(rows.filter((row) => row.definitionId === 'browser.session')).toHaveLength(1);
      expect(f.executorCloses).toBe(1);
      expect(f.transportCloses).toBe(1);
      expect(await f.store.getRun(batches[0]!.runId!)).toMatchObject({ status: 'completed' });
    } finally {
      await f.close();
    }
  });

  realTest(
    'real worker unknown remains original unknown and stops all dependent calls',
    async () => {
      const codes = [
        realOpen,
        'try { await page.fill(previousRef, "Ada"); } catch {} try { await page.snapshot(); } catch {}',
      ];
      const f = await fixture(
        codes.map(() => async () => null),
        { realCodes: codes, unknownFill: true },
      );
      try {
        const rows = await f.store.listExecutions('session');
        const affected = rows.filter((row) => row.definitionId === 'browser.execute')[1]!;
        const source = rows.find(
          (row) => row.parentExecutionId === affected.id && row.definitionId === 'browser.fill',
        )!;
        expect(source.status).toBe('outcome_unknown');
        expect(affected.status).toBe('outcome_unknown');
        expect(
          rows
            .filter((row) => row.parentExecutionId === affected.id)
            .map((row) => row.definitionId),
        ).toEqual(['browser.fill']);
        expect(f.native.filter((value) => obj(value).action === 'fill')).toHaveLength(1);
        expect(f.executorCloses).toBe(1);
        expect(await f.store.getRun(affected.runId!)).toMatchObject({ status: 'completed' });
      } finally {
        await f.close();
      }
    },
  );

  for (const unknown of [false, true])
    realTest(
      `batch failure preserves prior output and exact operations for the next Model: unknown=${unknown}`,
      async () => {
        const originalOutput = '原始输出🪁 {"job":"客户单","metadata":{"dispatch":"业务值"}}';
        const codes = [
          realOpen,
          unknown
            ? `console.log("BEFORE_UNKNOWN"); console.log(${JSON.stringify(originalOutput)}); await page.fill(previousRef, "Ada"); console.log("AFTER_UNKNOWN_MUST_NOT_RUN");`
            : `await page.fill(previousRef, "Ada"); console.log("COMPLETED_FILL"); console.log(${JSON.stringify(originalOutput)}); throw TypeError("fixture_evaluation_failure");`,
        ];
        const f = await fixture(
          codes.map(() => async () => null),
          {
            realCodes: codes,
            unknownFill: unknown,
          },
        );
        try {
          const rows = await f.store.listExecutions('session');
          const batch = rows.filter((row) => row.definitionId === 'browser.execute')[1]!;
          const child = rows.find(
            (row) => row.parentExecutionId === batch.id && row.definitionId === 'browser.fill',
          )!;
          expect(batch.status).toBe(unknown ? 'outcome_unknown' : 'failed');
          expect(child.status).toBe(unknown ? 'outcome_unknown' : 'succeeded');
          const result = batch.result as unknown as ToolResult;
          expect(result.content).toContain(unknown ? 'BEFORE_UNKNOWN' : 'COMPLETED_FILL');
          expect(result.content).not.toContain('AFTER_UNKNOWN_MUST_NOT_RUN');
          expect(obj(result.details!).operations).toContainEqual(
            expect.objectContaining({ executionId: child.id, definitionId: 'browser.fill' }),
          );
          expect(JSON.parse(result.content).operations).toContainEqual([
            child.definitionId,
            child.status,
          ]);
          expect(result.content).not.toContain(child.id);
          const delivered = [...f.model.requests.at(-1)!.messages]
            .reverse()
            .find((m) => m.role === 'tool')!;
          expect(delivered.content).toContain(result.content);
          expect(delivered.content).toContain(unknown ? 'result remains unknown' : 'evaluation');
          expect(JSON.parse(result.content).output).toContain(originalOutput);
          expect(delivered.content).not.toContain('Browser batch observations');
          expect(delivered.content).not.toContain(child.id);
          expect(delivered.toolCallId).toBe('batch-1');
          expect(delivered.sourceIds).toEqual([batch.id]);
          if (!unknown)
            expect(delivered.content).toContain('TypeError: fixture_evaluation_failure');
          expect(f.native.filter((value) => obj(value).action === 'fill')).toHaveLength(1);
        } finally {
          await f.close();
        }
      },
      15000,
    );

  test('an arbitrary executor exception cannot manufacture partial output or leak its private message', async () => {
    const secret = 'PRIVATE_EXECUTOR_EXCEPTION_BODY';
    const f = await fixture([
      open,
      async () => {
        throw Object.assign(new Error(secret), { name: 'BrowserExecutorFailure', output: secret });
      },
    ]);
    try {
      const rows = await f.store.listExecutions('session');
      const batch = rows.filter((row) => row.definitionId === 'browser.execute')[1]!;
      expect(batch.status).toBe('failed');
      expect(JSON.stringify(batch.result)).not.toContain(secret);
      const delivered = [...f.model.requests.at(-1)!.messages]
        .reverse()
        .find((m) => m.role === 'tool')!;
      expect(delivered.content).toContain('browser code could not complete');
      expect(delivered.content).toContain('browser_execution_failed');
      expect(delivered.content).not.toContain(secret);
    } finally {
      await f.close();
    }
  });

  realTest(
    'real worker explicit observation failure keeps the opened page until normal final',
    async () => {
      const codes = [
        'var page = await browser.open("https://example.test/")',
        'await page.snapshot()',
      ];
      const f = await fixture(
        codes.map(() => async () => null),
        { realCodes: codes, failSnapshot: true },
      );
      try {
        const rows = await f.store.listExecutions('session');
        expect(
          rows.filter((row) => row.definitionId === 'browser.execute').map((row) => row.status),
        ).toEqual(['failed', 'failed']);
        expect(f.realBoundaries.map((entry) => entry.state)).toEqual(['agent', 'agent']);
        expect(f.realBoundaries.map((entry) => entry.closes)).toEqual([0, 0]);
        const until = Date.now() + 2000;
        while (f.runtime.getLifecycleState().busy && Date.now() < until) await Bun.sleep(20);
        expect(
          (await f.store.listExecutions('session'))
            .filter((row) => row.definitionId === 'browser.session')
            .map((row) => row.status),
        ).toEqual(['cancelled']);
        expect(f.executorCloses).toBe(1);
        expect(f.transportCloses).toBe(1);
      } finally {
        await f.close();
      }
    },
  );

  realTest(
    'a real worker timeout replaces only the VM and the next Model observes the same page',
    async () => {
      const timeoutCode = 'while (true) {}';
      const codes = [
        realOpen,
        timeoutCode,
        'var available = await browser.pages(); var page = browser.page(available[0].id); var observed = await page.snapshot(); ({page: page.id, observed: observed.snapshot})',
      ];
      const f = await fixture(
        codes.map(() => async () => null),
        { realCodes: codes, timeoutCode, processConcurrency: 2 },
      );
      try {
        const rows = await f.store.listExecutions('session');
        const batches = rows.filter((row) => row.definitionId === 'browser.execute');
        expect(batches.map((row) => row.status)).toEqual(['succeeded', 'failed', 'succeeded']);
        expect(obj((batches[1]!.result as unknown as ToolResult).details!).code).toBe(
          'browser_executor_timeout',
        );
        const failureFeedback = f.model.requests[2]!.messages.find(
          (message) => message.toolCallId === 'batch-1',
        );
        expect(failureFeedback).toMatchObject({
          role: 'tool',
          sourceIds: [batches[1]!.id],
        });
        expect(failureFeedback!.content).toStartWith('The operation failed.');
        expect(failureFeedback!.content).toEndWith(
          (batches[1]!.result as unknown as ToolResult).content,
        );
        expect(rows.filter((row) => row.definitionId === 'browser.code_session')).toHaveLength(2);
        expect(rows.filter((row) => row.definitionId === 'browser.session')).toHaveLength(1);
        expect(f.realBoundaries.map((entry) => entry.state)).toEqual(['agent', 'agent']);
        expect(f.realBoundaries.map((entry) => entry.closes)).toEqual([0, 0]);
        expect(
          new Set(f.realBoundaries.flatMap((entry) => entry.jobs.map((job) => job.id))).size,
        ).toBe(1);
        expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(1);
        expect(
          f.native.filter((value) => ['fill', 'click'].includes(String(obj(value).action))),
        ).toHaveLength(0);
        expect(await f.store.getRun(batches[0]!.runId!)).toMatchObject({
          status: 'completed',
          isActive: false,
        });
        const until = Date.now() + 2000;
        while (f.runtime.getLifecycleState().busy && Date.now() < until) await Bun.sleep(20);
        expect(f.executorCloses).toBe(2);
        expect(f.transportCloses).toBe(1);
        expect(f.runtime.getLifecycleState()).toMatchObject({ busy: false, reasons: [] });
      } finally {
        await f.close();
      }
    },
    15000,
  );

  for (const failure of ['read', 'code'] as const)
    realTest(
      `after a reported ${failure} failure a new message discovers released metadata before explicitly rebinding the same Main page`,
      async () => {
        const codes = [
          'var page = await browser.open("https://example.test/"); var observed = await page.snapshot(); await page.click(observed.elements[0].ref); var verified = await page.snapshot(); ({page: page.id, ref: verified.elements[0].ref})',
          failure === 'read'
            ? 'await page.screenshot()'
            : 'throw new TypeError("first_run_code_failure")',
          'var known = await browser.pages(); var candidate = browser.page(known[0].id); ({known, candidateId: candidate.id})',
          'var page = candidate; var observed = await page.snapshot(); ({page: page.id, ref: observed.elements[0].ref, text: observed.snapshot})',
          'replaced after the first Run reveals its opaque page id',
          'replaced after the first Run reveals its opaque ref',
          'var fresh = await page.snapshot(); await page.fill(fresh.elements[0].ref, "second-run"); await page.snapshot()',
        ];
        const f = await fixture(
          codes.map(() => async () => null),
          {
            realCodes: codes,
            followupFrom: 2,
            sharedPage: true,
            processConcurrency: 2,
            failImage: failure === 'read',
            finalContent: 'The result is reported and this task is finished.',
          },
        );
        try {
          const firstRows = await f.store.listExecutions('session');
          const firstBatches = firstRows.filter((row) => row.definitionId === 'browser.execute');
          expect(firstBatches.map((row) => row.status)).toEqual(['succeeded', 'failed']);
          const firstRun = await f.store.getRun(firstBatches[0]!.runId!);
          expect(firstRun).toMatchObject({ status: 'completed', isActive: false });
          const old = obj(obj((firstBatches[0]!.result as unknown as ToolResult).details!).value!);
          const failureFeedback = f.model.requests[2]!.messages.find(
            (message) => message.toolCallId === 'batch-1',
          );
          expect(failureFeedback).toMatchObject({
            role: 'tool',
            sourceIds: [firstBatches[1]!.id],
          });
          expect(failureFeedback!.content).toStartWith('The operation failed.');
          expect(failureFeedback!.content).toEndWith(
            (firstBatches[1]!.result as unknown as ToolResult).content,
          );
          expect(f.model.requests).toHaveLength(3);
          expect(f.mainPage.clicks).toBe(1);
          expect(JSON.stringify(f.model.requests)).not.toContain(f.mainIdentity.pageId);
          expect(JSON.stringify(f.model.requests)).not.toContain(f.mainIdentity.incarnation);
          f.mainPage.value = 'manual-user-edit';
          f.setCode(4, `await browser.page(${JSON.stringify(old.page)}).snapshot()`);
          f.setCode(5, `await page.fill(${JSON.stringify(old.ref)}, "forbidden-old-ref")`);
          // No close/dispose/stop or idle wait between user messages. pages() must
          // describe the released last-known target without acquiring a new lease.
          await f.startNewRun();
          await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
          expect(JSON.stringify(f.model.requests)).not.toContain(f.mainIdentity.pageId);
          expect(JSON.stringify(f.model.requests)).not.toContain(f.mainIdentity.incarnation);
          const rows = await f.store.listExecutions('session');
          const batches = rows.filter((row) => row.definitionId === 'browser.execute');
          expect(batches.map((row) => row.status)).toEqual([
            'succeeded',
            'failed',
            'succeeded',
            'succeeded',
            'failed',
            'failed',
            'succeeded',
          ]);
          const secondRun = await f.store.getRun(batches[2]!.runId!);
          expect(secondRun).toMatchObject({ status: 'completed', isActive: false });
          expect(secondRun!.id).not.toBe(firstRun!.id);
          expect(secondRun!.originCommandId).toBe('next-work');
          const listed = obj(obj((batches[2]!.result as unknown as ToolResult).details!).value!);
          const known = listed.known as Json[];
          expect(known).toHaveLength(1);
          expect(known[0]).toMatchObject({
            state: 'released',
            bindingRequired: true,
            lastKnown: true,
            url: 'https://example.test/',
            title: 'Local form',
          });
          expect(Object.keys(obj(known[0]!)).sort()).toEqual([
            'bindingRequired',
            'canReattach',
            'id',
            'lastKnown',
            'requiresObservation',
            'state',
            'title',
            'url',
            'urlUsage',
          ]);
          expect(String(obj(known[0]!).urlUsage)).toContain('Previous URL');
          expect(listed.candidateId).toBe(obj(known[0]!).id);
          expect(listed.candidateId).not.toBe(old.page);
          expect(f.realBoundaries[2]).toMatchObject({ state: 'closed', closes: 1 });
          expect(f.realBoundaries[2]!.jobs).toHaveLength(1);
          expect(f.realBoundaries[2]!.jobs[0]!.status).toBe('cancelled');
          expect(
            rows.filter((row) => row.kind === 'tool' && row.parentExecutionId === batches[2]!.id),
          ).toEqual([]);
          expect(
            f.model.requests[4]!.messages.find((message) => message.toolCallId === 'batch-2'),
          ).toMatchObject({ sourceIds: [batches[2]!.id] });
          expect(
            f.model.requests[4]!.messages.find((message) => message.toolCallId === 'batch-2')!
              .content,
          ).toContain('"bindingRequired":true');
          expect(JSON.stringify(f.model.requests[3]!.tools)).toContain('browser.tabs.list()');
          const fresh = obj(obj((batches[3]!.result as unknown as ToolResult).details!).value!);
          expect(fresh.page).not.toBe(old.page);
          expect(fresh.ref).not.toBe(old.ref);
          expect(fresh.text).toContain('manual-user-edit');
          expect(fresh.text).toContain('Clicks: 1');
          expect(obj((batches[4]!.result as unknown as ToolResult).details!).code).toBe(
            'browser_tab_stale',
          );
          expect(obj((batches[5]!.result as unknown as ToolResult).details!).code).toBe(
            'browser_stale_element',
          );
          expect(
            rows.filter((row) =>
              [batches[4]!.id, batches[5]!.id].includes(row.parentExecutionId ?? ''),
            ),
          ).toEqual([]);
          expect(f.native.filter((value) => obj(value).action === 'fill')).toEqual([
            { action: 'fill', selector: '@e1', value: 'second-run' },
          ]);
          expect(f.native.filter((value) => obj(value).action === 'click')).toEqual([
            { action: 'click', selector: '@e1' },
          ]);
          expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(1);
          expect(f.mainPage.clicks).toBe(1);
          expect(new Set(f.nativePages)).toEqual(new Set(['retained-main-page']));
          expect(f.owners).toBe(2);
          const browserJobs = rows.filter((row) => row.definitionId === 'browser.session');
          expect(browserJobs).toHaveLength(2);
          expect(browserJobs.map((row) => row.rootWorkCommandId)).toEqual(['work', 'next-work']);
          expect(browserJobs[1]!.id).not.toBe(browserJobs[0]!.id);
          expect(browserJobs[1]!.rootWorkSeq).not.toBe(browserJobs[0]!.rootWorkSeq);
          const humanRecords = await f.store.listExtensionRecords({
            extensionId: 'builtin.browser',
            sessionId: 'session',
            afterKey: 'human/',
            limit: 100,
          });
          expect(humanRecords.filter((record) => record.key.startsWith('human/'))).toEqual([]);
          expect(
            rows.filter((row) =>
              [
                'browser.close',
                'browser.request_human',
                'browser.human_wait',
                'builtin.browser/browser.respond_human',
              ].includes(row.definitionId),
            ),
          ).toEqual([]);
          expect(
            (
              await f.runtime.listInteractions({
                expectedStoreId: (await f.store.getMetadata()).storeId,
                sessionId: 'session',
              })
            ).interactions,
          ).toEqual([]);
          expect(f.model.requests).toHaveLength(9);
          expect(
            (await f.store.listMessages('session')).filter((message) => message.role === 'user'),
          ).toHaveLength(2);
          expect(f.mainPage.value).toBe('second-run');
          expect(f.controller.releasedPage!('another-session')).toBeNull();
          const until = Date.now() + 2000;
          while (f.runtime.getLifecycleState().busy && Date.now() < until) await Bun.sleep(20);
          expect(f.transportCloses).toBe(2);
          expect(f.executorCloses).toBe(2);
          expect(f.runtime.getLifecycleState()).toMatchObject({ busy: false, reasons: [] });
        } finally {
          await f.close();
        }
      },
      20000,
    );
}
