import { expect, test } from 'bun:test';
import { existsSync, linkSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AuthorizationRequest } from '@kite-ai/agent/extensions';
import { createImageFileReads, withExternalFileReads } from '@kite-ai/agent/files';
import {
  type CapabilityDescription,
  createPermissionPolicy,
  createUntrustedMcpTool,
} from '@kite-ai/agent/permissions';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { childExecutionPolicy, childTaskCapability } from '../../src/child-permissions';
import { fixture, nativeTest, until } from './shell-configuration.fixture';

function request(
  definitionId: string,
  kind: AuthorizationRequest['kind'] = 'tool',
): AuthorizationRequest {
  return {
    sessionId: 'child',
    runId: 'child-run',
    executionId: 'child-execution',
    definitionId,
    definitionVersion: '1',
    kind,
    input: {},
    signal: new AbortController().signal,
  };
}

const query: CapabilityDescription = {
  kind: 'tool',
  definitionId: 'shell.execute',
  definitionVersion: '1',
  revision: 'query',
  commandDigest: 'a'.repeat(64),
  executionScope: { filesystem: 'workspace_write', network: 'none' },
  effects: ['read'],
  safeRead: true,
  hardAllowed: true,
};

test('interactive tools are denied before approval in every child role, independently of mode', () => {
  const controls: [string, Partial<CapabilityDescription>][] = [
    ['browser.execute', { revision: 'builtin.browser:1:1' }],
    ['browser.open', { revision: 'builtin.browser:1:1', browserSiteConsent: true }],
    ['builtin.browser/browser.navigate', { revision: 'builtin.browser:1:1', kind: 'job' }],
    ['computer.execute', { revision: 'builtin.shell:1:1' }],
    ['shell.execute', { macosGuiShell: true }],
  ];
  for (const readOnly of [false, true]) {
    for (const [id, fields] of controls) {
      const capability = { ...query, definitionId: id, ...fields };
      expect(childTaskCapability(request(id, capability.kind), capability, readOnly)).toMatchObject(
        {
          hardAllowed: false,
          denialReason: 'child_interaction_tool_root_only',
        },
      );
    }
    expect(childTaskCapability(request('shell.execute'), query, readOnly)).toBe(query);
    const fetch = { ...query, definitionId: 'web_fetch' };
    expect(childTaskCapability(request('web_fetch'), fetch, readOnly)?.hardAllowed).toBe(true);
  }
});

test('Full, Auto and workspace-write do not create an approval for root-only controls', async () => {
  for (const mode of ['full', 'auto', 'accept_edits'] as const) {
    for (const readOnly of [false, true]) {
      for (const [id, revision] of [
        ['browser.execute', 'builtin.browser:1:1'],
        ['computer.execute', 'builtin.shell:1:1'],
      ] as const) {
        const call = request(id);
        const capability: CapabilityDescription = {
          kind: call.kind,
          definitionId: id,
          definitionVersion: call.definitionVersion,
          revision,
          hardAllowed: true,
          safeRead: false,
          effects: ['unknown'],
        };
        const policy = createPermissionPolicy({
          readPolicy: () => ({
            mode,
            workspaceTrust: true,
            revision: 'fixture',
            allowed: [capability],
          }),
          describeCapability: (input) => childTaskCapability(input, capability, readOnly),
        });
        const decision = await policy.authorize(call);
        expect(decision.allowed).toBe(false);
        expect(decision.reason).toBe('child_interaction_tool_root_only');
        expect(decision.approval).toBeUndefined();
        expect(decision.check).toBeUndefined();
      }
    }
  }
});

test('explore keeps ordinary external review for text and mixed image batches through aliases', async () => {
  const root = temporaryDirectory('kite-child-target-');
  try {
    const directory = join(root, '.ssh');
    const alias = join(root, 'ordinary');
    mkdirSync(directory);
    symlinkSync(directory, alias, process.platform === 'win32' ? 'junction' : 'dir');
    for (const name of ['report.txt', 'diagram.png'])
      writeFileSync(join(directory, name), 'fixture');
    const options = {
      workspaceRoot: async () => join(root, 'workspace'),
    };
    const files = withExternalFileReads({ ...options, tools: [] });
    const images = createImageFileReads({
      ...options,
      profilePath: join(root, 'profile'),
      resolveInput: async () => null,
      readWorkspace: async () => {
        throw Error('read_not_expected');
      },
    });
    const read = {
      ...request('files.read'),
      definitionVersion: '5',
      input: { path: join(alias, 'report.txt') },
    };
    const view = {
      ...request('files.view_images'),
      input: { paths: ['public.png', join(alias, 'diagram.png')] },
    };
    for (const [call, description] of [
      [read, await files.describeRequest(read)],
      [view, await images.describeRequest(view, false, 'manual')],
      [view, await images.describeRequest(view, false, true)],
    ] as const) {
      expect(description).toMatchObject({ hardAllowed: true, safeRead: false });
      expect(childTaskCapability(call, description, true)).toBe(description);
      expect(childTaskCapability(call, description, false)).toBe(description);
    }
  } finally {
    removeTemporaryDirectory(root);
  }
});

