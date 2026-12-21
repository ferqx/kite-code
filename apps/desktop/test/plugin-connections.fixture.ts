import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createAgentPluginStore,
  type PluginAuthorizationPort,
} from '@kite-ai/service/agent-plugins';
import { NativeAgentPlugins } from '../electron/native-agent-plugins';
import { createNativeMarketplace } from '../electron/native-marketplace';
import { preparePluginArchive } from '../electron/native-plugin-work';
import type { NativeMcpSubmission } from '../src/mcp-bridge';
import { isNativeSettingsReply } from '../src/native-settings-bridge';
import {
  isNativePluginRequest,
  type NativePluginRequest,
  type NativePluginResult,
} from '../src/plugin-bridge';

function tarRecord(path: string, type: string, content: string | Buffer = '', link = '') {
  const body = typeof content === 'string' ? Buffer.from(content) : content;
  const head = Buffer.alloc(512);
  head.write(path, 0, 100);
  head.write('0000644\0', 100);
  head.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
  head.write('00000000000\0', 136);
  head.fill(32, 148, 156);
  head.write(type, 156);
  head.write(link, 157, 100);
  head.write('ustar\0', 257);
  head.write('00', 263);
  const checksum = head
    .reduce((a, b) => a + b, 0)
    .toString(8)
    .padStart(6, '0');
  head.write(`${checksum}\0 `, 148);
  return Buffer.concat([head, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}

export const pluginScope = { generation: 1, expectedStoreId: 'store', workspaceId: 'w' };
const session = { storeId: 'store', sessionId: 'a', workspaceId: 'w' };

// Exercise the installed plugin store and Main dispatch. Only the MCP and Vault ports are local stand-ins.
export async function pluginConnectionsFixture(direct = false) {
  const profilePath = await realpath(await mkdtemp(path.join(tmpdir(), 'kite-app-view-')));
  const ports = createNativeMarketplace({
    profilePath,
    workerPath: path.join(import.meta.dir, '../electron/agent-plugin-worker.ts'),
    async fetch() {
      throw Error('unexpected network');
    },
    async publishMarketplace(intent) {
      const store = createAgentPluginStore(profilePath);
      if (intent.kind === 'remove' || intent.kind === 'disable' || intent.kind === 'component')
        store.prepareMarketplaceWithdrawal(intent)();
      else store.prepareMarketplacePublication(intent)();
    },
  });
  const operations: string[] = [];
  const catalogueReads: string[] = [];
  const catalogueServers: string[] = [];
  const accountReads: string[] = [];
  let snapshot = 'c'.repeat(64);
  const remoteSkills = [
    {
      id: '1'.repeat(64),
      name: 'plan-my-day',
      description: '按截止日期和优先级安排今天的任务，标出需要团队协助的事项。',
      dynamic: false,
    },
    {
      id: '2'.repeat(64),
      name: 'project-review',
      description: '总结当前项目的进度、风险和下一步行动。',
      dynamic: true,
    },
  ];
  const tools = [
    {
      name: 'list_issues',
      description:
        '按优先级、团队和状态查找任务。可以按项目、负责人、标签或截止日期进一步缩小范围。未指定负责人时会返回当前团队中符合条件的全部任务。',
      access: 'read',
    },
    { name: 'get_issue', description: '查看任务详情、关联项目和负责人。', access: 'read' },
    {
      name: 'save_issue',
      description: '创建新任务，或修改已有任务的标题和状态。',
      access: 'write',
    },
    { name: 'list_projects', description: '查看当前工作区的项目列表。', access: 'read' },
    { name: 'get_project', description: '查看项目里程碑和当前进度。', access: 'read' },
    { name: 'save_comment', description: '在指定任务下添加评论。', access: 'write' },
    {
      name: 'legacy_service_report',
      description: '服务未声明此工具的读写提示。',
      access: 'unknown',
    },
    { name: 'last_page_tool', description: '上一页未收录的工具。', access: 'read' },
  ] as const;
  function bundleFiles() {
    const files = new Map<string, Uint8Array>([
      [
        'plugin.json',
        Buffer.from(
          JSON.stringify({
            $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
            name: 'team-notes',
            description: '整理协作资料，沉淀团队决策。',
            version: '0.1.0',
          }),
        ),
      ],
    ]);
    for (const [name, label] of [
      ['plan-my-day', '根据团队的迭代计划整理当日工作。'],
      ['meeting-notes', '将讨论记录整理成决定、问题和行动清单。'],
      ['project-review', '收集团队项目的进度与待办事项。'],
    ] as const) {
      files.set(
        `skills/${name}/SKILL.md`,
        Buffer.from(
          `---\nname: ${name}\ndescription: ${label}\n---\n# ${label}\n\n## 整理步骤\n\n1. 从上次讨论中提取已确认的决定。\n2. 为每项后续工作附上负责人和截止日期。\n3. 单列待确认问题。\n\n**交付内容**\n\n提供一份便于分享的 Markdown 清单。\n`,
        ),
      );
    }
    return files;
  }
  function installBundle() {
    const files = bundleFiles();
    return createAgentPluginStore(profilePath).install(
      { source: 'kite-test/team-notes', revision: '5'.repeat(40), files },
      'w',
    );
  }
  const loggedIn = new Set<string>();
  const challenged = new Set<string>();
  const ready = new Set<string>();
  function completeConnection(serverId: string) {
    ready.add(serverId);
    const store = createAgentPluginStore(profilePath);
    for (const plugin of store.list()) {
      const binding = store.pluginAccountBinding(plugin.id, serverId);
      if (binding) store.recordAppInstallationConnected(plugin.id, serverId, binding.installation);
    }
  }
  const journal = new Map<string, NativeMcpSubmission>();
  function holdSessionRequest(serverId: string, actionId: 'mcp.connect' | 'mcp.auth.login') {
    const original: NativeMcpSubmission = {
      kind: 'settings.mcp.submission',
      ...session,
      serverId,
      name: 'app',
      commandId: 'legacy-pending',
      actionId,
      phase: 'pending',
      association: 'current',
      bodySha256: '0'.repeat(64),
      requestSha256: '1'.repeat(64),
    };
    journal.set(original.commandId, original);
    return original;
  }
  const state = {
    away: false,
    replaceCatalogue: false,
    selection: 1,
    lookups: 0,
    canWrite: true,
    loginComplete: false,
    refreshRejected: false,
    callbackReceived: false,
    callbackError: undefined as Submission['error'],
    supportsRevocation: true,
    vaultLocked: false,
    expectedSecret: 'fixture-token',
    rejectTokenSave: false,
    holdTokenConnection: false,
    loginUnknown: false,
    launchFailed: false,
    authScopeUnavailable: false,
    sessionUnavailable: false,
    unknownReadyReads: 0,
    toolsFailure: false,
    credentialRevision: 0,
    failFirstRead: false,
    catalogueUnavailable: false,
    rejectCatalogue: false,
    refreshOnRead: false,
    emptyTools: false,
  };
  type Submission = Extract<
    Awaited<ReturnType<PluginAuthorizationPort>>,
    { kind: 'submission' }
  >['submission'];
  const attempts = new Map<string, Submission>();
  const refreshed = new Set<string>();
  const authorize: PluginAuthorizationPort = async (input) => {
    assert.ok(!('workspaceId' in input) && !('sessionId' in input));
    if (input.operation === 'publicTools') {
      assert.deepEqual(Object.keys(input).sort(), ['entryId', 'expectedStoreId', 'operation']);
      if (input.entryId === 'kite-apps:github' || input.entryId === 'kite-apps:firecrawl')
        return { kind: 'authorizationRequired' };
      return { kind: 'tools', snapshot, protocol: '2025-11-25', tools: [...tools] };
    }
    if (input.operation === 'cancelConnection') return { kind: 'connectionCancelled' };
    const id = input.serverId;
    const binding = ports.store.pluginAccountBinding!(input.pluginId, id);
    assert.equal(input.installation, binding?.installation);
    if (state.authScopeUnavailable && input.operation === 'status')
      throw Error('mcp_oauth_scope_changed');
    if (state.vaultLocked) throw Error('mcp_credential_store_locked');
    let value = attempts.get(id);
    const status = () => ({
      kind: 'status' as const,
      observation: (refreshed.has(id) ? 'e' : 'd').repeat(63) + String(state.credentialRevision),
      credentialPresent: loggedIn.has(id),
      requiresLogin: !binding?.header && (!loggedIn.has(id) || state.refreshRejected),
      ...(value && value.phase !== 'completed' && { submission: value }),
    });
    if (input.operation === 'status') return status();
    if (input.operation === 'tools') {
      if (!loggedIn.has(id) || state.refreshRejected)
        throw Error('mcp_plugin_catalogue_unavailable');
      accountReads.push(id);
      if (state.rejectCatalogue) {
        state.refreshRejected = true;
        throw Error('mcp_plugin_catalogue_unavailable');
      }
      if (state.toolsFailure || state.failFirstRead) {
        state.failFirstRead = false;
        throw Error('mcp_plugin_catalogue_unavailable');
      }
      const rotate = state.refreshOnRead && !refreshed.has(id);
      if (rotate) refreshed.add(id);
      return {
        kind: 'tools',
        ...(rotate && { credentialRefreshed: true as const }),
        // Use a different first page from the bundled samples and the session.
        tools: state.emptyTools
          ? []
          : [...tools.slice(3, 6), ...tools.slice(0, 3), ...tools.slice(6)],
        snapshot,
        protocol: '2025-11-25',
      };
    }
    if ('observation' in input) assert.equal(input.observation, status().observation);
    if (binding?.header) {
      if (input.operation === 'save') {
        assert.equal(input.secret, state.expectedSecret);
        if (state.rejectTokenSave) throw Error('mcp_credential_store_unavailable');
        loggedIn.add(id);
      } else if (input.operation === 'clear') loggedIn.delete(id);
      else throw Error('invalid_token_operation');
      if (loggedIn.has(id) && !state.holdTokenConnection) completeConnection(id);
      else ready.delete(id);
      return status();
    }
    if ('commandId' in input) {
      if (!value || input.commandId !== value.commandId)
        throw Error('plugin_mcp_submission_unavailable');
      if (input.operation === 'cancel') {
        operations.push('cancel');
        value = {
          operation: 'login',
          commandId: value.commandId,
          phase: 'cancelled',
          browserOpened: value.browserOpened,
        };
      } else {
        state.lookups++;
        if (value.phase === 'pending') {
          if (state.callbackError) {
            value = {
              operation: 'login',
              commandId: value.commandId,
              phase: 'failed',
              browserOpened: true,
              error: state.callbackError,
            };
          } else if (state.loginComplete) {
            loggedIn.add(id);
            completeConnection(id);
            state.refreshRejected = false;
            value = {
              operation: 'login',
              commandId: value.commandId,
              phase: 'completed',
              browserOpened: true,
            };
          } else
            value = {
              ...value,
              browserOpened: true,
              ...(state.callbackReceived && { callbackReceived: true }),
            };
        }
      }
    } else {
      assert.ok(value?.phase !== 'pending' && value?.phase !== 'outcome_unknown');
      const commandId = `plugin-oauth-${crypto.randomUUID()}`;
      if (input.operation === 'save') throw Error('invalid_oauth_operation');
      operations.push(input.operation);
      if (input.operation === 'login') {
        value = {
          commandId,
          operation: 'login',
          browserOpened: false,
          ...(state.launchFailed
            ? { phase: 'failed', error: 'mcp_oauth_browser_unavailable' }
            : state.loginUnknown
              ? { phase: 'outcome_unknown', error: 'mcp_oauth_publication_unknown' }
              : { phase: 'pending', cancellable: true }),
        };
      } else {
        const unsupported = input.operation === 'revoke' && !state.supportsRevocation;
        loggedIn.delete(id);
        ready.delete(id);
        value = {
          commandId,
          operation: input.operation,
          phase: 'completed',
          ...(unsupported && { revocationUnsupported: true }),
        };
      }
    }
    attempts.set(id, value);
    return { kind: 'submission', submission: value };
  };
  let observation = 0;
  const owner = new NativeAgentPlugins(
    {
      ...ports,
      async acquire(repository, _ref, signal) {
        assert.equal(repository, 'kite-test/team-notes');
        const revision = '5'.repeat(40);
        const root = `team-notes-${revision}`;
        const archive = path.join(profilePath, 'test.tar');
        await Bun.write(
          archive,
          Buffer.concat([
            tarRecord('pax_global_header', 'g', `52 comment=${revision}\n`),
            tarRecord(root + '/', '5'),
            ...[...bundleFiles()].map(([name, bytes]) =>
              tarRecord(`${root}/${name}`, '0', Buffer.from(bytes)),
            ),
            Buffer.alloc(1024),
          ]),
        );
        return preparePluginArchive(
          { archive, archiveRoot: 'team-notes', source: repository, revision, async dispose() {} },
          path.join(import.meta.dir, '../electron/agent-plugin-worker.ts'),
          profilePath,
          signal,
        );
      },
      ...(direct ? { pluginAuthorization: authorize } : {}),
      async pluginCatalogue(input, signal) {
        signal.throwIfAborted();
        if (!ready.has(input.serverId)) throw Error('not connected');
        const { query } = input;
        catalogueServers.push(input.serverId);
        catalogueReads.push(query.operation);
        if (state.replaceCatalogue) {
          snapshot = 'd'.repeat(64);
          state.replaceCatalogue = false;
        }
        if (query.snapshot && query.snapshot !== snapshot) throw Error('stale');
        if (query.operation === 'tools') {
          if (state.catalogueUnavailable) throw Error('mcp_plugin_catalogue_unavailable');
          if (state.away)
            return {
              kind: 'tools',
              snapshot: null,
              total: 0,
              supportsSkills: false,
              tools: [],
              next: null,
            };
          const start = query.start ?? 0;
          return {
            kind: 'tools',
            snapshot,
            total: tools.length,
            protocol: '2026-07-28',
            supportsSkills: true,
            tools: tools.slice(start, start === 0 ? 7 : 8),
            next: start === 0 ? 7 : null,
          };
        }
        if (query.operation === 'skills')
          return { kind: 'skills', snapshot, skills: remoteSkills, invalid: 0 };
        const match = remoteSkills.find((skill) => skill.id === query.skillId);
        if (!match) throw Error('not listed');
        return {
          kind: 'skill',
          snapshot,
          skillId: match.id,
          verified: !match.dynamic,
          body: '# 今日计划\n\n## 按优先级整理\n\n- 列出即将到期的任务。\n- 标出依赖其他团队的工作。\n- 给每个任务安排预计时间。\n\n**输出**\n\n按上午、下午和待确认事项分组。',
        };
      },
      registryCredentials: {
        async read({ serverId }) {
          if (state.vaultLocked) throw Error('vault_locked');
          return { observation: serverId, credentialPresent: loggedIn.has(serverId) };
        },
        async mutate({ serverId }, seen, update) {
          assert.equal(seen, serverId);
          if (update.operation === 'save') {
            assert.equal(update.secret, 'fixture-token');
            loggedIn.add(serverId);
          } else loggedIn.delete(serverId);
          ready.delete(serverId);
          return { credentialPresent: loggedIn.has(serverId) };
        },
      },
    },
    (workspaceId) => ({
      workspaceId,
      generation: 1,
      storeId: 'store',
      selection: state.selection,
      sessionId: 'a',
    }),
  );
  async function respond(request: NativePluginRequest): Promise<NativePluginResult | null> {
    assert.ok(isNativePluginRequest(request));
    if (
      request.method === 'settings.plugins.account' ||
      request.method === 'settings.plugins.publicTools'
    ) {
      const result = await owner.invoke(request);
      assert.ok(isNativeSettingsReply({ ok: true, value: result }));
      return result;
    }
    if (!('serverId' in request)) {
      if (request.method === 'settings.plugins.marketplace.inspect')
        assert.ok(request.entryId.startsWith('kite-apps:'));
      const reply = await owner.invoke(request, undefined, { includeAccounts: true });
      if (reply?.kind === 'settings.plugins.list')
        return {
          ...reply,
          plugins: reply.plugins.map((p) => ({
            ...p,
            mcp: p.mcp.map((server) => ({
              ...server,
              ready: !state.sessionUnavailable && ready.has(server.serverId!),
            })),
          })),
        };
      return reply;
    }
    const { serverId: id } = request;
    const result = await owner.invokeMcp(request, {
      async read() {
        if (state.sessionUnavailable) throw Error('workspace_configuration_unavailable');
        return {
          kind: 'settings.mcp',
          ...session,
          observationId: ++observation,
          canWrite: state.canWrite,
          errors: [],
          servers: [
            {
              id,
              source: { kind: 'workspace', id, revision: 'rev' },
              configDigest: 'digest',
              transport: 'http',
              admitted: true,
              selected: true,
              available: true,
              reason: null,
            },
          ],
          sources: [
            {
              id,
              name: 'app',
              source: { kind: 'workspace', pathDigest: 'digest', rootIdentity: 'root' },
              rawEntryDigest: 'raw',
              transportDigest: 'transport',
              transport: 'http',
              enabled: true,
              admitted: true,
              reason: null,
              configDigest: 'digest',
            },
          ],
          nextAfterId: null,
          snapshots: [],
          nextAfterKey: null,
        };
      },
      async sources() {
        throw Error('no pagination');
      },
      async auth(observationId, serverId) {
        assert.equal(serverId, id);
        return {
          kind: 'settings.mcp.auth',
          observationId,
          status: {
            serverId,
            workspaceId: 'w',
            loginAllowed: challenged.has(id),
            policy: 'auto',
            status: 'available',
            credentialPresent: loggedIn.has(id),
          },
        };
      },
      async submit(observationId, operation, check) {
        check?.();
        assert.equal(observationId, observation);
        assert.ok('serverId' in operation && operation.serverId === id);
        const { kind } = operation;
        if (kind !== 'connect' && kind !== 'login' && kind !== 'clear' && kind !== 'revoke')
          throw Error('unexpected operation');
        operations.push(kind);
        const row: NativeMcpSubmission = {
          kind: 'settings.mcp.submission',
          ...session,
          serverId: id,
          name: 'app',
          commandId: `op-${operations.length}`,
          actionId: kind === 'connect' ? 'mcp.connect' : `mcp.auth.${kind}`,
          phase: 'completed',
          association: 'current',
          bodySha256: '0'.repeat(64),
          requestSha256: '1'.repeat(64),
        };
        if (kind === 'connect' && !loggedIn.has(id)) {
          challenged.add(id);
          row.phase = 'failed';
          row.error = 'mcp_oauth_login_required';
        } else if (kind === 'login' && state.launchFailed) {
          row.phase = 'failed';
          row.error = 'mcp_oauth_browser_unavailable';
        } else if (kind === 'login') {
          row.phase = state.loginUnknown ? 'outcome_unknown' : 'pending';
          row.executionId = `job-${operations.length}`;
        } else if (kind === 'connect') {
          completeConnection(id);
          state.away = false;
        } else if (kind === 'revoke' && !state.supportsRevocation) {
          row.fact = {
            storeId: 'store',
            sessionId: 'a',
            command: null,
            execution: null,
            binding: null,
            phase: 'completed',
            authStatus: 'not_supported',
            effectAttempted: false,
            reason: null,
          };
        } else {
          loggedIn.delete(id);
          ready.delete(id);
        }
        journal.set(row.commandId, row);
        return row;
      },
      get submissions() {
        return [...journal.values()];
      },
      async lookup(commandId) {
        state.lookups++;
        const row = journal.get(commandId)!;
        if (state.loginComplete && row.phase === 'pending' && row.actionId === 'mcp.auth.login') {
          loggedIn.add(row.serverId!);
          row.phase = 'completed';
        }
        return row;
      },
      async cancel(commandId) {
        const row = journal.get(commandId)!;
        assert.equal(row.phase, 'pending');
        operations.push('cancel');
        row.phase = 'cancelled';
        return row;
      },
    });
    assert.ok(isNativeSettingsReply({ ok: true, value: result }));
    if (result.kind !== 'settings.plugins.mcp') return result;
    if (loggedIn.has(id) && state.unknownReadyReads > 0) {
      state.unknownReadyReads--;
      return { ...result, ready: undefined };
    }
    return { ...result, ready: ready.has(id) };
  }
  async function close() {
    await owner.close();
    await rm(profilePath, { recursive: true, force: true });
  }
  return {
    respond,
    owner,
    close,
    state,
    operations,
    catalogueReads,
    catalogueServers,
    accountReads,
    completeBrowserLogin() {
      const entry = [...attempts].find(
        ([, row]) => row.phase === 'pending' && row.operation === 'login',
      );
      assert.ok(entry);
      loggedIn.add(entry[0]);
      completeConnection(entry[0]);
      state.refreshRejected = false;
      attempts.set(entry[0], { ...entry[1], phase: 'completed' });
    },
    installBundle,
    ready,
    loggedIn,
    holdSessionRequest,
    journal,
  };
}
