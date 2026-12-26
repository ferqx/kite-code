import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspectGitCheckoutObservation } from '@kite-ai/agent/shell';
import { persistentWorktreeDirectory } from '../../../../tests/fixtures/worktree-filesystem';
import { NativeCaller } from '../../electron/native-caller';
import { attachAndSelectSession, client } from '../native-caller/fixture';
import { fixture } from '../native-tool-messages/fixture';

test('verified file receipt selects a detached checkout for Git worker, detail and folder without moving the session', async () => {
  const root = persistentWorktreeDirectory('activity-');
  const source = join(root, 'source');
  const target = join(root, 'work tree');
  mkdirSync(source);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: source, stdio: 'pipe' });
  git('init', '-b', 'main');
  mkdirSync(join(source, 'src'));
  writeFileSync(join(source, 'src/same.txt'), 'base\n');
  git('add', '.');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-m',
    'base',
  );
  git('worktree', 'add', '--detach', target, 'HEAD');
  writeFileSync(join(source, 'src/same.txt'), 'source only\n');
  const path = join(target, 'src/same.txt');
  writeFileSync(path, 'linked only\n');
  writeFileSync(join(target, 'example.txt'), 'example\n');
  const f = fixture();
  f.add('edit', 'succeeded', 'edit', 'files.edit');
  f.messages.get('call-edit')!.toolCalls![0]!.arguments = JSON.stringify({ path });
  const original = f.executions.get('execution-edit')!;
  const checkoutIdentity = inspectGitCheckoutObservation(source, target)?.checkoutIdentity;
  if (!checkoutIdentity) throw Error('missing_test_checkout_identity');
  f.executions.set(original.id, {
    ...original,
    definitionVersion: '2',
    toolCallId: 'repeated',
    toolInput: { path },
    authorization: { dispatched: true },
    result: {
      outcome: 'succeeded',
      content: 'original-edit',
      worktreeObservation: checkoutIdentity,
      details: { fileChange: { version: 1, path } },
    },
  });
  const port = client();
  const workspace = { id: 'w', rootUri: pathToFileURL(source).href };
  Object.assign(port, {
    getExecution: f.client.getExecution,
    getRun: async () => ({
      id: 'edit',
      sessionId: 's',
      originStoreId: 'store',
      configuration: { tools: [{ id: 'files.edit', version: '2', extensionId: 'builtin.files' }] },
    }),
    listAllWorkspaces: async () => [workspace],
    getWorkspace: async () => workspace,
    getSessionExecutionRoot: async () => ({
      storeId: 'store',
      sessionId: 's',
      workspaceId: 'w',
      rootUri: workspace.rootUri,
      revision: '0',
    }),
  });
  const caller = new NativeCaller(
    port,
    () => {},
    undefined,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    true,
  );
  try {
    const state = await attachAndSelectSession(caller, 's');
    const generation = state.generation,
      viewSelection = state.selection!.viewSelection!;
    caller.observedMessages = f.messages;
    const result = await caller.toolMessages.list({
      method: 'toolMessages.list',
      generation,
      viewSelection,
      historyEpoch: caller.historyEpoch,
      readId: crypto.randomUUID(),
      messageIds: ['edit'],
    });
    const env = result.entries[0]?.shellExecutionEnvironment;
    expect(env).toMatchObject({
      cwd: realpathSync(target),
      branch: null,
      rootUri: pathToFileURL(target).href,
    });
    const side = env!.checkout!;
    expect(side).toStartWith('activity-');
    const request = {
      generation,
      viewSelection,
      method: 'workspaceChanges.list' as const,
      readId: 'activity',
      side,
    };
    const page = await caller.workspaceChanges.list(request);
    expect(page).toMatchObject({
      side,
      detached: true,
      executionRootRevision: side,
      lineTotals: { added: 2, removed: 1 },
    });
    const entry = page.entries.find((e) => e.path === 'src/same.txt')!;
    const detail = await caller.workspaceChanges.detail(
      generation,
      'detail',
      entry.changeId,
      page.readId,
      side,
    );
    expect(detail.text).toContain('linked only');
    expect(detail.text).not.toContain('source only');
    const folder = {
      method: 'workspace.openFolder' as const,
      generation,
      viewSelection,
      executionRootRevision: side,
    };
    expect(caller.workspaceFolderPath(folder)).toBe(target);
    expect(caller.workspaceFolderPath({ ...folder, executionRootRevision: '0' })).toBe(source);
    const next = await caller.workspaceChanges.list({
      ...request,
      readId: 'unbound',
      side: undefined,
    });
    expect(next.branch).toBe('main');
    expect(next.entries).toHaveLength(1);
    git('worktree', 'move', target, join(root, 'moved'));
    expect(() => caller.workspaceFolderPath(folder)).toThrow();
    const failure = await caller.workspaceChanges
      .list({ ...request, readId: 'stale' })
      .catch((error) => error);
    expect(failure).toBeInstanceOf(Error);
  } finally {
    await caller.close();
  }
}, 15000);