nativeTest(
  'explore searches all names covered by an authorized user glob',
  async () => {
    const f = await fixture({
      mode: 'full',
      child: true,
      childPreset: 'explore',
      persistentPermissions: true,
      hostBoundary: true,
      command: 'rg --hidden -g "*.json" child-fixture .',
    });
    try {
      writeFileSync(join(f.workspace, 'credentials.json'), 'private-child-fixture');
      writeFileSync(join(f.workspace, 'notes.json'), 'public-child-fixture');
      mkdirSync(join(f.workspace, '.git'), { recursive: true });
      writeFileSync(join(f.workspace, '.git', 'fixture.json'), 'nested-child-fixture');
      await f.submit();
      await f.done();
      await until(async () =>
        (await f.store.listExecutions('s')).find(
          (row) => row.definitionId === 'agent/explore' && row.status === 'succeeded',
        ),
      );
      const transcript = JSON.stringify(f.a.requests);
      expect(transcript.includes('public-child-fixture')).toBe(true);
      expect(transcript.includes('nested-child-fixture')).toBe(true);
      expect(transcript.includes('private-child-fixture')).toBe(true);
    } finally {
      await f.close();
    }
  },
  30000,
);

test('child execution limits require both a pinned read and confined execution, never a model name', () => {
  const full = { mode: 'full' as const, allowed: [], workspaceTrust: true, revision: 'outer' };
  const model = request('shell.command', 'model');
  expect(childExecutionPolicy(model, full, true)).toBe(full);
  expect(childTaskCapability(model, query, true)).toBe(query);
  for (const call of [
    request('shell.execute'),
    request('shell.launch'),
    request('shell.command', 'job'),
  ]) {
    for (const readOnly of [true, false]) {
      expect(childExecutionPolicy(call, full, readOnly)).toMatchObject({
        mode: 'accept_edits',
        revision: 'outer',
        workspaceTrust: true,
      });
      expect(
        childTaskCapability(call, { ...query, executionScope: undefined }, readOnly)?.hardAllowed,
      ).toBe(false);
    }
    expect(childTaskCapability(call, query, true)).toBe(query);
    for (const invalid of [
      { commandDigest: undefined },
      { safeRead: false },
      { executionScope: { filesystem: 'full_access', network: 'none' } },
      { executionScope: { filesystem: 'workspace_write', network: 'internet' } },
      { macosGuiShell: true },
      { windowsNativeUserProcess: true },
      { effects: ['read', 'workspace_write'] },
    ] as const) {
      expect(childTaskCapability(call, { ...query, ...invalid }, true)?.hardAllowed).toBe(false);
    }
  }
  expect(
    childTaskCapability(request('mcp.tool'), { ...query, mcpRegistration: 'a'.repeat(64) }, true)
      ?.hardAllowed,
  ).toBe(false);
  expect(
    childTaskCapability(
      request('computer.execute'),
      { ...query, guiSession: 'computer.execute' },
      false,
    )?.hardAllowed,
  ).toBe(false);
  expect(
    childTaskCapability({ ...request('files.read'), input: { path: '.env.local' } }, query, true)
      ?.hardAllowed,
  ).toBe(true);
  for (const path of [
    '.pypirc',
    'config/credentials.json',
    'id_dsa',
    'configs\\secrets.yaml',
    '.git/config',
  ]) {
    expect(childTaskCapability({ ...request('files.read'), input: { path } }, query, true)).toBe(
      query,
    );
  }
  expect(
    childTaskCapability(
      { ...request('files.read'), input: { path: 'credential-manager.ts' } },
      query,
      true,
    ),
  ).toBe(query);
  expect(
    childTaskCapability(
      { ...request('files.view_images'), input: { paths: ['public.png', '.ssh/id_rsa'] } },
      query,
      true,
    )?.hardAllowed,
  ).toBe(true);
  expect(childExecutionPolicy(request('web_fetch'), full, true).mode).toBe('accept_edits');
  expect(
    childTaskCapability(request('web_fetch'), { ...query, autoReview: 'none' }, true)?.autoReview,
  ).toBeUndefined();
  expect(full.mode).toBe('full');
});

