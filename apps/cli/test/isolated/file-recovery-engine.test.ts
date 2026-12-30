import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectProfile } from '@kite-ai/agent/profile';
import { acquireProfileAccess, acquireProfileDataLock } from '@kite-ai/agent/profile-access';
import { launchPairedService } from '@kite-ai/service/paired';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { routeId } from '../../../service/src/user-configuration';
import { ownedUserConfiguration } from '../../../service/test/fixtures/user-configuration-fixture';
import { createFileRecoveryPort } from '../../host/file-recovery';
import { openFileRecoveryJournal } from '../../host/file-recovery-intents';
import { fileRecoveryProvider } from '../fixtures/file-recovery-provider';

async function until<T>(read: () => Promise<T>, matches: (value: T) => boolean) {
  const deadline = Date.now() + 20000;
  for (;;) {
    const value = await read();
    if (matches(value)) return value;
    if (Date.now() > deadline) throw Error('file_fork_receipt_deadline');
    await Bun.sleep(5);
  }
}
test('actual default file recovery engine seals both legs before POST and cold lookup cannot start Fork', async () => {
  const root = realpathSync(temporaryDirectory('kite-cli-file-fork-'));
  const workspace = join(root, 'workspace');
  const userConfiguration = ownedUserConfiguration(join(root, 'home'));
  mkdirSync(workspace);
  const file = join(workspace, 'original.txt');
  writeFileSync(file, 'original bytes\r\n');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const provider = fileRecoveryProvider();
  writeFileSync(
    userConfiguration.path,
    JSON.stringify({
      providers: {
        fixed: {
          type: 'openai-compatible',
          baseURL: `${provider.url.href}v1`,
          models: { fixed: {} },
        },
      },
      agent: {
        tools: { mode: 'selected', include: ['files.read', 'files.write'] },
      },
    }),
  );
  const service = await launchPairedService({
    entrypoint: join(import.meta.dir, '../../../service/src/main.ts'),
    profile,
    instanceId: 'owned',
    buildId: 'file-fork-receipt',
    apiMajor: 1,
    requiredCapabilities: ['extensions_actions', 'extension_queries'],
    spawnChild: userConfiguration.spawnChild,
  });
  try {
    const client = service.client,
      storeId = service.bootstrap.storeId!;
    await client.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'owned',
      rootUri: pathToFileURL(workspace).href,
    });
    await client.createSession({
      expectedStoreId: storeId,
      commandId: 'create',
      sessionId: 's',
      workspaceId: 'w',
      title: 'original',
    });
    const mode = await client.getPermissionMode('s', { storeId });
    await client.setPermissionMode('s', {
      expectedStoreId: storeId,
      commandId: 'mode',
      mode: 'full',
      ifRevision: mode.revision,
      makeDefault: false,
      ifDefaultRevision: mode.defaultRevision,
    });
    const trust = await client.getWorkspaceTrust('w', { storeId });
    await client.setWorkspaceTrust('w', {
      expectedStoreId: storeId,
      commandId: 'trust',
      trusted: true,
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
      ifRevision: trust.revision,
    });
    await client.startRun('s', {
      modelId: routeId('fixed', 'fixed'),
      expectedStoreId: storeId,
      commandId: 'work',
      kind: 'run.start',
      content: 'Read and change the original file.',
    });
    const command = await until(
      () => client.getCommand('work'),
      (c) => c.status === 'applied',
    );
    const runId = (command.receipt as { runId: string }).runId;
    expect(
      (
        await until(
          () => client.getRun(runId),
          (r) => !r.isActive,
        )
      ).status,
    ).toBe('completed');
    expect(readFileSync(file, 'utf8')).toBe('actual changed bytes\r\n');
    const access = acquireProfileAccess(profile);
    const journal = openFileRecoveryJournal({
      access,
      acquireWriteLock: () => acquireProfileDataLock(access, 'tui_private'),
    });
    try {
      const port = createFileRecoveryPort({ client, journal });
      const points = await port.listPoints('s');
      expect(points.payload.items.length).toBe(1);
      const point = points.payload.items[0]!.checkpoint.id;
      const detail = await port.readPoint('s', point);
      expect(detail.preview.payload.files[0]!.status).toBe('restore');
      const initial = await port.begin('s', point, 'both');
      expect(initial.code!.phase).toBe('not_started');
      expect(initial.fork!.phase).toBe('not_started');
      expect(
        JSON.parse(readFileSync(join(profile.profilePath, 'ui/file-recovery-intents.json'), 'utf8'))
          .records[0],
      ).toEqual(initial);
      let current = await port.continue(initial);
      current = await until(
        async () => {
          const command = await client.getCommand(initial.code!.request.commandId);
          const executions = (await client.getView('s')).executions;
          const actionId = (command.receipt as { executionId?: string })?.executionId;
          const card = (
            await client.listInteractions('s', { storeId, state: 'pending' })
          ).interactions.find(
            (i) =>
              i.executionId === actionId ||
              executions.find((e) => e.id === i.executionId)?.parentExecutionId === actionId,
          );
          if (card)
            await client.answerInteraction(card.presentationSessionId, card.id, {
              expectedStoreId: card.originStoreId,
              commandId: 'restore-answer',
              expectedRevision: card.revision,
              answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
            });
          return port.lookup(current);
        },
        (i) => i.code!.phase === 'succeeded' || i.code!.phase === 'failed',
      );
      if (current.code!.phase === 'unknown')
        console.error(
          JSON.stringify({
            intent: current,
            command: await client.getCommand(initial.code!.request.commandId),
            status: await client.getFileRestoreStatus(
              's',
              point,
              (initial.code!.request.input as { restoreId: string }).restoreId,
            ),
          }),
        );
      expect(current.code!.phase).toBe('succeeded');
      expect(current.fork!.phase).toBe('not_started');
      expect(readFileSync(file, 'utf8')).toBe('original bytes\r\n');
      const cold = await port.lookup(current);
      expect(cold.fork!.phase).toBe('not_started');
      const done = await port.continue(cold);
      expect(done.fork!.phase).toBe('succeeded');
      expect((await port.continue(done)).fork!.phase).toBe('succeeded');
      expect((await client.getView(done.fork!.request.newSessionId)).session.id).toBe(
        done.fork!.request.newSessionId,
      );
      expect(provider.calls()).toBe(3);
    } finally {
      journal.close();
      access.lock.release();
    }
  } finally {
    await service.close();
    provider.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 40000);
