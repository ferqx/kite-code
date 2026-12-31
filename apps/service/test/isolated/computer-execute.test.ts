import { expect, mock, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDesktopAssets } from '../../scripts/build-desktop-assets';

if (process.argv[2] === '--fixture') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-computer-')));
  try {
    const built = await Bun.build({
      entrypoints: ['tools/browser/executor/worker.ts', 'mcp/stdio-guardian.ts'].map((file) =>
        join(import.meta.dir, '../../../../packages/agent/src', file),
      ),
      target: 'bun',
      outdir: root,
      naming: '[name].js',
    });
    expect(built.success).toBe(true);
    const mcp = await import('@kite-ai/agent/mcp');
    mock.module('@kite-ai/agent/mcp', () => ({
      ...mcp,
      mcpStdioGuardianAsset: () => join(root, 'stdio-guardian.js'),
    }));
    const executor = await import('@kite-ai/agent/browser/executor');
    mock.module('@kite-ai/agent/browser/executor', () => ({
      ...executor,
      browserExecutorWorkerAsset: () => join(root, 'worker.js'),
    }));
    const { fixture } = await import('./shell-configuration.fixture');
    buildDesktopAssets(root);
    for (const run of ['full', 'auto', 'accept_edits', 'history'] as const) {
      const mode = run === 'history' ? 'auto' : run;
      const f = await fixture({
        mode,
        includeActionHistory: run === 'history',
        review: mode === 'auto' ? 'reject' : 'approve_once',
        hostBoundary: true,
        macosGui: true,
        desktopCli: join(root, 'desktop-assets', 'agent-desktop'),
        persistentPermissions: true,
        computer: true,
        command:
          'const a = await computer.status(); console.log(typeof browser); const b = await computer.status(); a.accessibility === b.accessibility',
      });
      const settled = async (id: string) => {
        try {
          await f.runtime.waitForCommand(id, { timeoutMs: 18000 });
        } catch (error) {
          throw Error(
            JSON.stringify({
              mode,
              id,
              execution: (await f.store.listExecutions('s'))
                .slice(-5)
                .map((e) => [e.definitionId, e.status]),
            }),
            { cause: error },
          );
        }
      };
      try {
        if (mode === 'accept_edits') {
          await f.submit('grant-refuse');
          const card = await f.card('shell.command');
          expect((await f.store.getExecution(card.executionId))?.status).toBe('planned');
          await f.runtime.answerInteraction({
            ...f.base,
            presentationSessionId: 's',
            commandId: 'deny',
            interactionId: card.id,
            expectedRevision: card.revision,
            answer: { kind: 'approval', decision: 'deny' },
          });
          await settled('grant-refuse');
          const denied = await f.store.listExecutions('s');
          expect(denied.filter((e) => e.definitionId === 'shell.command')).toHaveLength(1);
          expect(denied.find((e) => e.definitionId === 'computer.execute')?.status).toBe('failed');
        }
        await f.submit('grant-computer');
        const card = await f.approve('shell.command', 'allow-computer', 'same_command');
        expect(card.request).toMatchObject({
          options: [
            {
              kind: 'scope',
              presentation: { label: '允许操作此应用' },
              optionId: expect.stringMatching(/^family-/),
              contractId: 'builtin.gui.session',
              scope: { tool: 'computer.execute', app: 'Calculator' },
            },
          ],
        });
        await settled('grant-computer');
        const rows = await f.store.listExecutions('s');
        const tool = rows.filter((e) => e.definitionId === 'computer.execute').at(-1);
        expect(tool?.status).toBe('succeeded');
        expect(JSON.parse((tool!.result as { content: string }).content)).toEqual({
          actions: 2,
          value: true,
          output: 'undefined\n',
        });
        const jobs = rows.filter(
          (e) => e.definitionId === 'shell.command' && e.parentExecutionId === tool!.id,
        );
        expect(jobs).toHaveLength(2);
        for (const job of jobs)
          expect(job).toMatchObject({
            status: 'succeeded',
            parentExecutionId: tool!.id,
            authorization: { dispatched: true },
          });
        expect(f.a.reviews).toHaveLength(0);
        for (const target of ['Delete', 'Send']) {
          f.a.command(
            `await computer.click({windowId:"w-0",state:"000000000000",name:"${target}"});await computer.status()`,
          );
          const commandId = 'grant-sensitive-' + target.toLowerCase();
          await f.submit(commandId);
          const action = await f.card('computer.action');
          expect(action.request).toMatchObject({ options: [{ kind: 'once' }] });
          if (mode === 'accept_edits' && target === 'Delete') {
            // Allow the initial observation wait to expire. The original approval
            // and its parent must remain live, with no duplicate or native input.
            await Bun.sleep(11000);
            const pending = await f.card('computer.action');
            expect(pending.id).toBe(action.id);
            const waiting = await f.store.listExecutions('s');
            const approval = waiting.find((row) => row.id === action.executionId)!;
            const parent = waiting.find((row) => row.id === approval.parentExecutionId)!;
            expect(approval.status).toBe('planned');
            expect(['planned', 'dispatching', 'running']).toContain(parent.status);
            expect(waiting.filter((row) => row.definitionId === 'computer.action')).toHaveLength(1);
            expect(
              waiting.filter(
                (row) => row.definitionId === 'shell.command' && row.authorization?.dispatched,
              ),
            ).toHaveLength(2);
          }
          await f.runtime.answerInteraction({
            ...f.base,
            presentationSessionId: 's',
            commandId: 'deny-' + target,
            interactionId: action.id,
            expectedRevision: action.revision,
            answer: { kind: 'approval', decision: 'deny' },
          });
          await settled(commandId);
          expect(
            (await f.store.getExecution(action.executionId))?.authorization?.dispatched,
          ).not.toBe(true);
          expect(
            (await f.store.listExecutions('s')).filter(
              (e) => e.definitionId === 'shell.command' && e.authorization?.dispatched,
            ),
          ).toHaveLength(2);
          expect(f.a.reviews).toHaveLength(0);
        }
        if (mode === 'auto') {
          f.a.command(
            'await computer.click({windowId:"w-0",state:"000000000000",name:"Edit draft"});await computer.status()',
          );
          await f.submit('grant-deny-desktop-click');
          await settled('grant-deny-desktop-click');
          const after = await f.store.listExecutions('s');
          const gate = after.find(
            (row) =>
              row.definitionId === 'computer.action' &&
              (row.input as { target?: string })?.target === 'Edit draft',
          );
          expect(
            gate,
            JSON.stringify(
              after
                .filter((e) => e.definitionId.startsWith('computer.'))
                .map((e) => [e.definitionId, e.status, e.result]),
            ),
          ).toMatchObject({
            status: 'failed',
            authorization: { dispatched: false, check: { decision: 'reject' } },
          });
          expect(f.a.reviews).toHaveLength(1);
          expect(f.a.reviews[0]).toMatchObject({
            purpose: 'tool_action',
            domain: 'computer',
            operation: 'click',
          });
          expect(after.filter((e) => e.definitionId === 'shell.command')).toHaveLength(2);
        }
        if (mode === 'full') {
          f.a.command(
            'await computer.status(); await computer.click({name:"wrong"}); await computer.status()',
          );
          await f.submit('grant-invalid');
          await settled('grant-invalid');
          const after = await f.store.listExecutions('s');
          expect(after.filter((e) => e.definitionId === 'shell.command')).toHaveLength(3);
          const failed = after.filter((e) => e.definitionId === 'computer.execute').at(-1);
          expect(failed?.status).toBe('failed');
          expect(JSON.stringify(failed?.result)).toContain('invalid_computer_arguments');
        }
        if (run === 'auto') {
          f.a.command('await computer.status()');
          f.a.computerApp('TextEdit');
          await f.submit('grant-switch-app');
          const other = await f.card('shell.command');
          expect(other.request).toMatchObject({
            options: [{ kind: 'scope', scope: { app: 'TextEdit' } }],
          });
          await f.runtime.answerInteraction({
            ...f.base,
            presentationSessionId: 's',
            commandId: 'deny-other',
            interactionId: other.id,
            expectedRevision: other.revision,
            answer: { kind: 'approval', decision: 'deny' },
          });
          await settled('grant-switch-app');
          expect(
            (await f.store.getExecution(other.executionId))?.authorization?.dispatched,
          ).not.toBe(true);
          for (const [id, app] of [
            ['return', 'Calculator'],
            ['retry', 'TextEdit'],
            ['reuse', 'TextEdit'],
            ['original', 'Calculator'],
          ] as const) {
            f.a.computerApp(app);
            await f.submit('grant-' + id);
            if (id === 'retry') {
              const retry = await f.approve('shell.command', 'allow-other', 'same_command');
              expect(retry.request).toMatchObject({ options: [{ kind: 'scope', scope: { app } }] });
            }
            await settled('grant-' + id);
            const task = (await f.store.getView('s')).runs.find(
              (row) => row.originCommandId === 'grant-' + id,
            );
            expect(task).toBeDefined();
            const executed = (await f.store.listExecutions('s')).filter(
              (e) => e.runId === task!.id && e.definitionId === 'computer.execute',
            );
            expect(executed).toHaveLength(1);
            expect(executed[0]?.status).toBe('succeeded');
          }
        }
      } finally {
        await f.close();
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
} else
  (process.platform === 'darwin' ? test : test.skip)(
    'computer scripts run two ordered native status jobs under one tool',
    async () => {
      const child = Bun.spawn([process.execPath, import.meta.path, '--fixture'], {
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [status, output, errors] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      if (status) throw Error(output + errors);
    },
    // Four policy fixtures each run both denied final actions in addition to the status flow.
    120000,
  );
