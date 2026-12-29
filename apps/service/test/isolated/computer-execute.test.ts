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
          await f.done('grant-refuse');
          const denied = await f.store.listExecutions('s');
          expect(denied.filter((e) => e.definitionId === 'shell.command')).toHaveLength(1);
          expect(denied.find((e) => e.definitionId === 'computer.execute')?.status).toBe('failed');
        }
        await f.submit('grant-computer');
        const card = await f.approve('shell.command', 'allow-computer', 'same_command');
        expect(card.request).toMatchObject({
          options: [
            { kind: 'once' },
            {
              kind: 'scope',
              contractId: 'builtin.gui.session',
              scope: { tool: 'computer.execute', app: 'Calculator' },
            },
          ],
        });
        await f.done('grant-computer');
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
        if (mode === 'auto') {
          f.a.command(
            'await computer.click({windowId:"w-0",state:"000000000000",name:"Delete"});await computer.status()',
          );
          await f.submit('grant-deny-desktop-click');
          await f.done('grant-deny-desktop-click');
          const after = await f.store.listExecutions('s');
          const gate = after.find((row) => row.definitionId === 'computer.action');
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
          await f.done('grant-invalid');
          const after = await f.store.listExecutions('s');
          expect(after.filter((e) => e.definitionId === 'shell.command')).toHaveLength(3);
          const failed = after.filter((e) => e.definitionId === 'computer.execute').at(-1);
          expect(failed?.status).toBe('failed');
          expect(JSON.stringify(failed?.result)).toContain('invalid_computer_arguments');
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
    40000,
  );
