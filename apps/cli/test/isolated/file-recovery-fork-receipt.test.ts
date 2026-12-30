import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectProfile } from '@kite-ai/agent/profile';
import { launchPairedService } from '@kite-ai/service/paired';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { routeId } from '../../../service/src/user-configuration';
import { ownedUserConfiguration } from '../../../service/test/fixtures/user-configuration-fixture';
import { lookupManagementOutcome, submitManagement } from '../../src/session-management';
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
test('actual default Files rebuild Fork false receipt is applied and cold original lookup stays accurate', async () => {
  const root = realpathSync(temporaryDirectory('kite-cli-file-fork-'));
  const workspace = join(root, 'workspace'),
    home = join(root, 'home');
  mkdirSync(workspace);
  privateDirectory(home);
  const userConfiguration = ownedUserConfiguration(home);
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
    const firstView = await client.getView('s');
    const firstFork = await client.forkSession('s', {
      expectedStoreId: storeId,
      commandId: 'first-fork',
      expectedContextSelectionId: firstView.session.contextSelectionId,
      newSessionId: 'parent-fork',
      title: 'Actual first Files snapshot',
    });
    expect(
      firstFork.namespaceReport?.some(
        (r) => r.extensionId === 'builtin.files' && r.mode === 'rebuild',
      ),
    ).toBe(true);
    const view = await client.getView('parent-fork');
    const intent = {
      kind: 'session.fork' as const,
      sessionId: 'parent-fork',
      request: {
        expectedStoreId: storeId,
        commandId: 'fork',
        expectedContextSelectionId: view.session.contextSelectionId,
        newSessionId: 'forked',
        title: 'Forked Files',
      },
    };
    const options = { client, write(_line: string) {} };
    const result = await submitManagement(intent, options);
    expect(result.status).toBe('applied');
    const receipt = result.command!.receipt as {
      omittedExtensionState: boolean;
      namespaceReport: { extensionId: string; mode: string; rebuilt: number }[];
    };
    expect(receipt.omittedExtensionState).toBe(false);
    expect(
      receipt.namespaceReport.some(
        (r) => r.extensionId === 'builtin.files' && r.mode === 'rebuild' && r.rebuilt > 0,
      ),
    ).toBe(true);
    expect(result.omittedExtensionState).toBeUndefined();
    expect((await lookupManagementOutcome(intent, options)).status).toBe('applied');
    expect(await client.getCommand('fork')).toEqual(result.command!);
    for (const changed of [
      { ...receipt, omittedExtensionState: 'false' },
      { ...receipt, namespaceReport: undefined },
      { ...receipt, namespaceReport: [...receipt.namespaceReport, ...receipt.namespaceReport] },
      {
        ...receipt,
        namespaceReport: receipt.namespaceReport.map((r) => ({ ...r, unexpected: true })),
      },
    ]) {
      const invalid = Object.create(client) as typeof client;
      invalid.getCommand = async () =>
        ({ ...result.command!, receipt: changed }) as typeof result.command & {};
      expect((await lookupManagementOutcome(intent, { ...options, client: invalid })).status).toBe(
        'outcome_unknown',
      );
    }
    expect(provider.calls()).toBe(3);
    expect(readFileSync(file, 'utf8')).toBe('actual changed bytes\r\n');
  } finally {
    await service.close();
    provider.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 40000);