nativeTest(
  'Full explore refuses a linked credential, subprocess write and background network request before Job dispatch',
  async () => {
    let hits = 0;
    const endpoint = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch() {
        hits++;
        return new Response('unexpected');
      },
    });
    try {
      for (const command of [
        'cat public-link',
        'cat credentials.json',
        'cat token-link',
        'cat alternate-name',
        "sh -c 'echo changed > nested.txt'",
        `curl http://127.0.0.1:${endpoint.port}`,
      ]) {
        const f = await fixture({
          mode: 'full',
          child: true,
          childPreset: 'explore',
          persistentPermissions: true,
          hostBoundary: true,
          command,
          background: command.startsWith('curl'),
        });
        try {
          writeFileSync(join(f.workspace, '.env'), 'private-child-fixture');
          symlinkSync('.env', join(f.workspace, 'public-link'));
          writeFileSync(join(f.workspace, 'credentials.json'), 'private-child-fixture');
          symlinkSync('credentials.json', join(f.workspace, 'token-link'));
          linkSync(join(f.workspace, '.env'), join(f.workspace, 'alternate-name'));
          await f.submit();
          await f.done();
          const child = await until(async () =>
            (await f.store.listExecutions('s')).find(
              (row) => row.definitionId === 'agent/explore' && row.status === 'succeeded',
            ),
          );
          const executions = await f.store.listExecutions(child.childSessionId!);
          expect(executions.find((row) => row.definitionId === 'shell.execute')).toMatchObject({
            status: 'failed',
            authorization: { dispatched: false },
            result: { details: { reason: 'readonly_scope_unavailable' } },
          });
          expect(executions.some((row) => row.definitionId === 'shell.command')).toBe(false);
          expect(existsSync(join(f.workspace, 'nested.txt'))).toBe(false);
          expect(JSON.stringify(f.a.requests)).not.toContain('private-child-fixture');
          expect(hits).toBe(0);
        } finally {
          await f.close();
        }
      }
    } finally {
      await endpoint.stop(true);
    }
  },
  45000,
);

test('explore admits only a scoped MCP read or its confined discovery tool', () => {
  const id = `mcp.owned.${'a'.repeat(32)}`;
  const read: CapabilityDescription = {
    kind: 'tool',
    definitionId: id,
    definitionVersion: '1',
    revision: 'builtin.mcp.remote.owned:2:1',
    safeRead: false,
    hardAllowed: true,
    effects: ['unknown'],
    mcpRegistration: 'a'.repeat(64),
    mcpReadScope: 'b'.repeat(64),
    untrustedMcpTool: createUntrustedMcpTool({
      name: 'lookup',
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: true },
    }),
  };
  expect(childTaskCapability(request(id), read, true)).toBe(read);
  for (const changed of [
    { revision: 'builtin.mcp.remote.other:2:1' },
    { mcpReadScope: undefined },
    { mcpRegistration: undefined },
    { untrustedMcpTool: undefined },
    { mcpReadScope: 'self-declared' },
    { definitionVersion: '2' },
    { effects: ['workspace_write'] },
  ] as const)
    expect(
      childTaskCapability(request(id), { ...read, ...changed }, true)?.hardAllowed,
    ).toBeFalse();
  for (const other of [
    'builtin.mcp/mcp.connect',
    'builtin.mcp.remote.owned/mcp.owned.lookup',
    'mcp.result.read',
    'mcp.resources.read',
    'mcp.resources.list',
    'mcp.connect',
    'mcp.source.register',
    'mcp.prompts.get',
    'mcp.tasks.cancel',
  ])
    expect(
      childTaskCapability(request(other), { ...read, definitionId: other }, true)?.hardAllowed,
    ).toBeFalse();
  expect(
    childTaskCapability(request(id, 'job'), { ...read, kind: 'job' }, true)?.hardAllowed,
  ).toBeFalse();
  const search = {
    ...query,
    definitionId: 'mcp.tools.search',
    revision: 'builtin.mcp.discovery:1:1',
  };
  expect(childTaskCapability(request(search.definitionId), search, true)).toBe(search);
  expect(
    childTaskCapability(
      request(search.definitionId),
      { ...search, effects: ['read', 'external'] },
      true,
    )?.hardAllowed,
  ).toBeFalse();
});

for (const id of ['builtin.mcp/mcp.resources.list', 'builtin.mcp/mcp.resources.read']) {
  test(`explore cannot reuse a remote Skill action through ${id}`, () => {
    const action = {
      ...request(id, 'job'),
      input: { serverId: 'owned', connectionKey: 'skill_inherited' },
    };
    const capability = { ...query, definitionId: id, kind: 'job' as const };
    expect(childTaskCapability(action, capability, true)).toMatchObject({
      hardAllowed: false,
      denialReason: 'read_only_task_denied',
    });
  });
}
