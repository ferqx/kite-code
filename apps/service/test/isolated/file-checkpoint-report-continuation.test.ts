import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FileCheckpoint, FileCheckpointPreview } from '@kite-ai/agent/files';
import { selectProfile } from '@kite-ai/agent/profile';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { launchPairedService } from '../../src/paired';
import { routeId } from '../../src/user-configuration';
import { ownedUserConfiguration } from '../fixtures/user-configuration-fixture';

async function until<T>(read: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw Error('report_checkpoint_fixture_deadline');
    await Bun.sleep(10);
  }
}

test.each([
  false,
  true,
])('actual report continuation uses its original selected human checkpoint (intervening work: %s)', async (intervening) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-report-file-checkpoint-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const path = join(workspace, 'report.txt');
  const csv = join(workspace, 'exports', 'report.csv');
  const before = 'shop,amount\r\n广州,2.50\r\n';
  const draft = 'shop,amount\r\n广州,2.50\r\n深圳,pending\r\n';
  const after = 'shop,amount\r\n广州,2.50\r\n深圳,1.20\r\n';
  writeFileSync(path, before);
  const childGate = Promise.withResolvers<void>();
  const counts = { parent: 0, child: 0, report: 0, other: 0 };
  const assignment = 'RECONCILE_CHILD_ASSIGNMENT';
  const report = 'RECONCILE_CHILD_RESULT: 深圳,1.20';
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as {
        messages: { role: string; content: string | null }[];
      };
      const messages = body.messages.filter((message) => message.role === 'user');
      let content = 'Complete';
      let call: { name: string; arguments: string } | undefined;
      const read = () => ({ name: 'read_file', arguments: JSON.stringify({ path: 'report.txt' }) });
      const write = (contents: string, path = 'report.txt') => ({
        name: 'write_file',
        arguments: JSON.stringify({ path, content: contents }),
      });
      // The closing report includes both the result and the original assignment in its scope.
      if (messages.some((message) => message.content === assignment)) {
        counts.child++;
        await childGate.promise;
        content = report;
      } else if (messages.some((message) => message.content?.includes(report))) {
        const step = ++counts.report;
        if (step === 1) call = read();
        if (step === 2) call = write(after);
        if (step === 3) call = write(after, 'exports/report.csv');
      } else if (messages.some((message) => message.content?.startsWith('INDEPENDENT_WORK'))) {
        counts.other++;
      } else {
        const step = ++counts.parent;
        if (step === 1) call = read();
        if (step === 2) call = write(draft);
        if (step === 3)
          call = {
            name: 'spawn_agent',
            arguments: JSON.stringify({ task_name: '深圳', message: assignment }),
          };
      }
      const index = Object.values(counts).reduce((sum, count) => sum + count, 0);
      const delta = call
        ? { tool_calls: [{ index: 0, id: `call-${index}`, type: 'function', function: call }] }
        : { content };
      const frame = (part: unknown, finishReason: string | null) =>
        `data: ${JSON.stringify({ id: `files-${index}`, object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta: part, finish_reason: finishReason }] })}\n\n`;
      return new Response(
        `${frame(delta, null)}${frame({}, call ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
        {
          headers: { 'content-type': 'text/event-stream' },
        },
      );
    },
  });
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  const configuration = ownedUserConfiguration(join(root, 'home'));
  privateDirectory(profile.profilePath);
  writeFileSync(
    configuration.path,
    JSON.stringify({
      agent: {
        tools: { mode: 'selected', include: ['task.spawn', 'files.read', 'files.write'] },
      },
      providers: {
        local: {
          type: 'openai-compatible',
          baseURL: `${provider.url.href}v1`,
          models: { fixed: {} },
        },
      },
    }),
  );
  const launch = (id: string) =>
    launchPairedService({
      entrypoint: join(import.meta.dir, '../../src/main.ts'),
      spawnChild: configuration.spawnChild,
      profile,
      instanceId: id,
      buildId: 'default-report-file-checkpoint',
      apiMajor: 1,
      requiredCapabilities: ['extension_queries', 'extensions_actions', 'model_inputs'],
    });
  let service: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    service = await launch('live');
    const client = service.client;
    const storeId = service.bootstrap.storeId!;
    await client.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      rootUri: pathToFileURL(workspace).href,
      name: 'Owned',
    });
    await client.createSession({
      expectedStoreId: storeId,
      commandId: 'create',
      sessionId: 's',
      workspaceId: 'w',
      title: 'Monthly report',
    });
    const mode = await client.getPermissionMode('s', { storeId });
    expect(
      (
        await client.setPermissionMode('s', {
          expectedStoreId: storeId,
          commandId: 'mode',
          mode: 'full',
          ifRevision: mode.revision,
          makeDefault: false,
          ifDefaultRevision: mode.defaultRevision,
        })
      ).state,
    ).toBe('applied');
    const trust = await client.getWorkspaceTrust('w', { storeId });
    expect(
      (
        await client.setWorkspaceTrust('w', {
          expectedStoreId: storeId,
          commandId: 'trust',
          trusted: true,
          canonicalIdentity: trust.canonicalIdentity,
          externalReadScopeDigest: trust.externalReadScopeDigest,
          ifRevision: trust.revision,
        })
      ).state,
    ).toBe('applied');
    const attachmentBytes = Buffer.from('Original owned file with refund notes\r\n');
    const attachment = await client.uploadInputFile(
      's',
      {
        expectedStoreId: storeId,
        id: 'ref',
        name: '账单备注.txt',
        mediaType: 'text/plain',
        size: String(attachmentBytes.length),
        hash: createHash('sha256').update(attachmentBytes).digest('hex'),
      },
      new Response(attachmentBytes).body!,
    );
    await client.prepareWorkingInputs({
      expectedStoreId: storeId,
      targetSessionId: 's',
      commandId: 'work',
      files: [attachment],
    });
    const run = async (commandId: string, prompt: string, files = false) => {
      await client.startRun('s', {
        expectedStoreId: storeId,
        commandId,
        kind: 'run.start',
        modelId: routeId('local', 'fixed'),
        content: prompt,
        ...(files ? { files: [attachment] } : {}),
      });
      const command = await until(async () => {
        const current = await client.getCommand(commandId);
        return current.status === 'applied' ? current : undefined;
      });
      const { runId } = command.receipt as { runId: string };
      return until(async () => {
        const current = await client.getRun(runId);
        return current.isActive ? undefined : current;
      });
    };
    const originalRun = await run('work', '核对两家门店的合计并保存为项目里的 CSV。', true);
    expect(originalRun.status).toBe('completed');
    expect(readFileSync(path, 'utf8')).toBe(draft);
    if (intervening)
      expect((await run('other', 'INDEPENDENT_WORK 请单独核对另一月份。')).status).toBe(
        'completed',
      );
    childGate.resolve();
    const continuation = await until(async () => {
      const view = await client.getView('s');
      return view.runs.find(
        (entry) => entry.originCommandId.startsWith('report-') && !entry.isActive,
      );
    });
    expect(continuation.id).not.toBe(originalRun.id);
    expect(continuation.status, JSON.stringify(continuation)).toBe('completed');
    const view = await client.getView('s');
    const tool = view.executions.find(
      (entry) => entry.runId === continuation.id && entry.definitionId === 'files.write',
    );
    expect(tool?.status, JSON.stringify({ tool, counts })).toBe(
      intervening ? 'failed' : 'succeeded',
    );
    if (intervening)
      expect(JSON.stringify(tool?.result)).toContain('checkpoint_model_boundary_conflict');
    expect(readFileSync(path, 'utf8')).toBe(intervening ? draft : after);
    const [catalog] = await client.queryExtension('s', 'builtin.files', 'files.checkpoints', {});
    const { items } = catalog?.payload as unknown as { items: { checkpoint: FileCheckpoint }[] };
    expect(items).toHaveLength(1);
    const checkpoint = items[0]!.checkpoint;
    expect(checkpoint.boundary.runId).toBe(originalRun.id);
    const trigger = view.messages.find(
      (message) => message.id === checkpoint.boundary.triggerMessageId,
    )!;
    expect(trigger.runId).toBe(originalRun.id);
    expect(trigger.files).toEqual([attachment]);
    expect(counts).toEqual({ parent: 4, child: 1, report: 4, other: intervening ? 1 : 0 });
    if (intervening) return;
    const detail = async (active: typeof client, session: string) => {
      const [row] = await active.queryExtension(
        session,
        'builtin.files',
        'files.checkpoint.detail',
        { pointId: checkpoint.id },
      );
      return row?.payload as unknown as FileCheckpointPreview;
    };
    const preview = await detail(client, 's');
    expect(preview.files).toMatchObject([
      { path: 'exports/report.csv', status: 'remove', original: null },
      {
        path: 'report.txt',
        status: 'restore',
        original: {
          hash: createHash('sha256').update(before).digest('hex'),
        },
      },
    ]);
    const boundary = view.messages.at(-1)!;
    const fork = await client.forkSession('s', {
      expectedStoreId: storeId,
      commandId: 'fork',
      expectedContextSelectionId: view.session.contextSelectionId,
      boundary: { messageId: boundary.id, seq: boundary.seq },
      newSessionId: 'fork',
      title: 'Selected report',
    });
    expect(fork.command.status).toBe('applied');
    await service.close();
    service = await launch('cold');
    expect(await detail(service.client, 's')).toEqual(preview);
    expect(await detail(service.client, 'fork')).toEqual(preview);
    const reselection = await service.client.rewind('s', {
      expectedStoreId: storeId,
      commandId: 'keep-selected',
      expectedContextSelectionId: view.session.contextSelectionId,
      boundary: { messageId: boundary.id, seq: boundary.seq },
    });
    expect(reselection.selection.id).not.toBe(view.session.contextSelectionId);
    expect(await detail(service.client, 's')).toEqual(preview);
    const retired = await service.client.deleteSession('s', {
      expectedStoreId: storeId,
      commandId: 'retire',
      ifRevision: (await service.client.getView('s')).session.controlRevision,
    });
    expect(retired.session.deletedAt).not.toBeNull();
    expect(await detail(service.client, 'fork')).toEqual(preview);
    expect(counts).toEqual({ parent: 4, child: 1, report: 4, other: 0 });
    expect(readFileSync(path, 'utf8')).toBe(after);
    expect(readFileSync(csv, 'utf8')).toBe(after);
    const cold = service.client;
    await cold.invokeExtension('fork', {
      expectedStoreId: storeId,
      commandId: 'restore',
      kind: 'extension.invoke',
      extensionId: 'builtin.files',
      actionId: 'files.checkpoint.restore',
      definitionVersion: '1',
      input: { checkpointId: checkpoint.id, restoreId: 'approved-restore' },
    });
    const card = await until(async () =>
      (
        await cold.listInteractions('fork', {
          storeId,
          state: 'pending',
          limit: 20,
        })
      ).interactions.find(
        ({ definitionId }) => definitionId === 'builtin.files/files.checkpoint.restore',
      ),
    );
    expect(card.runId).toBeNull();
    expect(readFileSync(path, 'utf8')).toBe(after);
    expect(readFileSync(csv, 'utf8')).toBe(after);
    await cold.answerInteraction('fork', card.id, {
      expectedStoreId: storeId,
      commandId: 'approve',
      expectedRevision: card.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    });
    const restored = await until(async () => {
      const execution = await cold.getExecution(card.executionId!);
      return ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(execution.status)
        ? execution
        : undefined;
    });
    expect(restored.status, JSON.stringify(restored)).toBe('succeeded');
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(existsSync(csv)).toBe(false);
    expect(counts).toEqual({ parent: 4, child: 1, report: 4, other: 0 });
  } finally {
    childGate.resolve();
    await service?.close();
    await provider.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
