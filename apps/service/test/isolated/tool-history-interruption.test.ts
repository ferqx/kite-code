import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { routeId } from '../../src/user-configuration';
import {
  correction,
  marker,
  openFixture,
  original,
  partial,
  work,
} from './tool-history-interruption.fixture';

type Wire = {
  messages: { role: string; content: string; tool_call_id?: string }[];
  tools?: unknown[];
};
const tools = (body: Wire) => body.messages.filter((m) => m.role === 'tool');
const headers = { 'content-type': 'text/event-stream' };
const frame = (delta: unknown, finishReason: string | null) =>
  'data: ' +
  JSON.stringify({
    id: 'owned',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'fixed',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  }) +
  '\n\n';

for (const cut of [
  'stop-projection',
  'crash-projection',
  'stop-stream',
  'crash-stream',
  'steer-projection',
  'stop-backoff',
  'retry',
] as const)
  test('optimized tool history survives ' +
    cut +
    ' without false adoption or tool replay', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-opt-interruption-')));
    const requests: Wire[] = [];
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as Wire;
        requests.push(body);
        if (requests.length === 6 && (cut === 'retry' || cut === 'stop-backoff'))
          return Response.json({ error: { message: 'Transient local outage' } }, { status: 503 });
        if (requests.length === 6 && cut.endsWith('stream')) {
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(frame({ content: partial }, null)));
              },
            }),
            { headers },
          );
        }
        const read = requests.length <= 5;
        const delta = read
          ? {
              tool_calls: [
                {
                  index: 0,
                  id: `read-${requests.length}`,
                  type: 'function',
                  function: {
                    name: 'read_file',
                    arguments: JSON.stringify({ path: 'input.txt', limit: 2900 }),
                  },
                },
              ],
            }
          : { content: 'Verified completion' };
        return new Response(
          `${frame(delta, null) + frame({}, read ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
          { headers },
        );
      },
    });
    const child = Bun.spawn(
      [
        process.execPath,
        '--no-install',
        join(import.meta.dir, 'tool-history-interruption.fixture.ts'),
        root,
        `${provider.url.href}v1`,
        cut,
      ],
      { stdout: 'ignore', stderr: 'pipe' },
    );
    const stderr = new Response(child.stderr).text();
    let opened: Awaited<ReturnType<typeof openFixture>> | undefined;
    try {
      const crash = cut.startsWith('crash');
      const stop = cut.startsWith('stop');
      const deadline = Date.now() + 40000;
      while (child.exitCode === null && !(crash && existsSync(join(root, 'ready')))) {
        if (Date.now() > deadline)
          throw Error(`interruption fixture timeout at request ${requests.length}`);
        await Bun.sleep(20);
      }
      if (crash && child.exitCode === null) child.kill('SIGKILL');
      const exit = await child.exited;
      if (crash) expect(existsSync(join(root, 'ready')), await stderr).toBe(true);
      else expect(exit, await stderr).toBe(0);
      opened = await openFixture(root);
      const { runtime, store, scope } = opened;
      const initial = await store.getView('s');
      const run = initial.runs[0]!;
      const receipts = initial.executions.filter((e) => e.kind === 'tool');
      expect(receipts).toHaveLength(5);
      expect(receipts.every((e) => e.status === 'succeeded')).toBe(true);
      const originalMessages = initial.messages.filter((m) => m.role === 'tool');
      expect(originalMessages).toHaveLength(5);
      expect(originalMessages.every((m) => m.content.includes('Original tool evidence 1'))).toBe(
        true,
      );
      const facts = async () =>
        (await runtime.getSessionState('s')).messages.filter((m) =>
          m.id.startsWith('optimization-'),
        );
      const steered = cut === 'steer-projection';
      expect(await facts()).toHaveLength(cut === 'retry' || steered ? 1 : 0);
      const requestedBeforeClose =
        cut === 'retry' ? 7 : cut.endsWith('projection') && !steered ? 5 : 6;
      expect(requests).toHaveLength(requestedBeforeClose);
      if (steered) {
        expect((await store.getCommand('correction'))?.status).toBe('applied');
        const corrected = requests[5]!.messages.filter((m) => m.content?.includes(correction));
        expect(corrected).toHaveLength(1);
        expect(corrected[0]?.role).toBe('user');
      }
      if (cut === 'stop-backoff') {
        expect(
          initial.executions.filter((e) => e.kind === 'model' && e.status === 'failed'),
        ).toHaveLength(1);
        expect(tools(requests[5]!)[0]!.content).toContain(marker);
      }
      if (cut.endsWith('stream')) {
        expect(
          initial.messages.some((m) => m.content === partial && m.status === 'incomplete'),
        ).toBe(true);
        expect(tools(requests[5]!)[0]!.content).toContain(marker);
      }
      if (crash) {
        expect(run.isActive).toBe(true);
        const session = (await store.getSession('s'))!;
        const resumed = await runtime.resumeRun({
          ...scope,
          commandId: 'resume',
          runId: run.id,
          expectedOwnerGeneration: session.ownerGeneration,
        });
        expect(resumed.status).toBe('applied');
        await runtime.waitForCommand('work', { timeoutMs: 15000 });
      } else if (stop) {
        expect(run.status).toBe('cancelled');
        await runtime.submitCommand({
          ...scope,
          commandId: 'continue',
          request: {
            kind: 'run.start',
            modelId: routeId('local', 'fixed'),
            content: 'Continue from the five previous reads.',
          },
        });
        await runtime.waitForCommand('continue', { timeoutMs: 15000 });
      }
      const settled = await store.getView('s');
      expect(settled.runs).toHaveLength(stop ? 2 : 1);
      expect(
        settled.runs.find((r) => r.originCommandId === (stop ? 'continue' : 'work'))?.status,
      ).toBe('completed');
      expect(settled.executions.filter((e) => e.kind === 'tool')).toEqual(receipts);
      expect(settled.messages.filter((m) => m.role === 'tool')).toEqual(originalMessages);
      expect(settled.messages.at(-1)?.content).toBe('Verified completion');
      expect(
        (await store.getSelectedContext({ expectedStoreId: scope.expectedStoreId, sessionId: 's' }))
          .compression,
      ).toBeFalsy();
      expect(requests).toHaveLength(cut.endsWith('projection') ? 6 : 7);
      expect(requests.every((r) => r.tools?.length)).toBe(true);
      const final = requests.at(-1)!;
      expect(final.messages.some((m) => m.content?.includes(work))).toBe(true);
      expect(final.messages.some((m) => m.content?.includes(partial))).toBe(false);
      const retained = tools(final);
      expect(retained.map((m) => m.tool_call_id)).toEqual([
        'read-1',
        'read-2',
        'read-3',
        'read-4',
        'read-5',
      ]);
      expect(retained[0]!.content).toContain(marker);
      expect(retained.slice(-3).every((m) => m.content.includes(original))).toBe(true);
      const successful = settled.executions
        .filter((e) => e.kind === 'model' && e.status === 'succeeded')
        .at(-1)!;
      // Cold restoration can reuse the already-dispatched optimized prefix. There
      // is no second optimization to report, and an interrupted attempt does not
      // retroactively acquire a success row when the next model finishes.
      if (cut.endsWith('stream') || cut === 'stop-backoff') {
        expect(retained).toEqual(tools(requests[5]!));
        expect(await facts()).toEqual([]);
        if (cut.endsWith('stream'))
          expect(
            settled.messages.some((m) => m.content === partial && m.status === 'incomplete'),
          ).toBe(true);
      } else {
        expect((await facts()).map((m) => m.id)).toEqual([`optimization-${successful.id}`]);
      }
      if (cut === 'retry') {
        expect(tools(requests[5]!)).toEqual(retained);
        expect(
          settled.executions.filter((e) => e.kind === 'model' && e.status === 'failed'),
        ).toHaveLength(1);
      }
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
      await child.exited;
      await opened?.runtime.close();
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  }, 65000);
