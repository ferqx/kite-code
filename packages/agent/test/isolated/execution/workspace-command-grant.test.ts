import { expect, test } from 'bun:test';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { createRuntime } from '../../../src';
import type { Extension } from '../../../src/extensions';
import { type ApprovalOption, grantDigest } from '../../../src/permission-grants';
import { createPermissionPolicy } from '../../../src/permissions';
import { branchQuery } from '../../../src/permissions/shell-workspace-grant';
import { openSqliteStore } from '../../../src/sqlite';
import { createShellToolBehaviors } from '../../../src/tools/shell-approval';

const url = 'https://git.example.test/org/project.git';
const query = 'git ls-remote ' + url + ' HEAD';
const branch = 'git ls-remote ' + url + ' refs/heads/development';

test('workspace command accepts only a literal HTTPS repository and a single ref', () => {
  expect(branchQuery(query)).toBe(url);
  expect(branchQuery(branch)).toBe(url);
  for (const candidate of [
    query + ' && git push',
    query + ' >file',
    query + ' 2>/dev/null',
    query + '\n',
    query.replace('HEAD', '--upload-pack=foo'),
    query.replace('HEAD', 'refs/heads/*'),
    query.replace('https://', 'https://token@'),
    query.replace('https://', 'ssh://'),
    query.replace(' HEAD', ''),
    query.replace('git ls-remote', 'bash -c'),
  ])
    expect(branchQuery(candidate)).toBeUndefined();
});

const finish = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
} as const;
const call = (command: string): ModelEvent[] => [
  {
    type: 'tool_call',
    id: crypto.randomUUID(),
    name: 'shell.execute',
    arguments: JSON.stringify({ command }),
  },
  { ...finish, reason: 'tool_calls' },
];

