import { expect, mock, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { managedPluginMcpServerId } from '@kite-ai/agent/mcp-entry';
import type {
  AgentClient,
  CallerCommandRequest,
  Command,
  Message,
  Run,
  SkillCataloguePage,
  UserSkillCataloguePage,
} from '@kite-ai/client';
import { ClientError, canonicalCallerCommandRequest } from '@kite-ai/client';
import { managedPluginSkillId } from '@kite-ai/service/agent-plugins';
import { callerDigest, callerTextDigest } from '../../electron/caller-journal';
import { nativeDisplayPreferences } from '../../electron/model-preference';
import type { NativeAgentPluginPorts, StoredPlugin } from '../../electron/native-agent-plugins';
import { NativeCaller } from '../../electron/native-caller';
import { decodeNativeRequest } from '../../electron/native-ipc';
import type { NativeRequest, NativeState } from '../../src/native-bridge';
import { sharedProjectlessWorkspaceId } from '../../src/native-projectless';
import {
  isWorkspaceDisplayName,
  maxWorkspaceNameBytes,
} from '../../src/native-workspace-name-policy';
import { backgroundItem } from '../background-item.fixture';
import { sessionChange } from '../native-change.fixture';
import { memoryPrivateData } from '../private-data.fixture';
import {
  client,
  expectLegacyBrowserScope,
  legacyBrowserScope,
  waitForCallerState,
} from './fixture';

export function registerSelectionTests() {
  test('restored selection joins a refresh started while the initial Git branch is loading', async () => {
    const connection = client();
    connection.serverInfo!.capabilities.push('session_state');
    connection.getSessionState = (id) => connection.getView(id);
    const branch = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    const caller = new NativeCaller(connection, () => {});
    try {
      await caller.invoke({ method: 'attach' });
      const original = connection.getView.bind(connection);
      caller.prepareWorkspaceBranch = async () => {
        connection.getView = async (id) => {
          entered.resolve();
          await ready.promise;
          return original(id);
        };
        await branch.promise;
      };
      const selection = caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
      await waitForCallerState(caller, (state) => state.selection?.session.id === 's');
      caller.scheduleSelectionRefresh(caller.observer!.signal);
      await entered.promise;
      branch.resolve();
      await Bun.sleep(0);
      ready.resolve();
      const selected = (await selection) as NativeState;
      expect(selected.selection?.session.id).toBe('s');
      expect(selected.selection?.viewLoading).toBe(false);
    } finally {
      branch.resolve();
      ready.resolve();
      await caller.close();
    }
  });

  test('prompt references include available skills and preserve verified sources when filtering', async () => {
    const connection = client();
    const skills = [
      ['code-simplification', 'code-simplification', 'workspace'],
      ['browser-use', 'browser-use', 'builtin'],
      ['computer-use', 'computer-use', 'builtin'],
      ['document-before-commit', 'document-before-commit', 'workspace'],
      ['kite.skill-creator', 'skill-creator', 'builtin'],
      ['kite.skill-installer', 'skill-installer', 'builtin'],
      ['legacy', 'legacy-skill', undefined],
      ['office.docx', 'docx', 'builtin'],
      ['office.pdf', 'pdf', 'builtin'],
      ['office.pptx', 'pptx', 'builtin'],
      ['office.xlsx', 'xlsx', 'builtin'],
      ['user-skill.xlsx', 'xlsx', 'user'],
    ] as const;
    const entries: SkillCataloguePage['entries'] = skills.map(([id, name, source]) => ({
      id,
      name,
      source:
        source === 'workspace'
          ? { scope: 'project', origin: '.agents' }
          : source === 'user'
            ? { scope: 'user', origin: '.kite-code' }
            : source === 'builtin'
              ? null
              : undefined,
      description: null,
      version: 'a'.repeat(64),
      enabled: true,
      state: 'available',
      reason: null,
      requiredCapabilities: [],
      missingCapabilities: [],
    }));
    connection.listAllSkills = async (workspaceId, options) => ({
      version: 1,
      storeId: options.storeId,
      workspaceId,
      revision: 'b'.repeat(64),
      availability: 'available',
      reason: null,
      entries: [
        ...entries,
        {
          ...entries[0]!,
          id: 'disabled-skill',
          name: 'disabled-skill',
          enabled: false,
          state: 'disabled',
        },
        {
          ...entries[0]!,
          id: 'unavailable-skill',
          state: 'unavailable',
          reason: 'skill_capability_missing',
          requiredCapabilities: ['files.write'],
          missingCapabilities: ['files.write'],
        },
      ],
      nextAfterId: null,
      complete: true,
    });
    const caller = new NativeCaller(connection, () => {});
    try {
      await caller.invoke({ method: 'attach' });
      const globalRequest = {
        method: 'input.references.search',
        generation: 1,
        expectedStoreId: 'store',
        sessionId: 'new-conversation',
        query: 'xlsx',
      } as const;
      const readUser = mock<AgentClient['listUserSkills']>(async (options) => {
        const pageEntries = entries.flatMap<UserSkillCataloguePage['entries'][number]>((entry) =>
          !options.afterId && entry.source === null
            ? [{ ...entry, source: null }]
            : options.afterId && entry.source?.scope === 'user'
              ? [{ ...entry, source: { ...entry.source, scope: 'user' as const } }]
              : [],
        );
        if (options.afterId && options.revision !== 'b'.repeat(64))
          throw new ClientError('skill_catalogue_changed');
        return {
          version: 1,
          scope: 'user',
          storeId: options.storeId,
          revision: 'b'.repeat(64),
          availability: 'available',
          reason: null,
          entries: pageEntries,
          nextAfterId: options.afterId ? null : 'office.xlsx',
          complete: Boolean(options.afterId),
        };
      });
      connection.listUserSkills = readUser;
      const readWorkspace = spyOn(connection, 'listAllSkills');
      expect(await caller.invoke(decodeNativeRequest(globalRequest))).toEqual({
        kind: 'input.references.search',
        entries: [
          { kind: 'skill', id: 'office.xlsx', name: 'xlsx', source: 'builtin' },
          { kind: 'skill', id: 'user-skill.xlsx', name: 'xlsx', source: 'user' },
        ],
      });
      expect(readWorkspace).not.toHaveBeenCalled();
      expect(readUser.mock.calls[1]?.[0]).toMatchObject({
        afterId: 'office.xlsx',
        revision: 'b'.repeat(64),
      });
      expect(() => decodeNativeRequest({ ...globalRequest, sessionId: 's' })).toThrow();
      readWorkspace.mockRestore();
      await caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
      const search = (query: string) =>
        caller.invoke({
          method: 'input.references.search',
          generation: 1,
          expectedStoreId: 'store',
          workspaceId: 'w',
          sessionId: 's',
          query,
        });
      const expected = skills.map(([id, name, source]) => ({
        kind: 'skill' as const,
        id,
        name,
        source,
      }));
      expect(await search('')).toEqual({ kind: 'input.references.search', entries: expected });
      expect(await search('skill-creator')).toEqual({
        kind: 'input.references.search',
        entries: expected.filter(({ id }) => id === 'kite.skill-creator'),
      });
      expect(await search('skill-installer')).toEqual({
        kind: 'input.references.search',
        entries: expected.filter(({ id }) => id === 'kite.skill-installer'),
      });
      expect(await search('office.')).toEqual({
        kind: 'input.references.search',
        entries: expected.filter(({ id }) => id.startsWith('office.')),
      });
      expect(await search('commit')).toEqual({
        kind: 'input.references.search',
        entries: expected.filter(({ id }) => id === 'document-before-commit'),
      });
      expect(await search('xlsx')).toEqual({
        kind: 'input.references.search',
        entries: expected.filter(({ name }) => name === 'xlsx'),
      });
      expect(await search('missing')).toEqual({ kind: 'input.references.search', entries: [] });
      connection.listAllSkills = async () => {
        throw new ClientError('workspace_untrusted');
      };
      expect(await search('')).toEqual({
        kind: 'input.references.search',
        entries: expected.filter(({ source }) => source === 'user' || source === 'builtin'),
        cacheable: false,
      });
      expect(await search('commit')).toMatchObject({ entries: [], cacheable: false });
      const resolve = (ids: string[]) =>
        caller.invoke({
          method: 'input.references.resolve',
          generation: 1,
          expectedStoreId: 'store',
          workspaceId: 'w',
          sessionId: 's',
          ids,
        });
      expect(await resolve(['skill:office.xlsx'])).toMatchObject({ unavailableIds: [] });
      expect(await resolve(['skill:browser-use', 'skill:computer-use'])).toMatchObject({
        unavailableIds: [],
      });
      await expect(resolve(['skill:document-before-commit'])).rejects.toThrow(
        'prompt_references_unavailable',
      );
    } finally {
      await caller.close();
    }
  });

  test('prompt searches list only connected MCP plugins and available skill-only plugins', async () => {
    const connection = client();
    const workspace = { id: 'w', name: 'Workspace', rootUri: 'file:///workspace' };
    connection.listAllWorkspaces = async () => [workspace];
    connection.listAllSkills = async () => ({
      version: 1,
      storeId: 'store',
      workspaceId: workspace.id,
      revision: 'a'.repeat(64),
      availability: 'available',
      reason: null,
      entries: [
        {
          id: managedPluginSkillId('calendar', 'overview'),
          name: 'overview',
          description: null,
          version: 'a'.repeat(64),
          enabled: true,
          state: 'available',
          reason: null,
          requiredCapabilities: [],
          missingCapabilities: [],
        },
      ],
      nextAfterId: null,
      complete: true,
    });
    const ready = ['alpha', 'bravo', 'charlie', 'delta', 'echo'].map((name) => `docs-${name}`);
    const supported = {
      name: 'docs',
      transport: 'streamable-http' as const,
      endpoint: 'https://example.test/mcp',
    };
    const unsupported = { name: 'legacy', transport: 'sse' as const };
    const plugins: StoredPlugin[] = [
      ...ready,
      'docs-waiting',
      'docs-disabled',
      'docs-disabled-component',
      'docs-unsupported',
      'calendar',
    ].map((id) => ({
      id,
      source: 'fixture',
      revision: 'a'.repeat(64),
      enabled: id !== 'docs-disabled',
      ...(id === 'docs-disabled-component' ? { disabledComponents: { mcp: ['docs'] } } : {}),
      manifest: { name: id },
      mcp:
        id === 'calendar'
          ? []
          : id === 'docs-unsupported'
            ? [unsupported]
            : id === 'docs-alpha'
              ? [supported, unsupported, { ...supported, name: 'extra' }]
              : [supported],
      skills:
        id === 'calendar'
          ? [{ name: 'overview', description: 'Overview', path: 'skills/overview/SKILL.md' }]
          : [],
      diagnostics: [],
    }));
    const readyServerIds = [
      ...ready.map((id) => managedPluginMcpServerId(id, 'docs')),
      managedPluginMcpServerId('docs-disabled', 'docs'),
      managedPluginMcpServerId('docs-disabled-component', 'docs'),
      managedPluginMcpServerId('docs-unsupported', 'legacy'),
    ];
    connection.getPluginReadiness = async (workspaceId, storeId) => ({
      workspaceId,
      storeId,
      readyServerIds,
    });
    const ports: NativeAgentPluginPorts = {
      acquire: async () => {
        throw Error('unexpected plugin acquisition');
      },
      inspect: () => {
        throw Error('unexpected plugin inspection');
      },
      pluginAuthorization: async (input) => {
        if (input.operation !== 'status') throw Error('unexpected operation');
        return {
          kind: 'status',
          observation: 'd'.repeat(64),
          credentialPresent: true,
          requiresLogin: false,
        };
      },
      store: {
        list: () => plugins,
        install() {},
        remove() {},
        pluginAccountBinding: () => ({ installation: 'e'.repeat(64), revision: 'a'.repeat(64) }),
      },
    };
    const caller = new NativeCaller(
      connection,
      () => {},
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      ports,
    );
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
      await caller.invoke({ method: 'directory', generation: 1 });
      const search = async (query: string) => {
        const result = await caller.invoke({
          method: 'input.references.search',
          generation: 1,
          expectedStoreId: 'store',
          workspaceId: workspace.id,
          sessionId: 's',
          query,
        });
        if (
          !result ||
          !('kind' in result) ||
          result.kind !== 'input.references.search' ||
          !('entries' in result)
        )
          throw Error('missing reference results');
        expect(result.entries.every(({ kind }) => ['file', 'skill', 'plugin'].includes(kind))).toBe(
          true,
        );
        return {
          ready: result.entries.filter(({ kind }) => kind === 'plugin').map(({ id }) => id),
          cacheable: result.cacheable,
        };
      };
      const empty = {
        ready: [...ready, 'calendar'],
        cacheable: false,
      };
      expect(await search('')).toEqual(empty);
      expect(await search('  ')).toEqual(empty);
      expect(await search('docs')).toEqual({
        ready: ready.slice(0, 4),
        cacheable: false,
      });
      expect(await search('ECHO')).toEqual({
        ready: ['docs-echo'],
        cacheable: false,
      });
      expect(await search('waiting')).toEqual({
        ready: [],
        cacheable: false,
      });
      for (const query of ['disabled', 'unsupported'])
        expect(await search(query)).toEqual({ ready: [], cacheable: undefined });
      readyServerIds.push(managedPluginMcpServerId('docs-waiting', 'docs'));
      expect(await search('waiting')).toEqual({
        ready: ['docs-waiting'],
        cacheable: false,
      });
      readyServerIds.pop();
      expect((await search('waiting')).ready).toEqual([]);
      const index = plugins.findIndex(({ id }) => id === 'calendar');
      const calendar = plugins[index]!;
      plugins[index] = { ...calendar, mcp: [supported] };
      expect((await search('calendar')).ready).toEqual([]);
      plugins[index] = calendar;
      plugins.push({ ...plugins[0]!, id: 'notion', marketplaceEntryId: 'kite-apps:notion' });
      expect((await search('notion')).ready).toEqual([]);
      readyServerIds.push(managedPluginMcpServerId('notion', 'docs'));
      expect((await search('notion')).ready).toEqual(['notion']);
      connection.getPluginReadiness = async () => {
        throw new ClientError('plugin_readiness_unavailable');
      };
      expect(await search('calendar')).toEqual({
        ready: ['calendar'],
        cacheable: undefined,
      });
      expect(await search('notion')).toEqual({ ready: [], cacheable: false });
      expect(await search('docs-waiting')).toEqual({ ready: [], cacheable: false });
      caller.pluginDraftWorkspaceId = workspace.id;
      const draft = await caller.invoke({
        method: 'input.references.search',
        generation: 1,
        expectedStoreId: 'store',
        workspaceId: workspace.id,
        sessionId: 'new-conversation',
        query: 'notion',
      });
      expect(draft).toMatchObject({
        entries: [],
        cacheable: false,
      });
      const projectless = {
        generation: 1,
        expectedStoreId: 'store',
        sessionId: 'new-conversation',
      } as const;
      const readiness = spyOn(connection, 'getPluginReadiness');
      const workspaceSkills = spyOn(connection, 'listAllSkills');
      const result = await caller.invoke(
        decodeNativeRequest({ ...projectless, method: 'input.references.search', query: 'notion' }),
      );
      expect(result).toMatchObject({ entries: [] });
      expect(
        await caller.invoke(
          decodeNativeRequest({
            ...projectless,
            method: 'input.references.resolve',
            ids: ['plugin:notion', 'plugin:docs-echo'],
          }),
        ),
      ).toMatchObject({ unavailableIds: ['plugin:docs-echo'] });
      expect(readiness).not.toHaveBeenCalled();
      expect(workspaceSkills).not.toHaveBeenCalled();
      plugins.pop();
      expect(
        await caller.invoke({
          ...projectless,
          method: 'input.references.resolve',
          ids: ['plugin:notion'],
        }),
      ).toMatchObject({ unavailableIds: ['plugin:notion'] });
    } finally {
      await caller.close();
    }
  });

  test('workspace rename survives reopening Main and is scoped to a registered Workspace and Store', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kite-workspace-name-'));
    const directory = join(root, 'preferences');
    await mkdir(directory);
    const workspace = { id: 'w', name: 'Registered name', rootUri: 'file:///workspace' };
    const request = decodeNativeRequest({
      method: 'workspace.rename',
      generation: 1,
      expectedStoreId: 'store',
      workspaceId: workspace.id,
      name: '项目显示名',
    });
    if (request.method !== 'workspace.rename') throw Error('wrong request decoded');
    try {
      for (const storeId of ['store', 'other', 'store']) {
        const port = client();
        port.serverInfo!.storeId = storeId;
        port.listAllWorkspaces = async () => [workspace];
        const preferences = nativeDisplayPreferences(
          directory,
          isWorkspaceDisplayName,
          maxWorkspaceNameBytes * 6 + 2,
          'workspace_name',
        );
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
          false,
          preferences,
        );
        try {
          await caller.invoke({ method: 'attach' });
          await caller.invoke({ method: 'directory', generation: 1 });
          const saved = preferences.read(JSON.stringify([storeId, workspace.id]));
          expect(caller.state().directory).toMatchObject({
            canRenameWorkspaces: true,
            workspaces: [{ ...workspace, name: saved ?? workspace.name }],
          });
          if (storeId === 'other') {
            expect(saved).toBeNull();
            await expect(caller.invoke(request)).rejects.toMatchObject({
              code: 'workspace_name_unavailable',
            });
          } else if (!saved) {
            for (const change of [
              { workspaceId: 'missing' },
              { name: ' ' },
              { name: 'x'.repeat(4097) },
            ])
              await expect(caller.invoke({ ...request, ...change })).rejects.toMatchObject({
                code: 'workspace_name_unavailable',
              });
            await caller.invoke(request);
            await caller.invoke({ method: 'directory', generation: 1 });
            expect(caller.state().directory?.workspaces).toEqual([
              { ...workspace, name: request.name },
            ]);
          } else {
            expect(saved).toBe(request.name);
          }
          expect(workspace.name).toBe('Registered name');
          expect(port.writes).toBe(0);
        } finally {
          await caller.close();
        }
      }
    } finally {
      // The test owns only this exact, randomly created directory and file.
      for (const file of await readdir(directory)) await rm(join(directory, file));
      await rmdir(directory);
      await rmdir(root);
    }
  });

  test('directory rejects retired projectless workspace identities and labels the shared workspace', async () => {
    const port = client();
    const savedName = '无项目会话';
    const workspaces = [
      { id: 'w', name: savedName, rootUri: 'file:///workspace' },
      {
        id: sharedProjectlessWorkspaceId,
        name: savedName,
        rootUri: 'file:///managed/projectless/shared',
      },
      {
        id: 'projectless-00000000-0000-4000-8000-000000000001',
        name: savedName,
        rootUri: 'file:///managed/projectless/legacy',
      },
    ] as const;
    port.listAllWorkspaces = async () => [...workspaces];
    const caller = new NativeCaller(port, () => {});
    try {
      await caller.invoke({ method: 'attach' });
      await expect(caller.invoke({ method: 'directory', generation: 1 })).rejects.toThrow(
        'projectless_workspace_unavailable',
      );
      port.listAllWorkspaces = async () => workspaces.slice(0, 2);
      const directory = await caller.invoke({ method: 'directory', generation: 1 });
      const expected = [workspaces[0], { ...workspaces[1], name: '不关联项目' }];
      expect(directory).toMatchObject({ workspaces: expected });
      expect(caller.state().directory?.workspaces).toEqual(expected);
      expect(workspaces.map(({ name }) => name)).toEqual([savedName, savedName, savedName]);
      expect(port.writes).toBe(0);
    } finally {
      await caller.close();
    }
  });

  test('execution observation progresses while an admission permission read is held', async () => {
    const connection = client();
    connection.serverInfo!.capabilities.push('permission_controls');
    let observe!: Parameters<AgentClient['observe']>[0];
    let cursor = '1',
      views = 0,
      hold = false;
    let release!: () => void, entered!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const original = connection.getView.bind(connection);
    Object.assign(connection, {
      async getCommand() {
        return { id: 'work', originStoreId: 'store', sessionId: 's' };
      },
      async observe(options: Parameters<AgentClient['observe']>[0]) {
        observe = options;
        await new Promise<void>((resolve) =>
          options.signal!.addEventListener('abort', () => resolve(), { once: true }),
        );
      },
      async getView(id: string) {
        views++;
        return {
          ...(await original(id)),
          snapshotCursor: cursor,
          runs: [
            {
              id: 'r',
              sessionId: 's',
              originStoreId: 'store',
              originCommandId: 'work',
              isActive: !['3', '5', '6', '7'].includes(cursor),
              status:
                (
                  {
                    '3': 'completed',
                    '5': 'failed',
                    '6': 'cancelled',
                    '7': 'interrupted',
                  } as Record<string, string>
                )[cursor] ?? 'running',
            },
          ],
        };
      },
      async getPermissionMode() {
        if (hold) {
          entered();
          await held;
        }
        return {
          storeId: 'store',
          sessionId: 's',
          scopeSessionId: 's',
          mode: 'auto',
          revision: '1',
        };
      },
      async getWorkspaceTrust() {
        return { storeId: 'store', workspaceId: 'w', trusted: true, revision: '1', readScopes: [] };
      },
    });
    let terminalPublished = 0;
    let published!: () => void;
    const terminalReady = new Promise<void>((resolve) => {
      published = resolve;
    });
    const caller = new NativeCaller(connection, () => {
      if (caller.state().executionObservation?.observedCursor === '3') {
        terminalPublished ||= performance.now();
        published();
      }
    });
    try {
      const start = performance.now();
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
      const selection = caller.state();
      const messageOrigin = {
        viewSelection: selection.selection!.viewSelection!,
        historyEpoch: selection.historyEpoch!,
      };
      const previewScope = caller.messagePreviewScope(1, messageOrigin);
      expect(previewScope).toEqual({ storeId: 'store', sessionId: 's' });
      const activationMs = performance.now() - start;
      await Bun.sleep(120);
      hold = true;
      cursor = '2';
      await observe.onChange?.(sessionChange('s', cursor));
      await started;
      const before = views;
      cursor = '3';
      const event = { ...sessionChange('s', cursor), type: 'run.finished', objectId: 'r' };
      const terminal = performance.now();
      const outputRevision = caller.state().outputFilesRevision!;
      await observe.onChange?.(event);
      expect(caller.state().outputFilesRevision).toBe(outputRevision + 1);
      await terminalReady;
      expect(caller.messagePreviewScope(1, messageOrigin)).toEqual(previewScope);
      expect(views).toBeGreaterThan(before);
      expect(caller.state().executionObservation).toMatchObject({
        observedCursor: '3',
        phase: 'fresh',
        sessionId: 's',
        viewSelection: caller.state().selection!.viewSelection,
        runs: [{ id: 'r', status: 'completed', isActive: false }],
      });
      expect(caller.state().selection?.viewLoading).toBe(true);
      expect(caller.state().selection?.permissions).toBeUndefined();
      expect(caller.state().selection?.runs[0]).toMatchObject({ id: 'r', status: 'running' });
      cursor = '4';
      await observe.onChange?.({ ...event, cursor, type: 'run.started' });
      expect(caller.state().outputFilesRevision).toBe(outputRevision + 2);
      await observe.onChange?.({ ...event, sessionId: 'foreign' });
      expect(caller.state().outputFilesRevision).toBe(outputRevision + 2);
      await Bun.sleep(0);
      expect(caller.state().executionObservation).toMatchObject({
        observedCursor: '4',
        runs: [{ id: 'r', status: 'running', isActive: true }],
      });
      expect(caller.state().selection?.permissions).toBeUndefined();
      for (const [nextCursor, status] of [
        ['5', 'failed'],
        ['6', 'cancelled'],
      ] as const) {
        cursor = nextCursor;
        const beforeRevision = caller.state().outputFilesRevision!;
        await observe.onChange?.({ ...event, cursor, type: 'run.finished' });
        await Bun.sleep(20);
        expect(caller.state().outputFilesRevision).toBe(beforeRevision + 1);
        expect(caller.state().executionObservation?.runs[0]).toMatchObject({
          status,
          isActive: false,
        });
      }
      cursor = '7';
      const beforeInterrupted = caller.state().outputFilesRevision!;
      await observe.onChange?.({ ...event, cursor, type: 'run.interrupted' });
      await Bun.sleep(20);
      expect(caller.state().outputFilesRevision).toBe(beforeInterrupted);
      expect(caller.state().executionObservation?.runs[0]).toMatchObject({
        status: 'interrupted',
        isActive: false,
      });
      await observe.onReset?.('transport_reset');
      expect(() => caller.messagePreviewScope(1, messageOrigin)).toThrow(
        'native_selection_changed',
      );
      console.log(
        JSON.stringify({
          measurement: 'native-held-admission',
          activationMs,
          terminalPublishedMs: terminalPublished - terminal,
          viewReadsWhileHeld: views - before,
        }),
      );
    } finally {
      release();
      await caller.close();
    }
  });

  test('execution bursts share the in-flight View and ignore foreign cursor pressure', async () => {
    const connection = client();
    let observe!: Parameters<AgentClient['observe']>[0];
    let cursor = '1',
      hold = false,
      inFlight = 0,
      maximum = 0,
      views = 0;
    let release!: () => void, entered!: () => void, published!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const finished = new Promise<void>((resolve) => {
      published = resolve;
    });
    const original = connection.getView.bind(connection);
    Object.assign(connection, {
      async observe(options: Parameters<AgentClient['observe']>[0]) {
        observe = options;
        await new Promise<void>((resolve) =>
          options.signal!.addEventListener('abort', () => resolve(), { once: true }),
        );
      },
      async getView(id: string) {
        views++;
        const snapshotCursor = cursor;
        maximum = Math.max(maximum, ++inFlight);
        try {
          if (hold) {
            hold = false;
            entered();
            await held;
          }
          return { ...(await original(id)), snapshotCursor };
        } finally {
          inFlight--;
        }
      },
    });
    const caller = new NativeCaller(connection, () => {
      if (
        caller.state().executionObservation?.observedCursor === '5' &&
        caller.state().executionObservation?.phase === 'fresh'
      )
        published();
    });
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
      hold = true;
      cursor = '2';
      await observe.onChange?.({ ...sessionChange('s', cursor), type: 'execution.finished' });
      await started;
      cursor = '5';
      await observe.onChange?.({ ...sessionChange('s', cursor), type: 'run.finished' });
      await observe.onChange?.({ ...sessionChange('foreign', '999'), type: 'run.finished' });
      expect(inFlight).toBe(1);
      release();
      await finished;
      await Bun.sleep(0);
      expect(maximum).toBe(1);
      expect(views).toBe(3);
      expect(caller.state().executionObservation?.observedCursor).toBe('5');
    } finally {
      release();
      await caller.close();
    }
  });

  test('a missing workspace preserves cold history and ordinary submission while workspace writes require fresh trust', async () => {
    const port = client();
    const message = {
      id: 'original-input',
      sessionId: 'root',
      runId: 'original-run',
      seq: '1',
      role: 'user',
      status: 'complete',
      content: 'Original question',
    } satisfies Message;
    const getView = port.getView.bind(port);
    port.getView = async (id) => {
      const view = await getView(id);
      return id === 'root' ? { ...view, session: { ...view.session, nextSeq: '1' } } : view;
    };
    port.getSessionState = port.getView;
    port.serverInfo!.capabilities.push('permission_controls');
    let missing = true;
    let selectedMode: 'auto' | 'accept_edits' | 'full' = 'auto';
    Object.assign(port, {
      getPermissionMode: async (sessionId: string) => ({
        storeId: 'store',
        sessionId,
        scopeSessionId: sessionId,
        mode: selectedMode,
        revision: selectedMode === 'auto' ? '1' : '2',
        defaultMode: 'auto',
        defaultRevision: '0',
      }),
      setPermissionMode: async (
        sessionId: string,
        intent: import('@kite-ai/client').SetPermissionModeRequest,
      ) => {
        expect(sessionId).toBe('root');
        expect(intent).toMatchObject({ expectedStoreId: 'store', ifRevision: '1' });
        selectedMode = intent.mode;
        return {
          commandId: intent.commandId,
          kind: 'permission.mode',
          state: 'applied',
          receipt: {
            status: 'applied',
            mode: selectedMode,
            revision: '2',
            defaultRevision: '0',
            makeDefault: false,
          },
        };
      },
      getWorkspaceTrust: async () => {
        if (missing) throw new ClientError('workspace_identity_unavailable');
        return {
          storeId: 'store',
          workspaceId: 'w',
          trusted: false,
          revision: 'new',
          readScopes: [],
        };
      },
      verifyConnection: async () => port.serverInfo!,
      listMessages: async (id: string) => (id === 'root' ? [message] : []),
    });
    const caller = new NativeCaller(
      port,
      () => {},
      memoryPrivateData(),
      [],
      undefined,
      undefined,
      undefined,
      { storeId: 'store', sessionId: 'root' },
    );
    try {
      const attached = (await caller.invoke({ method: 'attach' })) as NativeState;
      expect(attached.selection).toMatchObject({
        session: { id: 'root' },
        workspaceUnavailable: true,
      });
      const state = (await caller.invoke({
        method: 'select',
        generation: 1,
        sessionId: 'root',
      })) as NativeState;
      expect(state.selection).toMatchObject({
        workspaceUnavailable: true,
        permissionUnavailable: false,
      });
      expect(state.selection?.permissions).toBeUndefined();
      const history = {
        method: 'messages' as const,
        generation: 1,
        sessionId: 'root',
        expectedStoreId: 'store',
        readId: 'missing-root',
        afterSeq: '0',
        upperSeq: '1',
        limit: 20,
      };
      expect(await caller.invoke(history)).toMatchObject({
        messages: [message],
        highWaterSeq: '1',
      });
      for (const request of [
        {
          method: 'permission.trust',
          generation: 1,
          observationId: 1,
          trusted: true,
        },
        { method: 'context.rewind', generation: 1, observationId: 1, boundary: null },
        {
          method: 'fileRecovery.begin',
          generation: 1,
          observationId: 1,
          scope: 'workspace',
          title: 'must not modify',
          inputRevision: 1,
        },
      ])
        await expect(caller.invoke(request as NativeRequest)).rejects.toMatchObject({
          code: 'workspace_identity_unavailable',
        });
      expect(
        await caller.invoke({
          method: 'permission.mode',
          generation: 1,
          observationId: state.selection!.permissionModeFacts!.observationId,
          mode: 'accept_edits',
          makeDefault: false,
        }),
      ).toMatchObject({ state: 'applied', receipt: { mode: 'accept_edits' } });
      expect(caller.state().selection?.permissionModeFacts?.mode.mode).toBe('accept_edits');
      expect(port.writes).toBe(0);
      await caller.invoke({
        method: 'submit',
        generation: 1,
        sessionId: 'root',
        intent: {
          expectedStoreId: 'store',
          commandId: 'new',
          kind: 'run.start',
          content: 'continue here',
        },
      });
      expect(port.writes).toBe(1);
      await caller.invoke({ method: 'select', generation: 1, sessionId: 'other' });
      await expect(caller.invoke({ ...history, readId: 'retired-root' })).rejects.toMatchObject({
        code: 'native_selection_changed',
      });
      missing = false;
      await caller.invoke({ method: 'select', generation: 1, sessionId: 'root' });
      expect(caller.state().selection?.workspaceUnavailable).toBeUndefined();
      expect(caller.state().selection?.permissions?.trust).toMatchObject({
        trusted: false,
        revision: 'new',
      });
      await caller.invoke({
        method: 'caller.prepare',
        generation: 1,
        sessionId: 'root',
        intent: {
          expectedStoreId: 'store',
          commandId: 'prepared-before-missing',
          kind: 'run.start',
          content: 'send on the original session',
        },
      });
      missing = true;
      await caller.invoke({ method: 'permission.refresh', generation: 1 });
      await caller.invoke({
        method: 'caller.submit',
        generation: 1,
        commandId: 'prepared-before-missing',
      });
      expect(port.writes).toBe(2);
      expect(
        await caller.invoke({
          method: 'caller.lookup',
          generation: 1,
          commandId: 'prepared-before-missing',
        }),
      ).toMatchObject({ phase: 'unknown' });
      const reattached = (await caller.invoke({ method: 'attach' })) as NativeState;
      expect(reattached.generation).toBeGreaterThan(1);
      expect(reattached.selection).toMatchObject({
        session: { id: 'root' },
        workspaceUnavailable: true,
      });
      expect(port.writes).toBe(2);
      await caller.invoke({ ...history, generation: reattached.generation });
      const edit = {
        method: 'messageEdit.send',
        generation: reattached.generation,
        sessionId: 'root',
        messageId: message.id,
        commandId: 'edit-without-workspace',
        content: 'Revised question',
        modelId: 'selected-model',
      } satisfies NativeRequest;
      const command: Command = {
        id: edit.commandId,
        sessionId: edit.sessionId,
        originStoreId: 'store',
        subjectId: 'local-user',
        kind: 'run.start',
        status: 'applied',
        receipt: { runId: 'edited-run' },
        cancelRequestedAt: null,
      };
      Object.assign(port, {
        getCommand: async () => command,
        getRun: async () => ({
          id: 'edited-run',
          sessionId: edit.sessionId,
          originStoreId: 'store',
          originCommandId: edit.commandId,
        }),
      });
      const dispatch = spyOn(port, 'startRun').mockImplementationOnce(
        async (_sessionId, intent) => {
          command.requestDigest = callerTextDigest(canonicalCallerCommandRequest(intent));
          return command;
        },
      );
      expect(await caller.invoke(edit)).toMatchObject({
        phase: 'applied',
        sessionId: 'root',
        inputCommandId: edit.commandId,
      });
      expect(dispatch).toHaveBeenCalledTimes(1);
      const [sessionId, input] = dispatch.mock.calls[0]!;
      expect(sessionId).toBe('root');
      expect(input).toMatchObject({
        commandId: edit.commandId,
        content: edit.content,
        modelId: edit.modelId,
        edit: {
          messageId: message.id,
          seq: '1',
          expectedContextSelectionId: 'selection',
          expectedHighWaterSeq: '1',
        },
      });
    } finally {
      await caller.close();
    }
  });

  test('a missing workspace preserves local draft CAS, exact cancellation and preparation of new input', async () => {
    const port = client(),
      data = memoryPrivateData();
    const cancelled: string[] = [],
      withdrawn: string[] = [];
    port.serverInfo!.capabilities.push('permission_controls', 'pending_input_queue');
    Object.assign(port, {
      getPermissionMode: async () => ({}),
      getWorkspaceTrust: async () => {
        throw new ClientError('workspace_identity_unavailable');
      },
      getCommand: async (id: string) => ({
        id,
        sessionId: 'root',
        originStoreId: 'store',
        kind: 'run.start',
        status: 'accepted',
      }),
      getExecution: async (id: string) => ({
        id,
        sessionId: 'root',
        originStoreId: 'store',
        kind: 'job',
        status: 'running',
      }),
      getPendingInputQueue: async () => ({
        commands: [
          {
            id: 'queued-input',
            sessionId: 'root',
            originStoreId: 'store',
            kind: 'run.start',
            status: 'accepted',
            request: { kind: 'run.start', content: '原排队内容' },
          },
        ],
        orders: ['1'],
        revision: 'a'.repeat(64),
        snapshotCursor: '0',
        nextAfterOrder: null,
      }),
      withdrawPendingInput: async (
        _session: string,
        request: import('@kite-ai/client').WithdrawPendingInputRequest,
      ) => {
        withdrawn.push(request.targetCommandId);
        const { expectedStoreId: _store, commandId: _command, ...body } = request;
        return {
          id: request.commandId,
          sessionId: 'root',
          originStoreId: 'store',
          subjectId: 'local-user',
          kind: request.kind,
          status: 'applied',
          requestDigest: callerDigest(body),
          receipt: { outcome: 'input_withdrawn', targetCommandId: request.targetCommandId },
        };
      },
      cancelCommand: async (
        _session: string,
        request: { commandId: string; targetCommandId: string },
      ) => {
        cancelled.push(request.targetCommandId);
        return {
          id: request.commandId,
          sessionId: 'root',
          originStoreId: 'store',
          kind: 'command.cancel',
          status: 'applied',
          subjectId: 'local-user',
          requestDigest: callerTextDigest(
            canonicalCallerCommandRequest(request as CallerCommandRequest),
          ),
          receipt: {
            kind: 'command.cancel',
            targetCommandId: request.targetCommandId,
            outcome: 'cancel_requested',
          },
        };
      },
      cancelExecution: async (
        _session: string,
        request: import('@kite-ai/client').CancelExecutionRequest,
      ) => {
        cancelled.push(request.executionId);
        return {
          id: request.commandId,
          sessionId: 'root',
          originStoreId: 'store',
          kind: 'execution.cancel',
          status: 'applied',
          subjectId: 'local-user',
          requestDigest: callerTextDigest(canonicalCallerCommandRequest(request)),
          receipt: {
            kind: 'execution.cancel',
            executionId: request.executionId,
            outcome: 'cancel_requested',
          },
        };
      },
    });
    const caller = new NativeCaller(port, () => {}, data);
    try {
      await caller.invoke({ method: 'attach' });
      const selected = (await caller.invoke({
        method: 'select',
        generation: 1,
        sessionId: 'root',
      })) as NativeState;
      const draft = (await caller.invoke({
        method: 'draft.read',
        generation: 1,
        sessionId: 'root',
      })) as import('../../src/native-bridge').NativeDraft;
      expect(
        await caller.invoke({
          method: 'draft.write',
          generation: 1,
          sessionId: 'root',
          revision: draft.revision,
          content: '保留本地草稿',
        }),
      ).toMatchObject({ content: '保留本地草稿' });
      await expect(
        caller.invoke({
          method: 'draft.write',
          generation: 1,
          sessionId: 'root',
          revision: draft.revision,
          content: 'stale',
        }),
      ).rejects.toThrow('draft_revision_conflict');
      await caller.invoke({
        method: 'caller.prepare',
        generation: 1,
        sessionId: 'root',
        intent: {
          expectedStoreId: 'store',
          commandId: 'cancel-original',
          kind: 'command.cancel',
          targetCommandId: 'original-input',
        },
      });
      expect(
        await caller.invoke({
          method: 'caller.submit',
          generation: 1,
          commandId: 'cancel-original',
        }),
      ).toMatchObject({ phase: 'applied' });
      expect(cancelled).toEqual(['original-input']);
      await caller.invoke({
        method: 'caller.prepare',
        generation: 1,
        sessionId: 'root',
        intent: {
          expectedStoreId: 'store',
          commandId: 'cancel-job',
          kind: 'execution.cancel',
          executionId: 'original-job',
        },
      });
      expect(
        await caller.invoke({ method: 'caller.submit', generation: 1, commandId: 'cancel-job' }),
      ).toMatchObject({ phase: 'applied' });
      expect(cancelled).toEqual(['original-input', 'original-job']);
      const observed = (await caller.invoke({
        method: 'input.queue.read',
        generation: 1,
        viewSelection: selected.selection!.viewSelection!,
        historyEpoch: selected.historyEpoch!,
        readId: 'missing-queue',
      })) as import('../../src/input-queue-bridge').NativeInputQueueObservation;
      expect(
        await caller.invoke({
          method: 'input.queue.withdraw',
          generation: 1,
          observationId: observed.observationId,
          targetCommandId: 'queued-input',
          purpose: 'delete',
        }),
      ).toMatchObject({ phase: 'applied' });
      expect(withdrawn).toEqual(['queued-input']);
      expect(
        await caller.invoke({
          method: 'caller.prepare',
          generation: 1,
          sessionId: 'root',
          intent: {
            expectedStoreId: 'store',
            commandId: 'new-input',
            kind: 'run.start',
            content: 'prepare another turn',
          },
        }),
      ).toMatchObject({ scope: { sessionId: 'root' }, request: { commandId: 'new-input' } });
      expect(port.writes).toBe(0);
    } finally {
      await caller.close();
    }
  });

  test('read receipts bind the selected terminal Run and Store, persist locally, and reject guessed or active facts', async () => {
    const port = client(),
      data = memoryPrivateData();
    const item = backgroundItem();
    let run: Run = {
      ...item.run!,
      id: 'terminal-run',
      sessionId: 'root',
      status: 'completed',
      isActive: false,
    };
    const original = port.getView.bind(port);
    port.serverInfo!.capabilities.push('session_directory_activity');
    Object.assign(port, {
      getView: async (id: string) => ({ ...(await original(id)), runs: [run] }),
      getCommand: async () => ({ id: 'start', sessionId: 'root', originStoreId: 'store' }),
      listAllSessionDirectory: async () => [
        {
          seq: '1',
          session: { ...item.rootSession, id: 'root', workspaceId: 'w' },
          activity: {
            updatedAt: null,
            queued: false,
            pendingInteractions: 0,
            run: { id: run.id, status: run.status, isActive: run.isActive },
          },
        },
      ],
    });
    const caller = new NativeCaller(port, () => {}, data);
    const mark: Extract<NativeRequest, { method: 'session.markRead' }> = {
      method: 'session.markRead',
      generation: 1,
      expectedStoreId: 'store',
      sessionId: 'root',
      runId: run.id,
      status: 'completed',
    };
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'directory', generation: 1 });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 'root' });
      expect(caller.state().directory?.readTurns).toEqual([]);
      for (const change of [
        { expectedStoreId: 'foreign' },
        { runId: 'guessed' },
        { status: 'failed' as const },
      ])
        await expect(caller.invoke({ ...mark, ...change })).rejects.toMatchObject({
          code: 'turn_read_observation_changed',
        });
      await caller.invoke(mark);
      expect(data.readTurns('store')).toEqual([['root', '["terminal-run","completed"]']]);
      expect(caller.state().directory?.readTurns).toEqual(data.readTurns('store'));
      run = { ...run, status: 'running', isActive: true };
      await caller.invoke({ method: 'select', generation: 1, sessionId: 'root' });
      await caller.invoke({ method: 'directory', generation: 1 });
      await expect(caller.invoke(mark)).rejects.toMatchObject({
        code: 'turn_read_observation_changed',
      });
      expect(port.writes).toBe(0);
      expect(decodeNativeRequest(mark)).toEqual(mark);
      for (const change of [{ runId: '../bad' }, { status: 'running' }, { extra: true }])
        expect(() => decodeNativeRequest({ ...mark, ...change })).toThrow('invalid_native_request');
    } finally {
      await caller.close();
    }
  });
  for (const boundary of [
    'refresh',
    'permission-failure',
    'observation-loss',
    'selection-ABA',
  ] as const)
    test(`browser scope preserves original admission across ${boundary}`, async () => {
      const connection = client();
      const getView = connection.getView.bind(connection);
      let observer!: Parameters<AgentClient['observe']>[0];
      connection.observe = async (options) => {
        observer = options;
        await new Promise<void>((resolve) =>
          options.signal!.addEventListener('abort', () => resolve(), { once: true }),
        );
      };
      let hold = false,
        entered!: () => void,
        release!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      connection.getView = async (id) => {
        if (hold && id === 'root') {
          entered();
          await gate;
          if (boundary === 'permission-failure') throw Error('browser_scope_permission_failed');
        }
        return getView(id);
      };
      const caller = new NativeCaller(connection, () => {});
      try {
        expectLegacyBrowserScope(caller); // no selection before or after attach
        await caller.invoke({ method: 'attach' });
        expectLegacyBrowserScope(caller);
        await caller.invoke({ method: 'select', generation: 1, sessionId: 'root' });
        const original = caller.browserScope('presentation')!;
        expect(original).toEqual({
          storeId: 'store',
          sessionId: 'root',
          generation: 1,
          viewSelection: 2,
        });
        expect(caller.browserScope('input')).toEqual(original);
        expectLegacyBrowserScope(caller);
        hold = true;
        await observer.onChange?.(sessionChange('root'));
        await started;
        expect(caller.browserScope('presentation')).toEqual(original);
        expect(caller.browserScope('input')).toBeUndefined();
        expectLegacyBrowserScope(caller);
        if (boundary === 'observation-loss') {
          await observer.onReset?.({} as never);
          expect(caller.state().backgroundUnavailable).toBe(true);
          expect(caller.browserScope('presentation')).toBeUndefined();
          expect(caller.browserScope('input')).toBeUndefined();
        } else if (boundary === 'selection-ABA') {
          hold = false;
          await caller.invoke({ method: 'select', generation: 1, sessionId: 'other' });
          const other = caller.browserScope('input')!;
          expect(other.sessionId).toBe('other');
          await caller.invoke({ method: 'select', generation: 1, sessionId: 'root' });
          const returned = caller.browserScope('input')!;
          expect(returned.sessionId).toBe(original.sessionId);
          expect(returned.viewSelection).toBeGreaterThan(other.viewSelection);
          release();
          await Bun.sleep(0);
          expect(caller.browserScope('presentation')).toEqual(returned);
        } else {
          release();
          await waitForCallerState(caller, (state) => state.selection?.viewLoading === false);
          if (boundary === 'permission-failure') {
            expect(caller.browserScope('presentation')).toBeUndefined();
            expect(caller.browserScope('input')).toBeUndefined();
          } else expect(caller.browserScope('input')).toEqual(original);
        }
        expectLegacyBrowserScope(caller);
        caller.detach();
        expect(caller.browserScope('presentation')).toBeUndefined();
        expect(caller.browserScope('input')).toBeUndefined();
        expectLegacyBrowserScope(caller);
        expect(connection.writes).toBe(0);
      } finally {
        release();
        await caller.close();
      }
    });
  for (const boundary of ['deleted', 'child'] as const)
    test(`browser presentation and input scopes reject ${boundary} sessions`, async () => {
      const connection = client(),
        getView = connection.getView.bind(connection);
      connection.getView = async (id) => {
        const view = await getView(id);
        return {
          ...view,
          session: {
            ...view.session,
            parentSessionId: boundary === 'child' ? 'parent' : null,
            deletedAt: boundary === 'deleted' ? 1793452800000 : null,
          },
        };
      };
      const caller = new NativeCaller(connection, () => {});
      try {
        await caller.invoke({ method: 'attach' });
        const select = caller.invoke({ method: 'select', generation: 1, sessionId: 'root' });
        if (boundary === 'deleted') {
          await expect(select).rejects.toMatchObject({ code: 'native_selection_changed' });
          expect(caller.state().selection).toBeUndefined();
        } else await select;
        expect(caller.browserScope('presentation')).toBeUndefined();
        expect(caller.browserScope('input')).toBeUndefined();
        expectLegacyBrowserScope(caller);
      } finally {
        await caller.close();
      }
    });
  test('a fresh deleted session view closes the selection even when its deletion event was missed', async () => {
    const connection = client(),
      getView = connection.getView.bind(connection);
    let observer!: Parameters<AgentClient['observe']>[0];
    let deleted = false;
    connection.observe = async (options) => {
      observer = options;
      await new Promise<void>((resolve) =>
        options.signal!.addEventListener('abort', () => resolve(), { once: true }),
      );
    };
    connection.getView = async (id) => {
      const view = await getView(id);
      return {
        ...view,
        session: { ...view.session, deletedAt: deleted ? 1793452800000 : null },
      };
    };
    const caller = new NativeCaller(connection, () => {});
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 'root' });
      expect(caller.browserScope('presentation')).toBeDefined();
      deleted = true;
      await observer.onChange?.(sessionChange('root'));
      await waitForCallerState(caller, (state) => !!state.removedSelection);
      expect(caller.state().removedSelection).toEqual({
        storeId: 'store',
        sessionId: 'root',
        workspaceId: 'w',
      });
      expect(caller.state().selection).toBeUndefined();
      expect(caller.browserScope('presentation')).toBeUndefined();
      expect(caller.browserScope('input')).toBeUndefined();
      expect(connection.writes).toBe(0);
    } finally {
      await caller.close();
    }
  });
  test('browser scope denies a mismatched fresh snapshot rather than treating it as a loading retained View', async () => {
    const caller = new NativeCaller(client(), () => {});
    const controller = Reflect.get(caller, 'controller') as { readonly snapshot: unknown };
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 'root' });
      const fresh = controller.snapshot as { sessionId: string };
      Object.defineProperty(controller, 'snapshot', {
        configurable: true,
        get: () => ({ ...fresh, sessionId: 'foreign' }),
      });
      expect(caller.browserScope('presentation')).toBeUndefined();
      expect(caller.browserScope('input')).toBeUndefined();
      expectLegacyBrowserScope(caller);
    } finally {
      Reflect.deleteProperty(controller, 'snapshot');
      await caller.close();
    }
  });
  test('browser scope and live reply reads never project full state, journals or unrelated submissions', async () => {
    const connection = client(),
      data = memoryPrivateData(),
      reads: string[] = [];
    const caller = new NativeCaller(connection, () => {}, data);
    const state = caller.state.bind(caller);
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 'root' });
      const expected = legacyBrowserScope(state(), 'presentation');
      for (const key of ['callers', 'answers', 'workspaceRemovals'] as const)
        data[key] = () => {
          reads.push(key);
          throw Error('unexpected_browser_journal_read');
        };
      expect(state()).toMatchObject({
        callerUnavailable: true,
        answerUnavailable: true,
        workspaceRemovalUnavailable: true,
      });
      expect(reads).toEqual(['workspaceRemovals', 'callers', 'answers']);
      reads.length = 0;
      Object.defineProperty(caller.context, 'submissions', {
        get() {
          reads.push('submissions');
          throw Error('unexpected_browser_submissions');
        },
      });
      expect(() => state()).toThrow('unexpected_browser_submissions');
      reads.length = 0;
      caller.state = () => {
        reads.push('state');
        throw Error('unexpected_browser_full_state');
      };
      Object.assign(connection.serverInfo!, { capabilities: ['model_outputs'] });
      Object.assign(caller, {
        readReplyPreview: async () => ({ kind: 'reply.preview', text: 'a', done: false }),
      });
      caller.observedMessages.set('answer', {
        id: 'answer',
        seq: '1',
        sessionId: 'root',
        runId: 'run',
        role: 'assistant',
        status: 'incomplete',
        content: 'a',
        sourceIds: ['model'],
      });
      for (let index = 0; index < 8; index++) {
        expect(caller.browserScope('presentation')).toEqual(expected);
        expect(
          await caller.invoke({
            method: 'reply.preview',
            generation: 1,
            viewSelection: caller.selection,
            historyEpoch: caller.historyEpoch,
            expectedStoreId: 'store',
            sessionId: 'root',
            runId: 'run',
            messageId: 'answer',
            executionId: 'model',
            offset: index,
          }),
        ).toMatchObject({ kind: 'reply.preview', text: 'a' });
        expect(caller.browserScope('input')).toEqual(expected);
      }
      expect(reads).toEqual([]);
      expect(connection.writes).toBe(0);
    } finally {
      await caller.close();
    }
  });
  for (const outcome of ['ready', 'read_failure', 'regressed', 'selection_changed'] as const) {
    test(`Native ready joins one pending activation and preserves ${outcome}`, async () => {
      function gate() {
        let release!: () => void;
        const promise = new Promise<void>((resolve) => {
          release = resolve;
        });
        return { promise, release };
      }
      const first = gate(),
        firstEntered = gate();
      const connection = client();
      connection.serverInfo!.capabilities.push('session_reconciliation');
      let observe!: Parameters<AgentClient['observe']>[0],
        reconciliations = 0,
        settled = false;
      const failure = new ClientError('ready_read_failed');
      const getView = connection.getView.bind(connection);
      connection.getView = async (sessionId) => {
        if (outcome === 'read_failure') throw failure;
        return getView(sessionId);
      };
      connection.observe = async (options) => {
        observe = options;
        await new Promise<void>((resolve) =>
          options.signal!.addEventListener('abort', () => resolve(), { once: true }),
        );
      };
      connection.reconcileSessionState = async (sessionId) => {
        reconciliations++;
        if (reconciliations === 1) {
          firstEntered.release();
          await first.promise;
        }
        return getView(sessionId);
      };
      const caller = new NativeCaller(connection, () => {});
      try {
        await caller.invoke({ method: 'attach' });
        const selected = caller.invoke({ method: 'select', generation: 1, sessionId: 's' }).then(
          (value) => {
            settled = true;
            return value;
          },
          (error: unknown) => {
            settled = true;
            return error;
          },
        );
        await firstEntered.promise;
        const ready = observe.onReady!({
          storeId: 'store',
          replayFloor: '0',
          highWaterCursor: outcome === 'read_failure' || outcome === 'regressed' ? '1' : '0',
        });
        expect(reconciliations).toBe(1);
        expect(settled).toBe(false);
        expect(caller.state().environmentReadUnavailable).toBe(true);
        if (outcome === 'selection_changed')
          await caller.invoke({ method: 'select', generation: 1, sessionId: 'other' });
        first.release();
        await ready;
        const result = await selected;
        if (outcome === 'read_failure') expect(result).toBe(failure);
        else if (outcome === 'regressed') {
          expect(result).toMatchObject({ code: 'observation_cursor_unavailable' });
          expect(caller.state().selection?.permissionUnavailable).toBe(true);
          expect(caller.state().executionObservation?.phase).toBe('unavailable');
        } else if (outcome === 'selection_changed') {
          expect(result).toMatchObject({ code: 'native_selection_changed' });
          expect(caller.state().selection?.session.id).toBe('other');
          expect(caller.state().selection?.permissionUnavailable).toBe(false);
        } else {
          expect(result).toMatchObject({ selection: { session: { id: 's' } } });
          expect(caller.state().selection?.permissionUnavailable).toBe(false);
        }
        expect(reconciliations).toBe(outcome === 'selection_changed' ? 2 : 1);
        expect(connection.writes).toBe(0);
      } finally {
        first.release();
        await caller.close();
      }
    });
  }

  test('replacement events resume while the selected parent rechecks its permissions', async () => {
    const connection = client();
    Object.assign(connection.serverInfo!, { dataAvailability: 'available' });
    connection.serverInfo!.capabilities.push(
      'session_reconciliation',
      'conversation_window_latest',
      'message_changes',
      'model_outputs',
    );
    const reconcile = Promise.withResolvers<void>();
    const disconnect = Promise.withResolvers<void>();
    const ready = { storeId: 'store', replayFloor: '0', highWaterCursor: '0' };
    let observer!: Parameters<AgentClient['observe']>[0],
      reconciliations = 0,
      observations = 0,
      resumed = false;
    Object.assign(connection, {
      listWorkspaceDirectory: async () => ({ snapshotCursor: '0' }),
    });
    connection.observe = async (options) => {
      observer = options;
      if (++observations === 1) {
        await disconnect.promise;
        return;
      }
      await options.onReady!(ready);
      resumed = true;
      if (options.signal!.aborted) return;
      await new Promise<void>((resolve) =>
        options.signal!.addEventListener('abort', () => resolve(), { once: true }),
      );
    };
    connection.reconcileSessionState = async (sessionId) => {
      if (++reconciliations === 2) await reconcile.promise;
      return connection.getView(sessionId);
    };
    const caller = new NativeCaller(connection, () => {});
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
      await observer.onReady!(ready);
      expect(reconciliations).toBe(1);
      expect(caller.state().selection?.permissionUnavailable).toBe(false);
      const epoch = caller.state().historyEpoch!;
      disconnect.resolve();
      for (let i = 0; i < 200 && !resumed; i++) await Bun.sleep(5);
      expect(resumed).toBe(true);
      expect(reconciliations).toBe(2);
      expect(caller.state().historyEpoch).toBe(epoch + 1);
      expect(caller.state().environmentReadUnavailable).toBe(true);
      expect(caller.state().environmentChildReading).toMatchObject({ rootSessionId: 's' });
      expect(caller.state().selection?.viewLoading).toBe(true);
      const activeRead = caller.state().environmentChildReading;
      const restored = caller.invoke({
        method: 'select',
        generation: 1,
        sessionId: 's',
        activationId: 2,
      });
      expect(caller.state().environmentChildReading).toEqual(activeRead);
      await observer.onChange({ ...sessionChange('s', '1'), type: 'message.updated' });
      reconcile.resolve();
      await expect(restored).resolves.toMatchObject({ generation: 1 });
      expect(reconciliations).toBe(2);
      for (let i = 0; i < 100 && caller.state().environmentReadUnavailable; i++) await Bun.sleep(5);
      expect(caller.state().selection?.historyTargetCursor).toBe('1');
      expect(caller.state().selection?.permissionUnavailable).toBe(false);
      expect(connection.writes).toBe(0);
    } finally {
      disconnect.resolve();
      reconcile.resolve();
      await caller.close();
    }
  });
  test.each([
    'hidden',
    'failed',
  ])('ordinary reconnect consumes changes without a %s history reader reaching EOF', async (history) => {
    const connection = client();
    connection.serverInfo!.capabilities.push('message_changes');
    let disconnect!: () => void;
    let observer!: Parameters<AgentClient['observe']>[0];
    let observations = 0,
      readyReturns = 0,
      cursor = '1';
    const original = connection.getView.bind(connection);
    Object.assign(connection, {
      getView: async (id: string) => ({ ...(await original(id)), snapshotCursor: cursor }),
      listWorkspaceDirectory: async () => ({ snapshotCursor: cursor }),
      listMessages: async () => {
        throw new ClientError('history_unavailable');
      },
      async observe(options: Parameters<AgentClient['observe']>[0]) {
        observer = options;
        observations++;
        await options.onReady?.({ storeId: 'store', replayFloor: '0', highWaterCursor: cursor });
        readyReturns++;
        await new Promise<void>((resolve) => {
          disconnect = resolve;
          options.signal!.addEventListener('abort', () => resolve(), { once: true });
        });
      },
    });
    const caller = new NativeCaller(connection, () => {});
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
      const epoch = caller.state().historyEpoch!;
      cursor = '2';
      disconnect();
      for (let i = 0; i < 150 && readyReturns < 2; i++) await Bun.sleep(5);
      expect(observations).toBe(2);
      expect(readyReturns).toBe(2);
      expect(caller.state().historyEpoch).toBe(epoch + 1);
      if (history === 'failed') {
        await expect(
          caller.invoke({
            method: 'messages',
            generation: 1,
            sessionId: 's',
            expectedStoreId: 'store',
            readId: 'failed-history',
            afterSeq: '0',
          }),
        ).rejects.toThrow('history_unavailable');
      }
      // This is delivered only after onReady returns, as in the SDK SSE reader.
      await observer.onChange({ ...sessionChange('s', '3'), type: 'message.updated' });
      expect(caller.state().selection!.historyTargetCursor).toBe('3');
      expect(caller.state().backgroundUnavailable).toBe(false);
      expect(connection.writes).toBe(0);
    } finally {
      await caller.close();
    }
  });

  test('Native selected message events wake durable changes directly without View refresh and reconnect revokes the baseline', async () => {
    const connection = client();
    connection.serverInfo!.capabilities.push('message_changes');
    let observe!: Parameters<AgentClient['observe']>[0],
      views = 0,
      snapshotCursor = '5';
    const getView = connection.getView.bind(connection);
    connection.getView = async (id) => {
      views++;
      const view = await getView(id);
      return { ...view, snapshotCursor, session: { ...view.session, nextSeq: '2' } };
    };
    const changeRequests: unknown[] = [];
    const changeSignals: AbortSignal[] = [];
    Object.assign(connection, {
      async observe(options: Parameters<AgentClient['observe']>[0]) {
        observe = options;
        await options.onReady?.({ storeId: 'store', replayFloor: '0', highWaterCursor: '5' });
        await new Promise<void>((resolve) =>
          options.signal!.addEventListener('abort', () => resolve(), { once: true }),
        );
      },
      async listMessageChanges(
        sessionId: string,
        query: { upperSeq?: string; afterSeq?: string; afterCursor: string; upperCursor: string },
        options: { signal: AbortSignal },
      ) {
        changeRequests.push(query);
        changeSignals.push(options.signal);
        return {
          storeId: 'store',
          sessionId,
          ...query,
          highWaterSeq: '4',
          nextCursor: query.upperCursor,
          nextAfterSeq: query.afterSeq === '0' ? '3' : null,
          messages:
            query.afterSeq === '0'
              ? [{ id: 'new', sessionId, seq: '3', content: 'new partial' }]
              : [],
          removedIds: [],
        };
      },
    });
    const caller = new NativeCaller(connection, () => {});
    try {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'select', generation: 1, sessionId: 's' });
      await Bun.sleep(120);
      const before = caller.state(),
        reads = views;
      for (let index = 6; index <= 10; index++)
        await observe.onChange?.({
          cursor: String(index),
          sessionId: 's',
          objectId: 'new',
          revision: '0',
          type: 'message.updated',
          payload: null,
        });
      await Bun.sleep(120);
      const state = caller.state();
      expect(views).toBe(reads);
      expect(state.selection!.viewGeneration).toBe(before.selection!.viewGeneration);
      expect(state.selection!.historyCursor).toBe('5');
      expect(state.selection!.historyTargetCursor).toBe('10');
      const request = {
        method: 'messages' as const,
        generation: 1,
        sessionId: 's',
        expectedStoreId: 'store',
        readId: 'incremental',
        afterSeq: '0',
        changes: { afterCursor: '5', upperCursor: '10' },
      };
      const first = await caller.invoke(request);
      expect(first).toMatchObject({
        highWaterSeq: '4',
        nextAfterSeq: '3',
        changes: { nextCursor: '10' },
      });
      expect(await caller.invoke({ ...request, afterSeq: '3', upperSeq: '4' })).toMatchObject({
        highWaterSeq: '4',
        nextAfterSeq: null,
      });
      expect(changeRequests).toMatchObject([{ upperSeq: undefined }, { upperSeq: '4' }]);
      expect(changeSignals[0]).toBe(changeSignals[1]);
      const epoch = caller.state().historyEpoch!;
      snapshotCursor = '10';
      await observe.onReady?.({ storeId: 'store', replayFloor: '0', highWaterCursor: '10' });
      expect(caller.state().historyEpoch).toBe(epoch + 1);
      expect(caller.state().selection!.historyTargetCursor).toBeUndefined();
      expect(connection.writes).toBe(0);
    } finally {
      await caller.close();
    }
  });

  test('Native View hands over compression metadata without exporting summary bytes or body readers', async () => {
    const connection = client();
    const getView = connection.getView.bind(connection);
    const summary: Message = {
      id: 'summary',
      sessionId: 's',
      runId: 'r',
      seq: '2',
      role: 'assistant',
      status: 'complete',
      content: 'PRIVATE COMPRESSION SUMMARY',
      sourceIds: ['summary-execution'],
      compression: { id: 'compression', trigger: 'automatic', status: 'completed' },
      outputBody: {
        kind: 'model_output',
        executionId: 'PRIVATE BODY READER',
        complete: true,
        contentBytes: '27',
        reasoningBytes: '0',
        toolCallCount: 0,
      },
    };
    connection.getView = async (id) => {
      const view = await getView(id);
      return {
        ...view,
        session: { ...view.session, nextSeq: '4' },
        messages: [
          { ...summary, id: 'ordinary', compression: undefined },
          summary,
          {
            ...summary,
            id: 'fork',
            originMessage: { storeId: 'old', sessionId: 's', messageId: 'old', runId: 'r' },
          },
        ],
      };
    };
    const caller = new NativeCaller(connection, () => {});
    try {
      const { generation } = (await caller.invoke({ method: 'attach' })) as { generation: number };
      await caller.invoke({ method: 'select', generation, sessionId: 's' });
      await waitForCallerState(caller, (state) => !!state.selection?.compressionMessages?.length);
      const facts = caller.state().selection!.compressionMessages!;
      expect(facts).toEqual([
        {
          id: summary.id,
          sessionId: summary.sessionId,
          runId: summary.runId,
          seq: summary.seq,
          role: 'assistant',
          status: summary.status,
          content: '',
          sourceIds: summary.sourceIds,
          compression: summary.compression,
        },
      ]);
      expect(JSON.stringify(caller.state())).not.toContain('PRIVATE');
      expect(connection.writes).toBe(0);
    } finally {
      await caller.close();
    }
  });
}
