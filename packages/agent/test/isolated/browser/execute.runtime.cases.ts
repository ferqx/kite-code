import { expect, test } from 'bun:test';
import Ajv from 'ajv';
import type { Json, ToolResult } from '../../../src/extensions';
import type { BrowserController } from '../../../src/tools/browser';
import { createBrowserExecution } from '../../../src/tools/browser/execute';
import {
  fill,
  fixture,
  obj,
  open,
  type Program,
  pageCall,
  png,
  startingDecision,
} from './execute.fixture';

export function registerRuntimeTests() {
  test('a short wait expiry returns pending once without replaying navigation or reading again', async () => {
    const f = await fixture([open, open], {
      processConcurrency: 1,
      expireWait: true,
      callNames: ['browser_navigate', 'browser_wait'],
      callInputs: [{ url: 'https://example.test/' }, { text: 'ready', timeout_ms: 75 }],
    });
    try {
      const rows = await f.store.listExecutions('session');
      const wait = rows.find((r) => r.definitionId === 'browser.structured.wait')!;
      expect(wait.status).toBe('succeeded');
      expect(JSON.parse((wait.result as { content: string }).content)).toEqual({
        state: 'pending',
        matched: false,
        replayAllowed: false,
      });
      expect(f.native.filter((c) => obj(c).action === 'wait')).toEqual([
        { action: 'wait', text: 'ready', timeout: 75 },
      ]);
      expect(f.native.filter((c) => obj(c).action === 'navigate')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('original code-only internal browser inputs remain valid without a public purpose description', () => {
    const { tools } = createBrowserExecution({
      controller: {} as BrowserController,
      createExecutor() {
        throw Error('schema_validation_must_not_dispatch');
      },
    });
    const validate = new Ajv({ strict: false }).compile(
      tools.find((tool) => tool.id === 'browser.execute')!.inputSchema,
    );
    expect(validate({ code: '0' })).toBe(true);
    expect(validate({ code: '0', description: '读取北京天气' })).toBe(true);
    expect(validate({ code: '0', description: '读'.repeat(11) })).toBe(true);
  });

  test.each([
    '读取北京天气',
    '读'.repeat(10),
    '🙂'.repeat(10),
    undefined,
    '',
    '   ',
    '读'.repeat(100),
    '🙂'.repeat(100),
  ])('optional browser purpose is preserved and kept out of the interpreter: %s', async (description) => {
    const f = await fixture(
      [
        async (batch) => {
          expect(batch.code).toBe('0');
          expect(Object.hasOwn(batch, 'description')).toBe(false);
          return null;
        },
      ],
      { callInputs: [{ code: '0', ...(description === undefined ? {} : { description }) }] },
    );
    try {
      const tool = f.model.requests[0]!.tools.find((tool) => tool.id === 'browser_execute')!;
      expect(tool.inputSchema).toMatchObject({
        required: ['code'],
        properties: { description: { type: 'string' } },
      });
      expect(f.executorCalls).toEqual(['0']);
      const saved = (await f.store.listExecutions('session')).find(
        (entry) => entry.definitionId === 'browser.execute',
      )!;
      expect(saved.input).toEqual({
        code: '0',
        ...(description === undefined ? {} : { description }),
      });
      const call = f.model.requests[1]!.messages.flatMap((message) => message.toolCalls ?? []).find(
        (call) => call.name === 'browser_execute',
      )!;
      expect(JSON.parse(call.arguments)).toEqual({
        code: '0',
        ...(description === undefined ? {} : { description }),
      });
    } finally {
      await f.close();
    }
  });

  test.each(
    [1, true, {}, []].map((description) => ({ description })),
  )('non-string browser purpose fails before interpreter dispatch: %s', async ({ description }) => {
    const f = await fixture([async () => null], {
      callInputs: [{ code: '0', ...(description === undefined ? {} : { description }) }],
    });
    try {
      expect(f.executorCalls).toEqual([]);
      expect(f.states).toEqual([]);
      expect(
        f.model.requests[1]!.messages.some(
          (message) =>
            message.role === 'tool' &&
            message.content.includes('arguments do not match the tool schema'),
        ),
      ).toBe(true);
    } finally {
      await f.close();
    }
  });

  for (const ending of ['completed', 'cancelled', 'unknown'] as const)
    test(`capacity two serializes two Sessions' environments and preserves ${ending} admission`, async () => {
      let release!: () => void;
      const opening = new Promise<void>((resolve) => {
        release = resolve;
      });
      const program: Program = async (batch, state) => {
        await opening;
        await open(batch, state);
        await pageCall(batch, state, 'close');
        return null;
      };
      const f = await fixture([program, program], {
        processConcurrency: 2,
        waitForCompletion: false,
        additionalSession: true,
        unconfirmedExecutorClose: ending === 'unknown',
      });
      const until = async (predicate: () => Promise<boolean> | boolean) => {
        const deadline = Date.now() + 2500;
        while (!(await predicate())) {
          if (Date.now() > deadline) throw Error('browser environment admission deadline');
          await Bun.sleep(10);
        }
      };
      try {
        await until(() => f.executorCalls.length === 1);
        await until(async () =>
          (await f.store.listExecutions('second')).some(
            (row) => row.definitionId === 'browser.execute' && row.status === 'dispatching',
          ),
        );
        expect(f.states).toHaveLength(1);
        expect(
          (await f.store.listExecutions('second')).filter((row) => row.kind === 'job'),
        ).toEqual([]);
        if (ending === 'cancelled') {
          await f.runtime.cancelCommand({
            expectedStoreId: (await f.store.getMetadata()).storeId,
            subjectId: 'owner',
            sessionId: 'second',
            commandId: 'cancel-second',
            targetCommandId: 'second-work',
          });
          await f.runtime.waitForCommand('second-work');
        }
        release();
        await f.runtime.waitForCommand('work', { timeoutMs: 4000 });
        if (ending === 'completed') {
          await f.runtime.waitForCommand('second-work', { timeoutMs: 4000 });
          expect(f.executorCalls).toHaveLength(2);
          expect(f.owners).toBe(2);
          for (const sessionId of ['session', 'second'])
            expect((await f.store.getView(sessionId)).runs[0]!.status).toBe('completed');
        } else {
          if (ending === 'unknown') {
            await until(async () =>
              (await f.store.listExecutions('session')).some(
                (row) =>
                  row.definitionId === 'browser.code_session' && row.status === 'outcome_unknown',
              ),
            );
            await f.runtime.waitForCommand('second-work', { timeoutMs: 4000 });
            const blocked = (await f.store.listExecutions('second')).find(
              (row) => row.definitionId === 'browser.execute',
            );
            expect(blocked?.status).toBe('failed');
            expect(blocked?.result).toMatchObject({
              details: { code: 'browser_admission_exhausted' },
            });
          }
          await Bun.sleep(30);
          expect(f.executorCalls).toHaveLength(1);
          expect(
            (await f.store.listExecutions('second')).filter((row) => row.kind === 'job'),
          ).toEqual([]);
          if (ending === 'cancelled')
            expect((await f.store.getView('second')).runs[0]!.status).toBe('cancelled');
        }
      } finally {
        release();
        await f.close();
      }
    });

  test('ended Browser Job business unknown preserves both original results without retaining a closed environment ticket', async () => {
    const f = await fixture([open, open], {
      processConcurrency: 2,
      additionalSession: true,
      waitForCompletion: false,
      earlyBrowserOutcome: 'outcome_unknown',
    });
    try {
      await f.runtime.waitForCommand('work', { timeoutMs: 4000 });
      await f.runtime.waitForCommand('second-work', { timeoutMs: 4000 });
      expect(f.states).toHaveLength(2);
      expect(f.executorCloses).toBe(2);
      expect(f.owners).toBe(0);
      for (const sessionId of ['session', 'second']) {
        const rows = await f.store.listExecutions(sessionId);
        expect(rows.find((row) => row.definitionId === 'browser.execute')).toMatchObject({
          status: 'outcome_unknown',
        });
        expect(rows.find((row) => row.definitionId === 'browser.session')).toMatchObject({
          status: 'outcome_unknown',
          result: { content: 'original_outcome_unknown_before_controller' },
        });
        expect((await f.store.getView(sessionId)).runs[0]!.status).toBe('completed');
      }
    } finally {
      await f.close();
    }
  });

  test('a failed formal observation preserves its exact read error and never becomes a website-effect unknown', async () => {
    const f = await fixture(
      [
        open,
        async (batch, state) => {
          try {
            await pageCall(batch, state, 'screenshot');
          } catch {}
          try {
            await pageCall(batch, state, 'fill', [state.ref!, 'forbidden']);
          } catch {}
          return null;
        },
      ],
      { failImage: true },
    );
    try {
      const executions = await f.store.listExecutions('session');
      const image = executions.find((entry) => entry.definitionId === 'browser.image')!;
      const batch = executions.find((entry) => entry.id === image.parentExecutionId)!;
      expect(image.status).toBe('failed');
      expect((image.result as unknown as ToolResult).content).toBe('desktop_browser_read_stale');
      expect(batch.status).toBe('failed');
      expect(obj((batch.result as unknown as ToolResult).details!).code).toBe(
        'desktop_browser_read_stale',
      );
      expect(f.native.filter((value) => obj(value).action === 'fill')).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test('a normally completed Run closes its code Job without opening a page or relying on configuration disposal', async () => {
    const f = await fixture([async () => ({ complete: true })]);
    try {
      const until = Date.now() + 2000;
      while (f.runtime.getLifecycleState().busy && Date.now() < until) await Bun.sleep(20);
      const executions = await f.store.listExecutions('session');
      const batch = executions.find((entry) => entry.definitionId === 'browser.execute')!;
      const job = executions.find((entry) => entry.definitionId === 'browser.code_session')!;
      expect((await f.store.getRun(batch.runId!))?.status).toBe('completed');
      expect(batch.status).toBe('succeeded');
      expect(job.parentExecutionId).toBe(batch.id);
      expect(job.status).toBe('cancelled');
      expect(f.executorCloses).toBe(1);
      expect(f.owners).toBe(0);
      expect(f.transportCloses).toBe(0);
      expect(f.runtime.getLifecycleState()).toMatchObject({ busy: false, reasons: [] });
    } finally {
      await f.close();
    }
  });

  test('normal Run completion releases its exact browser lease when the model omits page.close', async () => {
    const f = await fixture([open]);
    try {
      const until = Date.now() + 2000;
      while (f.runtime.getLifecycleState().busy && Date.now() < until) await Bun.sleep(20);
      const executions = await f.store.listExecutions('session');
      const batch = executions.find((entry) => entry.definitionId === 'browser.execute')!;
      expect((await f.store.getRun(batch.runId!))?.status).toBe('completed');
      expect(
        executions.find((entry) => entry.definitionId === 'browser.code_session')?.status,
      ).toBe('cancelled');
      expect(executions.find((entry) => entry.definitionId === 'browser.session')?.status).toBe(
        'cancelled',
      );
      expect(executions.some((entry) => entry.definitionId === 'browser.close')).toBe(false);
      expect(f.controller.view('session')?.state).toBe('closed');
      expect(f.executorCloses).toBe(1);
      expect(f.transportCloses).toBe(1);
      expect(f.runtime.getLifecycleState()).toMatchObject({ busy: false, reasons: [] });
    } finally {
      await f.close();
    }
  });

  test('parallel model calls in one Run queue against one environment and preserve dependent page state', async () => {
    const f = await fixture(
      [
        async (batch, state) => {
          const result = await open(batch, state);
          await Bun.sleep(50);
          return result;
        },
        fill,
      ],
      { parallel: true },
    );
    try {
      const until = Date.now() + 2000;
      while (f.runtime.getLifecycleState().busy && Date.now() < until) await Bun.sleep(20);
      const executions = await f.store.listExecutions('session');
      const batches = executions.filter((entry) => entry.definitionId === 'browser.execute');
      expect(f.states).toHaveLength(1);
      expect(f.executorCalls).toEqual(['0', '1']);
      expect(batches.map((entry) => entry.status)).toEqual(['succeeded', 'succeeded']);
      expect(
        executions.filter((entry) => entry.definitionId === 'browser.code_session'),
      ).toHaveLength(1);
      expect(f.native.filter((value) => obj(value).action === 'fill')).toHaveLength(1);
      expect(f.executorCloses).toBe(1);
      expect(f.transportCloses).toBe(1);
      expect(f.runtime.getLifecycleState()).toMatchObject({ busy: false, reasons: [] });
    } finally {
      await f.close();
    }
  });

  test('open returns without a hidden snapshot; an explicit failed read keeps the page until the Run ends', async () => {
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const finalEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const f = await fixture(
      [
        async (batch, state) => {
          state.page = await batch.call('open', { url: 'https://example.test/' });
          return state.page;
        },
        async (batch, state) => pageCall(batch, state, 'snapshot'),
      ],
      {
        failSnapshot: true,
        waitForCompletion: false,
        async beforeFinal() {
          entered();
          await gate;
        },
      },
    );
    try {
      await finalEntered;
      const beforeFinal = await f.store.listExecutions('session');
      expect(
        beforeFinal
          .filter((entry) => entry.definitionId === 'browser.execute')
          .map((entry) => entry.status),
      ).toEqual(['succeeded', 'failed']);
      const first = beforeFinal.find((entry) => entry.definitionId === 'browser.execute')!;
      expect(
        beforeFinal
          .filter((entry) => entry.kind === 'tool' && entry.parentExecutionId === first.id)
          .map((entry) => entry.definitionId),
      ).toEqual(['browser.open']);
      expect(beforeFinal.find((entry) => entry.definitionId === 'browser.open')?.status).toBe(
        'succeeded',
      );
      expect(beforeFinal.find((entry) => entry.definitionId === 'browser.snapshot')?.status).toBe(
        'failed',
      );
      expect(f.native.filter((value) => obj(value).action === 'snapshot')).toHaveLength(1);
      expect(beforeFinal.find((entry) => entry.definitionId === 'browser.session')?.status).toBe(
        'running',
      );
      expect(f.controller.view('session')?.state).toBe('agent');
      expect(f.transportCloses).toBe(0);
      release();
      await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
      const until = Date.now() + 2000;
      while (f.runtime.getLifecycleState().busy && Date.now() < until) await Bun.sleep(20);
      expect(
        (await f.store.listExecutions('session')).find(
          (entry) => entry.definitionId === 'browser.session',
        )?.status,
      ).toBe('cancelled');
      expect(f.controller.view('session')?.state).toBe('closed');
      expect(f.transportCloses).toBe(1);
      expect(f.runtime.getLifecycleState()).toMatchObject({ busy: false, reasons: [] });
    } finally {
      release();
      await f.close();
    }
  });

  test('an ordinary executor TypeError closes only its VM and the next Model continues on the same live page', async () => {
    const f = await fixture(
      [
        open,
        async () => {
          throw new TypeError('fixture_vm_type_error');
        },
        async (batch, state) => {
          const pages = (await batch.call('pages', {})) as Json[];
          state.page = obj(pages[0]!).id!;
          const observed = obj(await pageCall(batch, state, 'snapshot'));
          state.ref = obj((observed.elements as Json[])[0]!).ref!;
          await pageCall(batch, state, 'fill', [state.ref!, 'continued']);
          return observed;
        },
      ],
      { processConcurrency: 2 },
    );
    try {
      const rows = await f.store.listExecutions('session');
      const batches = rows.filter((row) => row.definitionId === 'browser.execute');
      expect(batches.map((row) => row.status)).toEqual(['succeeded', 'failed', 'succeeded']);
      expect((batches[1]!.result as unknown as ToolResult).details).toMatchObject({
        code: 'browser_execution_failed',
      });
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
      expect(f.states).toHaveLength(2);
      expect(f.states[1]!.page).not.toBe(f.states[0]!.page);
      expect(rows.filter((row) => row.definitionId === 'browser.session')).toHaveLength(1);
      expect(f.owners).toBe(1);
      expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(1);
      expect(f.native.filter((value) => obj(value).action === 'fill')).toEqual([
        { action: 'fill', selector: '@e1', value: 'continued' },
      ]);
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
  });

  test('process capacity one returns exact unavailable before either Job and the Loop explains normally', async () => {
    const explanation = 'The browser requires two process slots, so it was not started.';
    const f = await fixture([open], { processConcurrency: 1, finalContent: explanation });
    try {
      const executions = await f.store.listExecutions('session');
      const tool = executions.find((entry) => entry.definitionId === 'browser.execute')!;
      expect(tool).toMatchObject({
        status: 'failed',
        result: { outcome: 'failed', details: { code: 'browser_resource_capacity_unavailable' } },
      });
      expect(executions.filter((entry) => entry.kind === 'job')).toEqual([]);
      expect(f.authorizations).not.toContain('browser.code_session');
      expect(f.authorizations).not.toContain('browser.session');
      expect(f.states).toEqual([]);
      expect(f.executorCalls).toEqual([]);
      expect(f.owners).toBe(0);
      expect(f.native).toEqual([]);
      expect(f.model.requests).toHaveLength(2);
      expect(f.model.requests[1]!.messages.find((entry) => entry.role === 'tool')).toMatchObject({
        toolCallId: tool.callId,
        sourceIds: [tool.id],
        content: expect.stringContaining('requires more execution capacity'),
      });
      expect(await f.store.getRun(tool.runId!)).toMatchObject({ status: 'completed' });
      expect(
        (await f.store.listMessages('session')).some(
          (entry) => entry.role === 'assistant' && entry.content === explanation,
        ),
      ).toBe(true);
    } finally {
      await f.close();
    }
  });

  test('structured navigation and observation share one page Job with one process slot', async () => {
    const f = await fixture([open, open], {
      processConcurrency: 1,
      callNames: ['browser_navigate', 'browser_snapshot'],
      callInputs: [{ url: 'https://example.test/' }, {}],
    });
    try {
      const until = Date.now() + 2000;
      while (f.runtime.getLifecycleState().busy && Date.now() < until) await Bun.sleep(20);
      const executions = await f.store.listExecutions('session');
      for (const id of ['browser.structured.navigate', 'browser.structured.snapshot']) {
        const tool = executions.find((entry) => entry.definitionId === id);
        expect(tool).toMatchObject({ status: 'succeeded' });
        expect(JSON.parse((tool!.result as { content: string }).content)).toMatchObject({
          url: 'https://example.test/',
        });
      }
      expect(executions.filter((entry) => entry.kind === 'job')).toEqual([
        expect.objectContaining({ definitionId: 'browser.session', status: 'cancelled' }),
      ]);
      expect(f.authorizations).not.toContain('browser.code_session');
      expect(f.states).toEqual([]);
      expect(f.executorCalls).toEqual([]);
      expect(f.transportCloses).toBe(1);
      expect(f.owners).toBe(1);
      expect(f.controller.view('session')?.state).toBe('closed');
      expect(f.runtime.getLifecycleState()).toMatchObject({ busy: false, reasons: [] });
    } finally {
      await f.close();
    }
  });

  test('capacity two with an externally occupied slot waits and cancels without late navigation', async () => {
    const f = await fixture([open], {
      processConcurrency: 2,
      occupyProcessSlot: true,
      waitForCompletion: false,
    });
    try {
      const admission = Date.now() + 2000;
      while (!f.authorizations.includes('browser.session') && Date.now() < admission)
        await Bun.sleep(10);
      expect(f.authorizations).toContain('browser.session');
      const before = (await f.store.listExecutions('session')).find(
        (entry) => entry.definitionId === 'browser.session',
      )!;
      expect(before.status).toBe('planned');
      expect(f.owners).toBe(0);
      const work = (await f.store.getCommand('work'))!;
      await f.runtime.cancelRun({
        expectedStoreId: work.originStoreId,
        sessionId: 'session',
        subjectId: 'owner',
        commandId: 'cancel-slot-wait',
        runId: (work.receipt as { runId: string }).runId,
      });
      await f.runtime.waitForCommand('work', { timeoutMs: 3000 });
      f.releaseProcessSlot();
      await Bun.sleep(50);
      const until = Date.now() + 2000;
      while (f.runtime.getLifecycleState().busy && Date.now() < until) await Bun.sleep(20);
      const executions = await f.store.listExecutions('session');
      expect(executions.find((entry) => entry.definitionId === 'browser.execute')?.status).toBe(
        'cancelled',
      );
      expect(executions.find((entry) => entry.definitionId === 'browser.session')?.status).toBe(
        'cancelled',
      );
      expect(f.owners).toBe(0);
      expect(f.native).toEqual([]);
      expect(f.executorCloses).toBe(1);
      expect(f.runtime.getLifecycleState()).toMatchObject({ busy: false, reasons: [] });
    } finally {
      await f.close();
    }
  });

  test('original browser Job authorization can exceed five seconds and still open once', async () => {
    const f = await fixture([open, fill], {
      deferBrowserAuthorization: true,
      waitForCompletion: false,
    });
    try {
      await f.browserAuthorizationEntered;
      expect(f.owners).toBe(0);
      await Bun.sleep(5200);
      const before = await f.store.listExecutions('session');
      expect(before.find((entry) => entry.definitionId === 'browser.execute')?.status).toBe(
        'dispatching',
      );
      expect(before.find((entry) => entry.definitionId === 'browser.session')?.status).toBe(
        'planned',
      );
      expect(f.controller.view('session')).toBeNull();
      expect(f.native).toEqual([]);
      f.releaseBrowserAuthorization();
      await f.runtime.waitForCommand('work', { timeoutMs: 3000 });
      const until = Date.now() + 2000;
      while (f.runtime.getLifecycleState().busy && Date.now() < until) await Bun.sleep(20);
      const after = await f.store.listExecutions('session');
      expect(
        after
          .filter((entry) => entry.definitionId === 'browser.execute')
          .map((entry) => entry.status),
      ).toEqual(['succeeded', 'succeeded']);
      expect(after.filter((entry) => entry.definitionId === 'browser.session')).toHaveLength(1);
      expect(f.owners).toBe(1);
      expect(f.native.filter((value) => obj(value).action === 'fill')).toHaveLength(1);
      expect(f.runtime.getLifecycleState()).toMatchObject({ busy: false, reasons: [] });
    } finally {
      f.releaseBrowserAuthorization();
      await f.close();
    }
  }, 12000);

  test('cancelling original browser Job authorization prevents a late allow from starting it', async () => {
    const f = await fixture([open], { deferBrowserAuthorization: true, waitForCompletion: false });
    try {
      await f.browserAuthorizationEntered;
      const work = (await f.store.getCommand('work'))!;
      await f.runtime.cancelRun({
        expectedStoreId: work.originStoreId,
        sessionId: 'session',
        subjectId: 'owner',
        commandId: 'cancel-authorization-wait',
        runId: (work.receipt as { runId: string }).runId,
      });
      await f.runtime.waitForCommand('work', { timeoutMs: 3000 });
      f.releaseBrowserAuthorization();
      const until = Date.now() + 2000;
      while (f.runtime.getLifecycleState().busy && Date.now() < until) await Bun.sleep(20);
      const executions = await f.store.listExecutions('session');
      expect(executions.find((entry) => entry.definitionId === 'browser.execute')?.status).toBe(
        'cancelled',
      );
      expect(executions.find((entry) => entry.definitionId === 'browser.session')?.status).toBe(
        'cancelled',
      );
      expect(f.owners).toBe(0);
      expect(f.native).toEqual([]);
      expect(f.runtime.getLifecycleState()).toMatchObject({ busy: false, reasons: [] });
    } finally {
      f.releaseBrowserAuthorization();
      await f.close();
    }
  });

  test('open waits for actual Agent control and dispatches no snapshot while the original page is starting', async () => {
    const f = await fixture(
      [
        async (batch, state) => {
          await open(batch, state);
          return pageCall(batch, state, 'close');
        },
      ],
      { deferNavigation: true, waitForCompletion: false },
    );
    try {
      await startingDecision(f);
      expect(f.controller.view('session')?.state).toBe('starting');
      expect(f.authorizations).not.toContain('browser.snapshot');
      expect(
        (await f.store.listExecutions('session')).some(
          (row) => row.definitionId === 'browser.snapshot',
        ),
      ).toBe(false);
      f.releaseNavigation();
      await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
      expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(1);
      expect(
        (await f.store.listExecutions('session')).find(
          (row) => row.definitionId === 'browser.execute',
        )?.status,
      ).toBe('succeeded');
    } finally {
      f.releaseNavigation();
      await f.close();
    }
  });

  test('startup unknown after a visible starting page preserves the original Job result and reaches the next Model', async () => {
    const f = await fixture([open], {
      deferNavigation: true,
      failNavigation: true,
      unconfirmedTransportClose: true,
      waitForCompletion: false,
    });
    try {
      await startingDecision(f);
      f.releaseNavigation();
      await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
      const rows = await f.store.listExecutions('session');
      const original = rows.find((row) => row.definitionId === 'browser.session')!,
        outer = rows.find((row) => row.definitionId === 'browser.execute')!;
      expect(original.status).toBe('outcome_unknown');
      expect(outer.status).toBe('outcome_unknown');
      expect((outer.result as unknown as ToolResult).details).toMatchObject({
        diagnostic: { originalContent: (original.result as unknown as ToolResult).content },
      });
      expect((outer.result as unknown as ToolResult).content).toContain(
        'did not confirm that automation stopped',
      );
      expect((outer.result as unknown as ToolResult).content).toContain(
        'Open page request: accepted',
      );
      expect((outer.result as unknown as ToolResult).content).not.toContain('Open page: completed');
      expect((outer.result as unknown as ToolResult).details).toMatchObject({
        code: 'job_stop_unconfirmed',
        diagnostic: { code: 'browser_stop_unconfirmed' },
      });
      expect((outer.result as unknown as ToolResult).content).not.toContain('Diagnostic code:');
      expect((outer.result as unknown as ToolResult).content).not.toContain(
        'browser_startup_outcome_unknown',
      );
      const retained = obj(obj((outer.result as unknown as ToolResult).details!).original!)
        .originalJob!;
      expect(obj(retained).executionId).toBe(original.id);
      expect(obj(obj(retained).ref!).executionId).toBe(original.id);
      expect(obj(retained).result).toEqual(original.result);
      expect(rows.some((row) => row.definitionId === 'browser.snapshot')).toBe(false);
      expect(f.model.requests).toHaveLength(2);
      expect(
        f.model.requests[1]!.messages.find((row) => row.toolCallId === 'batch-0'),
      ).toMatchObject({
        sourceIds: [outer.id],
        content: expect.stringContaining((outer.result as unknown as ToolResult).content),
      });
      expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(1);
      expect(f.executorCalls).toEqual(['0']);
    } finally {
      f.releaseNavigation();
      await f.close();
    }
  });

  test('an interrupted read never dispatches and the bound Browser Job retains its exact original unknown', async () => {
    const f = await fixture([open], { endBeforeSnapshot: true });
    try {
      const rows = await f.store.listExecutions('session');
      const original = rows.find((row) => row.definitionId === 'browser.session')!,
        outer = rows.find((row) => row.definitionId === 'browser.execute')!,
        opened = rows.find((row) => row.definitionId === 'browser.open')!,
        snapshot = rows.find((row) => row.definitionId === 'browser.snapshot')!;
      // Cancellation of the attached read races the dispatch check after
      // the Browser Job exits. Both paths must preserve the original child
      // evidence and the batch must report the exact read outcome.
      const read = snapshot.result as unknown as ToolResult;
      expect(snapshot.status).toBe(read.outcome);
      if (read.outcome === 'cancelled') {
        expect(['cancelled_before_dispatch', 'cancel_requested']).toContain(read.content);
        expect(obj((outer.result as unknown as ToolResult).details!).original).toEqual(
          read.details,
        );
      } else {
        expect(read.outcome).toBe('failed');
        expect(read.content).toBe('cancelled_before_dispatch');
        expect((outer.result as unknown as ToolResult).details).toMatchObject({
          executorStopped: true,
        });
      }
      expect(original.status).toBe('outcome_unknown');
      expect({
        id: original.id,
        resultRevision: original.resultRevision,
        result: original.result,
      }).toEqual(f.endedOriginal!);
      expect(opened.status).toBe('succeeded');
      expect(opened.parentExecutionId).toBe(outer.id);
      expect(original.parentExecutionId).toBe(opened.id);
      expect(obj(obj((opened.result as unknown as ToolResult).details!).ref!).executionId).toBe(
        original.id,
      );
      expect(outer.status).toBe(read.outcome);
      expect(read.details).toMatchObject({
        code: read.content,
        adapterAttempted: false,
        dispatchCommitted: false,
      });
      expect(structuredClone(outer.result)).toMatchObject({
        outcome: read.outcome,
        content: expect.any(String),
      });
      expect((outer.result as unknown as ToolResult).content).not.toBe(
        (original.result as unknown as ToolResult).content,
      );
      expect(snapshot.parentExecutionId).toBe(outer.id);
      const operations = obj((outer.result as unknown as ToolResult).details!).operations as Json[];
      expect(operations).toEqual([
        expect.objectContaining({
          executionId: opened.id,
          definitionId: 'browser.open',
          outcome: 'succeeded',
        }),
        expect.objectContaining({
          executionId: snapshot.id,
          definitionId: 'browser.snapshot',
          outcome: read.outcome,
        }),
      ]);
      expect(f.model.requests).toHaveLength(2);
      expect(
        f.model.requests[1]!.messages.find((row) => row.toolCallId === 'batch-0'),
      ).toMatchObject({
        content: expect.stringContaining((outer.result as unknown as ToolResult).content),
        sourceIds: [outer.id],
      });
      expect(f.native.filter((value) => obj(value).action === 'snapshot')).toHaveLength(0);
      expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(1);
      expect(
        f.native.filter((value) => ['fill', 'click', 'scroll'].includes(String(obj(value).action))),
      ).toHaveLength(0);
      expect(f.owners).toBe(1);
      expect(rows.filter((row) => row.definitionId === 'browser.open')).toHaveLength(1);
      expect(rows.filter((row) => row.definitionId === 'browser.session')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  for (const [beforeNavigate, structured] of [
    [true, false],
    [false, false],
    [true, true],
    [false, true],
  ] as const)
    test(`cancelling startup preserves its exact original result without a premature snapshot (beforeNavigate=${beforeNavigate}, structured=${structured})`, async () => {
      const f = await fixture([open], {
        deferNavigation: !beforeNavigate,
        deferReady: beforeNavigate,
        waitForCompletion: false,
        ...(structured
          ? {
              processConcurrency: 1,
              callNames: ['browser_navigate'],
              callInputs: [{ url: 'https://example.test/' }],
            }
          : {}),
      });
      try {
        await startingDecision(f, beforeNavigate);
        expect(f.authorizations).not.toContain('browser.snapshot');
        await f.runtime.cancelCommand({
          expectedStoreId: (await f.store.getMetadata()).storeId,
          subjectId: 'owner',
          sessionId: 'session',
          commandId: 'cancel-startup',
          targetCommandId: 'work',
        });
        await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
        f.releaseNavigation();
        const rows = await f.store.listExecutions('session');
        const original = rows.find((row) => row.definitionId === 'browser.session')!,
          outer = rows.find(
            (row) =>
              row.definitionId === (structured ? 'browser.structured.navigate' : 'browser.execute'),
          )!;
        expect(original.status).toBe(beforeNavigate ? 'cancelled' : 'outcome_unknown');
        expect(outer.status).toBe(original.status);
        expect((outer.result as unknown as ToolResult).content).toContain(
          beforeNavigate
            ? (original.result as unknown as ToolResult).content
            : 'binding the target page or starting its navigation',
        );
        if (!beforeNavigate) {
          expect((outer.result as unknown as ToolResult).content).toContain(
            'result remains unknown',
          );
          expect((outer.result as unknown as ToolResult).content).toContain('Do not replay');
          expect(obj((outer.result as unknown as ToolResult).details!).diagnostic).toMatchObject({
            originalContent: (original.result as unknown as ToolResult).content,
          });
        }
        const retained = obj(obj((outer.result as unknown as ToolResult).details!).original!)
          .originalJob!;
        expect(obj(retained).executionId).toBe(original.id);
        expect(obj(retained).result).toEqual(original.result);
        expect(rows.some((row) => row.definitionId === 'browser.snapshot')).toBe(false);
        if (structured)
          expect(rows.some((row) => row.definitionId === 'browser.code_session')).toBe(false);
        expect(f.model.requests).toHaveLength(1);
        expect(
          f.native.filter((value) =>
            ['snapshot', 'fill', 'click'].includes(String(obj(value).action)),
          ),
        ).toHaveLength(0);
      } finally {
        f.releaseNavigation();
        await f.close();
      }
    });

  for (const outcome of ['failed', 'outcome_unknown'] as const)
    test(`original browser Job ${outcome} before Controller admission remains the actual open result`, async () => {
      const f = await fixture([open], { earlyBrowserOutcome: outcome });
      try {
        const executions = await f.store.listExecutions('session');
        const outer = executions.find((entry) => entry.definitionId === 'browser.execute')!;
        const original = executions.find((entry) => entry.definitionId === 'browser.session')!;
        expect(original.status).toBe(outcome);
        expect(outer.status).toBe(outcome);
        expect((outer.result as unknown as ToolResult).content).toContain(
          (original.result as unknown as ToolResult).content,
        );
        const retained = obj(obj((outer.result as unknown as ToolResult).details!).original!)
          .originalJob!;
        expect(obj(retained).executionId).toBe(original.id);
        expect(obj(obj(retained).ref!).executionId).toBe(original.id);
        expect(obj(retained).result).toEqual(original.result);
        expect(executions.some((entry) => entry.definitionId === 'browser.snapshot')).toBe(false);
        expect(f.owners).toBe(0);
        expect(f.native).toEqual([]);
      } finally {
        await f.close();
      }
    });

  test('Run cancellation during dispatched input stops code and original browser without dependent operations', async () => {
    const f = await fixture([open, fill], { cancelDuringFill: true });
    try {
      const until = Date.now() + 2000;
      while (f.runtime.getLifecycleState().busy && Date.now() < until) await Bun.sleep(20);
      const executions = await f.store.listExecutions('session');
      const batches = executions.filter((entry) => entry.definitionId === 'browser.execute');
      const affected = batches[1]!;
      expect((await f.store.getRun(affected.runId!))?.status).toBe('cancelled');
      expect(['cancelled', 'outcome_unknown'], JSON.stringify(affected.result)).toContain(
        affected.status,
      );
      expect(
        executions
          .filter((entry) => entry.parentExecutionId === affected.id)
          .map((entry) => entry.definitionId),
      ).toEqual(['browser.fill']);
      expect(
        executions.find((entry) => entry.definitionId === 'browser.code_session')?.status,
      ).toBe('cancelled');
      expect(executions.find((entry) => entry.definitionId === 'browser.session')?.status).not.toBe(
        'running',
      );
      expect(f.native.filter((value) => obj(value).action === 'fill')).toHaveLength(1);
      expect(f.executorCloses).toBe(1);
      expect(f.transportCloses).toBe(1);
      expect(f.runtime.getLifecycleState()).toMatchObject({ busy: false, reasons: [] });
    } finally {
      await f.close();
    }
  });

  test('one code batch opens, observes, fills, verifies and closes through independently authorized child operations', async () => {
    const f = await fixture([
      async (batch, state) => {
        await open(batch, state);
        return fill(batch, state);
      },
    ]);
    try {
      expect(f.executorCalls).toEqual(['0']);
      expect(f.states).toHaveLength(1);
      expect(f.owners).toBe(1);
      const executions = await f.store.listExecutions('session');
      const batches = executions.filter((entry) => entry.definitionId === 'browser.execute');
      expect(batches).toHaveLength(1);
      expect(batches[0]!.status).toBe('succeeded');
      const children = executions.filter(
        (entry) => entry.kind === 'tool' && entry.parentExecutionId === batches[0]!.id,
      );
      expect(children.map((entry) => entry.definitionId)).toEqual([
        'browser.open',
        'browser.snapshot',
        'browser.fill',
        'browser.snapshot',
        'browser.close',
      ]);
      expect(children.every((entry) => f.authorizations.includes(entry.definitionId))).toBe(true);
      expect(f.native.filter((value) => obj(value).action === 'fill')).toEqual([
        { action: 'fill', selector: '@e1', value: 'Ada' },
      ]);
      expect(f.model.requests).toHaveLength(2);
    } finally {
      await f.close();
    }
  });

  test('real Runtime executes each browser API as an original child Tool while reusing one Run environment', async () => {
    const f = await fixture([open, fill], { processConcurrency: 2 });
    try {
      expect(f.states).toHaveLength(1);
      expect(f.executorCalls).toEqual(['0', '1']);
      expect(f.owners).toBe(1);
      expect(f.states[0]!.page).toMatch(/^[0-9a-f-]{36}$/);
      expect(f.states[0]!.ref).toMatch(/^[0-9a-f-]{36}$/);
      expect(f.states[0]!.ref).not.toBe('e1');
      const executions = await f.store.listExecutions('session');
      const batches = executions.filter((entry) => entry.definitionId === 'browser.execute');
      expect(batches).toHaveLength(2);
      expect(batches.every((entry) => entry.status === 'succeeded')).toBe(true);
      const childTools = executions.filter(
        (entry) => entry.kind === 'tool' && entry.definitionId !== 'browser.execute',
      );
      expect(childTools.map((entry) => entry.definitionId)).toEqual([
        'browser.open',
        'browser.snapshot',
        'browser.fill',
        'browser.snapshot',
        'browser.close',
      ]);
      for (const child of childTools) {
        expect(batches.some((batch) => batch.id === child.parentExecutionId)).toBe(true);
        expect(child.originStoreId).toBe(batches[0]!.originStoreId);
        expect(child.rootWorkCommandId).toBe('work');
        expect(child.rootWorkSeq).toBe(batches[0]!.rootWorkSeq);
        expect(f.authorizations).toContain(child.definitionId);
      }
      const job = executions.find((entry) => entry.definitionId === 'browser.session')!;
      expect(job.parentExecutionId).toBe(childTools[0]!.id);
      expect(job.status).toBe('cancelled');
      expect(f.native.filter((value) => obj(value).action === 'fill')).toEqual([
        { action: 'fill', selector: '@e1', value: 'Ada' },
      ]);
      const close = childTools.find((entry) => entry.definitionId === 'browser.close')!;
      expect((close.result as unknown as ToolResult).outcome).toBe('succeeded');
      expect(f.controller.view('session')?.state).toBe('closed');
      expect(f.transportCloses).toBe(1);
      expect(f.executorCloses).toBe(1);
    } finally {
      await f.close();
    }
  });

  for (const scenario of ['stale', 'denied', 'unknown'] as const)
    test(`${scenario} Browser API failure latches the batch even if generated code catches and continues`, async () => {
      const attack: Program = async (batch, state) => {
        if (scenario === 'stale') await pageCall(batch, state, 'snapshot');
        try {
          await pageCall(batch, state, 'fill', [state.ref!, 'Ada']);
        } catch {}
        try {
          await pageCall(batch, state, 'snapshot');
        } catch {}
        return { attemptedContinuation: true };
      };
      const f = await fixture([open, attack], {
        denyFill: scenario === 'denied',
        unknownFill: scenario === 'unknown',
      });
      try {
        const executions = await f.store.listExecutions('session');
        const batches = executions.filter((entry) => entry.definitionId === 'browser.execute');
        const affected = batches[1]!;
        expect(affected.status, JSON.stringify(affected.result)).toBe(
          scenario === 'unknown' ? 'outcome_unknown' : 'failed',
        );
        const children = executions.filter((entry) => entry.parentExecutionId === affected.id);
        expect(children.map((entry) => entry.definitionId)).toEqual(
          scenario === 'stale' ? ['browser.snapshot'] : ['browser.fill'],
        );
        expect(f.native.filter((value) => obj(value).action === 'fill')).toHaveLength(
          scenario === 'unknown' ? 1 : 0,
        );
        expect(f.apiFailures).toContain('browser_batch_stopped');
        expect((affected.result as unknown as ToolResult).details).toHaveProperty('operations');
      } finally {
        await f.close();
      }
    });

  test('refused page consent creates no browser Job or dependent observation even after catch', async () => {
    const f = await fixture(
      [
        async (batch) => {
          try {
            await batch.call('open', { url: 'https://example.test/' });
          } catch {}
          try {
            await batch.call('open', { url: 'https://other.test/' });
          } catch {}
          return null;
        },
      ],
      { refuseOpen: true },
    );
    try {
      const executions = await f.store.listExecutions('session');
      expect(executions.filter((entry) => entry.definitionId === 'browser.open')).toHaveLength(1);
      expect(executions.some((entry) => entry.definitionId === 'browser.session')).toBe(false);
      expect(executions.some((entry) => entry.definitionId === 'browser.snapshot')).toBe(false);
      expect(f.native).toEqual([]);
      expect(f.owners).toBe(0);
      expect(executions.find((entry) => entry.definitionId === 'browser.execute')?.status).toBe(
        'failed',
      );
    } finally {
      await f.close();
    }
  });

  test('formal PNG is republished in the outer execution scope and reaches the next actual model request', async () => {
    const f = await fixture([
      async (batch, state) => {
        await open(batch, state);
        const image = await pageCall(batch, state, 'screenshot');
        await pageCall(batch, state, 'close');
        return image;
      },
    ]);
    try {
      const executions = await f.store.listExecutions('session');
      const outer = executions.find((entry) => entry.definitionId === 'browser.execute')!;
      const inner = executions.find((entry) => entry.definitionId === 'browser.image')!;
      expect(outer.status).toBe('succeeded');
      const outerRef = (outer.result as unknown as ToolResult).modelImages![0]!;
      const innerRef = (inner.result as unknown as ToolResult).modelImages![0]!;
      expect(outerRef.scope).toEqual({ kind: 'execution', id: outer.id });
      expect(innerRef.scope).toEqual({ kind: 'execution', id: inner.id });
      expect(outerRef.id).not.toBe(innerRef.id);
      const message = f.model.requests[1]!.messages.find(
        (entry) => entry.toolCallId === 'batch-0',
      )!;
      expect(message.role).toBe('tool');
      expect(message.sourceIds).toEqual([outer.id]);
      expect(message.images).toEqual([{ mediaType: 'image/png', data: png }]);
      expect(
        f.model.requests[1]!.messages.some(
          (entry) => entry.role === 'user' && entry.images?.length,
        ),
      ).toBe(false);
      const messages = await f.store.listMessages('session');
      expect(messages.filter((entry) => entry.role === 'user')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('a failed Browser Job reaches the next main Model as its paired tool result and permits a visible explanation', async () => {
    const explanation = '浏览器未能完成打开，原任务没有网页操作结果。';
    const f = await fixture([open], {
      earlyBrowserOutcome: 'failed',
      finalContent: explanation,
      internalAuthorizationCheck: true,
    });
    try {
      const executions = await f.store.listExecutions('session');
      const outer = executions.find((entry) => entry.definitionId === 'browser.execute')!;
      const original = executions.find((entry) => entry.definitionId === 'browser.session')!;
      const internal = executions.find(
        (entry) => entry.kind === 'model' && entry.parentExecutionId === original.id,
      )!;
      expect(outer.status).toBe('failed');
      expect(original.status).toBe('failed');
      expect(internal.status).toBe('succeeded');
      expect(JSON.stringify(internal.result)).toContain(f.authorizationMarker);
      expect(f.checker.requests).toHaveLength(1);
      expect(f.model.requests).toHaveLength(2);
      const request = f.model.requests[1]!;
      const paired = request.messages.filter(
        (entry) => entry.role === 'tool' && entry.toolCallId === 'batch-0',
      );
      expect(paired).toHaveLength(1);
      expect(paired[0]!.sourceIds).toEqual([outer.id]);
      expect(paired[0]!.content).toContain((original.result as unknown as ToolResult).content);
      expect(
        request.messages.some(
          (entry) =>
            entry.role === 'assistant' && entry.toolCalls?.some((call) => call.id === 'batch-0'),
        ),
      ).toBe(true);
      expect(JSON.stringify(f.model.requests)).not.toContain(f.authorizationMarker);
      const messages = await f.store.listMessages('session');
      expect(
        messages.some(
          (entry) =>
            entry.role === 'assistant' &&
            entry.content === explanation &&
            entry.status === 'complete',
        ),
      ).toBe(true);
      expect(JSON.stringify(messages)).not.toContain(f.authorizationMarker);
      expect((await f.store.getRun(outer.runId!))?.status).toBe('completed');
      expect(
        executions.filter((entry) => entry.kind === 'model' && entry.runId === outer.runId),
      ).toHaveLength(2);
      expect(f.executorCalls).toEqual(['0']);
      expect(f.native).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test('an ended nested Browser Job remains unknown while the original Tool result reaches a completed explanation', async () => {
    const explanation = 'The Browser Job outcome remains unknown. It was not retried.';
    const f = await fixture([open], {
      earlyBrowserOutcome: 'outcome_unknown',
      finalContent: explanation,
      internalAuthorizationCheck: true,
    });
    try {
      const executions = await f.store.listExecutions('session');
      const outer = executions.find((entry) => entry.definitionId === 'browser.execute')!;
      const original = executions.find((entry) => entry.definitionId === 'browser.session')!;
      const internal = executions.find(
        (entry) => entry.kind === 'model' && entry.parentExecutionId === original.id,
      )!;
      expect(outer.status).toBe('outcome_unknown');
      expect(original.status).toBe('outcome_unknown');
      expect((outer.result as unknown as ToolResult).content).toContain(
        (original.result as unknown as ToolResult).content,
      );
      expect(internal.status).toBe('succeeded');
      expect(JSON.stringify(internal.result)).toContain(f.authorizationMarker);
      expect(f.checker.requests).toHaveLength(1);
      expect(f.model.requests).toHaveLength(2);
      expect(original.runId).toBeNull();
      expect((await f.store.getRun(outer.runId!))?.status).toBe('completed');
      expect(
        executions.filter((entry) => entry.kind === 'model' && entry.runId === outer.runId),
      ).toHaveLength(2);
      expect(
        f.model.requests[1]!.messages.find(
          (entry) => entry.role === 'tool' && entry.toolCallId === 'batch-0',
        ),
      ).toMatchObject({
        content: expect.stringContaining((outer.result as unknown as ToolResult).content),
        sourceIds: [outer.id],
      });
      const messages = await f.store.listMessages('session');
      const tool = messages.find(
        (entry) => entry.role === 'tool' && entry.toolCallId === 'batch-0',
      )!;
      expect(tool.sourceIds).toEqual([outer.id]);
      expect(tool.content).toContain((original.result as unknown as ToolResult).content);
      expect(
        messages.some((entry) => entry.role === 'assistant' && entry.content === explanation),
      ).toBe(true);
      expect(JSON.stringify(messages)).not.toContain(f.authorizationMarker);
      expect(f.executorCalls).toEqual(['0']);
      expect(f.native).toEqual([]);
    } finally {
      await f.close();
    }
  });
}