test('trusted restricted lookup is reusable after cold reopen only within the approved repository, workspace and environment', async () => {
  const root = realpathSync(temporaryDirectory('kite-workspace-queries-'));
  const profile = { dataRoot: join(root, 'data'), profile: 'new' };
  let store = await openSqliteStore(profile);
  const principal = { expectedStoreId: (await store.getMetadata()).storeId, subjectId: 'owner' };
  const commands = [query, branch, query.replace('project.git', 'different.git'), branch, query];
  const model = createFixedModel(
    commands.flatMap((command, i) => (i < 2 ? [call(command), [finish]] : [call(command)])),
  );
  const effects: string[] = [];
  let environment = 'original';
  const shell: Extension = {
    id: 'builtin.shell',
    apiMajor: 1,
    version: '1',
    tools: [
      {
        id: 'shell.execute',
        version: '1',
        description: 'Record fixture requests without running a shell.',
        inputSchema: { type: 'object' },
        execute: async (input) => {
          effects.push((input as { command: string }).command);
          return { outcome: 'succeeded', content: 'recorded' };
        },
      },
    ],
  };
  const behavior = createShellToolBehaviors({
    extensions: [shell],
    snapshot: {},
    commandPrefix: async () => ({
      prefix: ['git', 'ls-remote'],
      environmentDigest: grantDigest(environment),
    }),
    commandDigest: (request) => grantDigest(request.input),
  })[0]!;
  const binding = { kind: 'tool' as const, definitionId: 'shell.execute', definitionVersion: '1' };
  const check = createPermissionPolicy({
    readPolicy: (request) => ({
      workspaceTrust: true,
      mode: 'accept_edits',
      revision: request.sessionId,
      allowed: [binding],
    }),
    describeCapability: async (request) => ({
      ...binding,
      revision: 'trusted',
      safeRead: false,
      hardAllowed: true,
      effects: ['network', 'process'],
      executionScope: { filesystem: 'workspace_write', network: 'internet' },
      commandDigest: grantDigest(request.input),
      grantOffers: await behavior.grantOffers!(request, 'accept_edits'),
      grantBehavior: {
        contractRef: behavior.contractRef,
        configurationDigest: behavior.configurationDigest,
      },
    }),
  });
  const open = () =>
    createRuntime({
      model,
      modelId: 'fixture',
      store,
      extensions: [shell],
      permissions: {
        ...check,
        async authorize(request) {
          if (request.kind === 'model') return { allowed: true, revision: 'model' };
          const decision = await check.authorize(request);
          const legacy = decision.grantOffers?.find(
            (o) => o.contractId === 'builtin.shell.workspace-command',
          );
          if (!legacy || !decision.approval || request.sessionId !== 'a') return decision;
          expect(
            decision.approval.options?.map((o) => (o.kind === 'scope' ? o.contractId : o.kind)),
          ).toEqual(['once', 'builtin.shell.exact-command']);
          // Restore an old card so the rest of this test exercises grandfathered grants.
          return {
            ...decision,
            approval: {
              ...decision.approval,
              options: [
                ...decision.approval.options!,
                { ...legacy, kind: 'scope' as const, optionId: 'scope-' + legacy.scopeDigest },
              ],
            },
          };
        },
      },
    });
  let runtime = open();
  const start = (commandId: string, sessionId = 'b') =>
    runtime.submitCommand({
      ...principal,
      sessionId,
      commandId,
      request: { kind: 'run.start', content: commandId },
    });
  const card = async (sessionId = 'b') => {
    for (let i = 0; i < 500; i++) {
      const { interactions } = await runtime.listInteractions({
        ...principal,
        sessionId,
        state: 'pending',
      });
      if (interactions[0]) return interactions[0];
      await Bun.sleep(10);
    }
    throw Error('missing_permission_card');
  };
  const done = (id: string) => runtime.waitForCommand(id, { timeoutMs: 5000 });
  try {
    await runtime.createWorkspace({
      expectedStoreId: principal.expectedStoreId,
      id: 'w',
      name: 'Test',
      rootUri: pathToFileURL(root).href,
    });
    for (const sessionId of ['a', 'b'])
      await runtime.createSession({
        ...principal,
        sessionId,
        workspaceId: 'w',
        title: sessionId,
        commandId: 'create-' + sessionId,
      });
    await start('first', 'a');
    const first = await card('a');
    const option = (first.request as unknown as { options: ApprovalOption[] }).options.find(
      (o) => o.kind === 'scope' && o.contractId === 'builtin.shell.workspace-command',
    )!;
    expect(option).toBeDefined();
    await runtime.answerInteraction({
      ...principal,
      presentationSessionId: 'a',
      interactionId: first.id,
      commandId: 'answer',
      expectedRevision: first.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: option.optionId },
    });
    await done('first');
    expect(effects).toEqual([query]);
    await runtime.close();
    await store.close();
    store = await openSqliteStore(profile);
    runtime = open();
    const user = { ...principal, sessionId: 'b' };
    const directory = await store.listPermissionGrants(user);
    expect(directory.items[0]?.grant.sessionId).toBe('a');
    await start('second');
    await done('second');
    expect(effects).toEqual([query, branch]);
    for (const name of ['target', 'environment', 'revoked']) {
      if (name === 'environment') environment = 'changed';
      if (name === 'revoked') {
        environment = 'original';
        await store.clearPermissionGrants({
          ...user,
          commandId: 'clear',
          ifRevision: directory.revision,
        });
        expect((await store.listPermissionGrants({ ...user, sessionId: 'a' })).items).toEqual([]);
      }
      await start(name);
      const pending = await card();
      await runtime.answerInteraction({
        ...principal,
        presentationSessionId: 'b',
        interactionId: pending.id,
        commandId: 'deny-' + name,
        expectedRevision: pending.revision,
        answer: { kind: 'approval', decision: 'deny' },
      });
      await done(name);
      expect(effects).toEqual([query, branch]);
    }
  } finally {
    await runtime.close();
    await store.close();
    removeTemporaryDirectory(root);
  }
}, 30000);
