import { expect, mock, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDesktopAssets } from '../../scripts/build-desktop-assets';
import { desktopRuntime } from '../../src/desktop-runtime';
import { buildTraceEngineAssets } from '../../src/trace-extensions/engine/build-assets';

if (process.argv[2] === '--fixture') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-windows-computer-')));
  try {
    const assets = await buildTraceEngineAssets(join(root, 'engine'));
    const trace = await import('../../src/trace-runtime');
    mock.module('../../src/trace-runtime', () => ({
      ...trace,
      selectTraceRuntimeAssetPaths: () => ({ engine: assets.directory }),
    }));
    const { fixture } = await import('./shell-configuration.fixture');
    buildDesktopAssets(root);
    const cli = desktopRuntime(join(root, 'service.js'))!;
    expect(cli.desktopCliDigest).toBeTruthy();
    for (const [mode, review] of [
      ['full', 'approve_once'],
      ['auto', 'approve_once'],
      ['auto', 'reject'],
    ] as const) {
      const f = await fixture({
        mode,
        review,
        hostBoundary: true,
        desktopCli: cli.desktopCli,
        desktopCliDigest: cli.desktopCliDigest,
        persistentPermissions: true,
        computer: true,
        command: 'await computer.status(); "status-checked"',
      });
      try {
        await f.submit('windows-computer');
        const card = await f.card('computer.execute');
        expect(card.request).toMatchObject({
          policy: { guiTarget: { requestedApp: 'Calculator', app: 'CalculatorApp' } },
          options: [
            {
              kind: 'scope',
              presentation: { label: '允许操作此应用' },
              contractId: 'builtin.gui.session',
              scope: { tool: 'computer.execute', app: 'CalculatorApp' },
            },
          ],
        });
        expect(f.a.reviews).toHaveLength(0);
        if (review === 'reject') {
          await f.runtime.answerInteraction({
            ...f.base,
            presentationSessionId: 's',
            commandId: 'deny',
            interactionId: card.id,
            expectedRevision: card.revision,
            answer: { kind: 'approval', decision: 'deny' },
          });
        } else await f.approve('computer.execute', 'grant', 'same_command');
        await f.done('windows-computer');

        const rows = await f.store.listExecutions('s');
        expect(rows.filter((e) => e.definitionId.startsWith('shell.'))).toHaveLength(0);
        const tool = rows.find((e) => e.definitionId === 'computer.execute');
        expect(f.a.reviews).toHaveLength(0);
        if (review === 'reject') {
          expect(tool).toMatchObject({
            status: 'failed',
            result: { details: { adapterAttempted: false, dispatchCommitted: false } },
          });
          continue;
        }
        expect(tool?.status).toBe('succeeded');
        expect(JSON.stringify(tool?.result)).toContain('status-checked');
        await f.submit('next');
        await f.done('next');
        expect(
          (await f.store.listExecutions('s')).filter(
            (e) => e.definitionId === 'computer.execute' && e.status === 'succeeded',
          ),
        ).toHaveLength(2);
        expect(f.a.reviews).toHaveLength(0);
      } finally {
        await f.close();
      }
    }
    const legacy = await fixture({
      mode: 'full',
      hostBoundary: true,
      desktopCli: cli.desktopCli,
      desktopCliDigest: cli.desktopCliDigest,
      persistentPermissions: true,
      command: '& $env:KITE_AGENT_DESKTOP status',
    });
    try {
      await legacy.submit('legacy-shell');
      await legacy.done('legacy-shell');
      const rows = await legacy.store.listExecutions('s');
      expect(rows.filter((e) => e.definitionId === 'shell.command')).toHaveLength(0);
      const denied = rows.find((e) => e.definitionId === 'shell.execute');
      expect(denied).toMatchObject({
        status: 'failed',
        result: {
          details: {
            adapterAttempted: false,
            dispatchCommitted: false,
            reason: 'computer_tool_required',
          },
        },
      });
    } finally {
      await legacy.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
} else
  (process.platform === 'win32' && process.arch === 'x64' ? test : test.skip)(
    'Windows computer_execute uses the verified helper without creating Shell executions',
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
