import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createClient } from '@kite-ai/client';
import {
  isVisualRevision,
  type VisualRevision,
  visualHistory,
  visualObject,
  visualOwner,
} from '@kite-ai/client/visualize';
import {
  createDefaultProcessConfiguration,
  createSummaryCompressor,
} from '@kite-ai/service/configuration';
import { startService } from '../../src';
import { routeId } from '../../src/user-configuration';
import { forkPublications } from '../../src/visualize/fork';
import {
  parseInput,
  resolveVisual,
  sameTarget,
  type VisualInput,
} from '../../src/visualize/resolve';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

const source = (
  template: VisualInput['template'],
  version: number,
  purpose: 'base' | 'reference' = 'base',
): VisualInput['sources'][number] => ({ template, name: '', version, purpose, match: [] });
const start = (template: VisualInput['template'], title: string): VisualInput => ({
  template,
  title,
  intent: 'create',
  changes: [],
  sources: [],
  data: [],
});
const composer = start('composer', '留言框'),
  sidebar = start('sidebar', '项目导航');
const revision: VisualInput = {
  ...composer,
  intent: 'revise',
  title: '',
  sources: [source('composer', 1), source('sidebar', -1, 'reference')],
  changes: [
    { field: 'radius', value: '@reference' },
    { field: 'layout', value: 'tall' },
  ],
};

test('one visualize tool, sealed materials, two compressions, independent roots and explicit branches from earlier versions', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-visualize-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const expectedStoreId = (await store.getMetadata()).storeId;
  let pending: (VisualInput | VisualInput[])[] = [];
  let compacting = false;
  const requests: {
    tools?: { function: { name: string } }[];
    messages: { role: string; content: unknown }[];
  }[] = [];
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as (typeof requests)[number];
      requests.push(body);
      const discover = pending.length && !body.tools?.some((t) => t.function.name === 'visualize');
      const call = discover ? { name: 'visualize' } : pending.shift();
      const chunk = (delta: unknown, finishReason: string | null) =>
        'data: ' +
        JSON.stringify({
          id: 'local',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'fixed',
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        }) +
        '\n\n';
      const delta = call
        ? {
            tool_calls: (Array.isArray(call) ? call : [call]).map((item, index) => ({
              index,
              id: `call-${requests.length}-${index}`,
              type: 'function',
              function: {
                name: discover ? 'search_tools' : 'visualize',
                arguments: JSON.stringify(item),
              },
            })),
          }
        : { content: compacting ? '摘要。' : '已完成。' };
      return new Response(
        `${chunk(delta, null) + chunk({}, call ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const path = join(profile.profilePath, 'config.jsonc');
  writeFileSync(
    path,
    JSON.stringify({
      providers: {
        local: {
          type: 'openai-compatible',
          baseURL: `${provider.url.href}v1`,
          models: { fixed: {} },
        },
      },
    }),
  );
  const host = createDefaultProcessConfiguration({
    profile,
    desktopVisuals: true,
    userConfigurationPath: path,
    credentialBackend: createTemporaryCredentialBackend(),
    compressor: createSummaryCompressor({
      async shouldCompress() {
        return false;
      },
      async validateSummary() {
        return true;
      },
    }),
  });
  const artifacts = createArtifactStore({ profile, store });
  const readMaterial = artifacts.read.bind(artifacts);
  let unavailable: string | undefined;
  artifacts.read = async (request) => {
    const bytes = await readMaterial(request);
    return request.refId === unavailable ? new Uint8Array([123, 125]) : bytes;
  };
  const runtime = createRuntime({
    ...host,
    store,
    artifacts,
    permissions: host.permissions!,
  });
  const permissionManagement = host.permissionManagement!(runtime);
  const target = {
    dataRoot: profile.dataRoot,
    name: profile.profile,
    accessKey: profile.profileAccessKey,
  };
  const service = await startService({
    runtime,
    profile: target,
    buildId: 'visualize',
    subjectId: 'owner',
    permissionManagement,
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    expected: {
      profile: target,
      apiMajor: 1,
      requiredCapabilities: ['commands', 'context', 'model_inputs'],
    },
  });
  try {
    await client.connect();
    await client.createWorkspace({
      expectedStoreId,
      id: 'w',
      rootUri: pathToFileURL(workspace).href,
      name: 'Owned',
    });
    for (const sessionId of ['s', 'other']) {
      await client.createSession({
        expectedStoreId,
        sessionId,
        workspaceId: 'w',
        commandId: `create-${sessionId}`,
        title: sessionId,
      });
      await initializeLivePermissionFixture({
        runtime,
        profile,
        expectedStoreId,
        subjectId: 'owner',
        sessionId,
        workspaceId: 'w',
        mode: 'accept_edits',
        trusted: true,
      });
    }
    const rows = async (session = 's') => {
      const views = await client.queryExtension(session, visualOwner, visualHistory, {});
      const payload = views[0]?.payload;
      if (
        !visualObject(payload) ||
        !Array.isArray(payload.rows) ||
        !payload.rows.every(isVisualRevision)
      )
        throw Error('invalid_history');
      return payload.rows as VisualRevision[];
    };
    const run = async (
      commandId: string,
      input: VisualInput | (VisualInput | VisualInput[])[],
      content = '请制作一份设计稿',
      plan = false,
      sessionId = 's',
    ) => {
      pending = Array.isArray(input) ? [...input] : [input];
      const index = requests.length;
      await client.startRun(sessionId, {
        kind: 'run.start',
        modelId: routeId('local', 'fixed'),
        expectedStoreId,
        commandId,
        content,
        ...(plan
          ? {
              extensionInputs: [
                {
                  extensionId: 'builtin.planning',
                  definitionVersion: '1',
                  input: { mode: 'plan' },
                },
              ],
            }
          : {}),
      });
      await runtime.waitForCommand(commandId, { timeoutMs: 8000 });
      const view = await runtime.getView(sessionId);
      const current = view.runs.at(-1);
      if (current?.status !== 'completed')
        throw Error(
          JSON.stringify([
            commandId,
            current?.status,
            current?.reason,
            view.executions
              .slice(-3)
              .map((e) => [e.kind, e.status, JSON.stringify(e.result).slice(0, 260)]),
          ]),
        );
      const names = requests[index]?.tools?.map((t) => t.function.name) ?? [];
      const offset = names.includes('visualize') ? 0 : 1;
      expect(names).toContain('search_tools');
      expect(requests[index + offset]?.tools?.some((t) => t.function.name === 'visualize')).toBe(
        true,
      );
      const tool = view.executions.find(
        (e) =>
          e.runId === current?.id &&
          e.kind === 'tool' &&
          e.callId === `call-${index + offset + 1}-0`,
      );
      expect(tool?.result).toMatchObject({ outcome: 'succeeded' });
      expect(JSON.stringify(requests.slice(index))).not.toContain('visual-state');
      expect(JSON.stringify(requests.slice(index))).not.toContain('artifactRefs');
      expect(JSON.stringify(requests.slice(index))).not.toContain('content_refs');
      expect(JSON.stringify(requests.slice(index))).not.toContain('materialId');
      return rows(sessionId);
    };
    const compact = async (commandId: string) => {
      const before = await client.getContext('s', { storeId: expectedStoreId });
      compacting = true;
      await client.compressContext('s', {
        expectedStoreId,
        commandId,
        expectedContextSelectionId: before.selection.id,
      });
      await runtime.waitForCommand(commandId, { timeoutMs: 8000 });
      compacting = false;
      const after = await client.getContext('s', { storeId: expectedStoreId });
      expect(after.compression).toBeDefined();
      expect(after.selection.id).toBe(before.selection.id);
      expect(after.compression?.id).not.toBe(before.compression?.id);
      const manifest = (await runtime.getView('s')).runs.at(-1)?.configuration;
      expect(JSON.stringify(manifest)).not.toContain(visualOwner);
    };
    const first = (await run('input', composer))[0]!;
    expect(first).toMatchObject({ title: '留言框', version: 1, params: { radius: 22 } });
    const two = await run('nav', sidebar);
    expect(two).toHaveLength(2);
    const nav = two.find((r) => r.template === 'sidebar')!;
    const fork = async (sourceId: string, target: string, cut?: VisualRevision) => {
      const parent = await client.getView(sourceId);
      const reply =
        cut &&
        [...parent.messages]
          .reverse()
          .find((m) => m.role === 'assistant' && (m.originMessage?.runId ?? m.runId) === cut.runId);
      if (cut && !reply) throw Error('missing_fork_reply');
      await client.forkSession(sourceId, {
        expectedStoreId,
        commandId: `fork-${target}`,
        newSessionId: target,
        expectedContextSelectionId: parent.session.contextSelectionId,
        title: target,
        ...(reply ? { boundary: { messageId: reply.id, seq: reply.seq } } : {}),
      });
    };
    const callsBeforeFork = requests.length;
    await fork('s', 'early', first);
    await fork('s', 'branch');
    expect(await rows('early')).toEqual([first]);
    expect(await rows('branch')).toEqual(two);
    const forkQuery = {
      sessionId: 'branch',
      extensionId: visualOwner,
      queryId: visualHistory,
      input: {},
    };
    await expect(
      runtime.queryExtension({ ...forkQuery, subjectId: 'unrelated' }),
    ).rejects.toMatchObject({ code: 'permission_denied' });
    const noIdentity = await runtime.queryExtension(forkQuery);
    expect(noIdentity[0]?.payload).toMatchObject({ rows: [] });
    const selection = (await runtime.getSession('branch'))!.contextSelectionId;
    // Put the receipt and its final answer on separate pages of the actual Store.
    let windows = 0;
    const separated = await forkPublications(
      {
        getSessionState: (id) => runtime.getSessionState(id),
        getExecution: (id) => runtime.getExecution(id),
        readConversationWindow: (input) => {
          windows++;
          return runtime.readConversationWindow({ ...input, limit: 1 });
        },
      },
      'branch',
      { storeId: expectedStoreId, subjectId: 'owner' },
      selection,
    );
    expect(windows).toBeGreaterThan(2);
    expect(separated.map((r) => r.runId).sort()).toEqual(two.map((r) => r.runId).sort());
    expect(requests.length).toBe(callsBeforeFork);
    const firstExecution = (await runtime.getView('s')).executions.find(
      (e) => e.kind === 'tool' && e.runId === first.runId && e.definitionId === 'visualize',
    )!;
    const material = (firstExecution.result as { details: { materialId: string } }).details
      .materialId;
    expect(material).toStartWith('artifact-');
    unavailable = material;
    const [partial] = await client.queryExtension('s', visualOwner, visualHistory, {});
    expect(partial?.payload).toMatchObject({ unavailable: [first.runId], rows: [nav] });
    const [inherited] = await client.queryExtension('branch', visualOwner, visualHistory, {});
    expect(inherited?.payload).toMatchObject({ unavailable: [first.runId], rows: [nav] });
    // A broken composer in a fork must not block an unrelated sidebar revision.
    await fork('s', 'independent');
    const healthy = await run(
      'independent-nav',
      {
        ...sidebar,
        intent: 'revise',
        title: '',
        sources: [source('sidebar', -1)],
        changes: [{ field: 'width', value: '310' }],
      },
      '只调整分支里的侧边栏',
      false,
      'independent',
    );
    expect(healthy).toHaveLength(2);
    expect(healthy.find((v) => v.version === 2)).toMatchObject({
      parentId: nav.id,
      objectId: nav.id,
      params: { width: 310 },
    });
    pending = [revision];
    await client.startRun('s', {
      expectedStoreId,
      kind: 'run.start',
      modelId: routeId('local', 'fixed'),
      commandId: 'damaged',
      content: '以输入框第一稿为基准',
    });
    await runtime.waitForCommand('damaged', { timeoutMs: 10000 });
    expect(
      (await runtime.getView('s')).executions.filter((e) => e.kind === 'tool').at(-1)?.status,
    ).toBe('failed');
    unavailable = undefined;
    expect(await rows()).toEqual(two);
    expect(await rows('other')).toHaveLength(0);
    await compact('compact-1');
    const third = (await run('revise-input', revision)).find((r) => r.version === 2)!;
    expect(third).toMatchObject({
      parentId: first.id,
      objectId: first.id,
      referenceId: nav.id,
      params: { radius: 8, layout: 'tall' },
    });
    await compact('compact-2');
    const fourth = (
      await run('revise-nav', {
        ...sidebar,
        intent: 'revise',
        title: '',
        sources: [source('sidebar', -1)],
        changes: [{ field: 'width', value: '300' }],
      })
    ).find((r) => r.template === 'sidebar' && r.version === 2)!;
    expect(fourth).toMatchObject({ parentId: nav.id, objectId: nav.id, params: { width: 300 } });
    expect(await rows('branch')).toEqual(two);
    const child = await run(
      'fork-revise',
      {
        ...revision,
        sources: [source('composer', -1)],
        changes: [{ field: 'space', value: '11' }],
      },
      '从分支里的输入框继续',
      false,
      'branch',
    );
    expect(child).toHaveLength(3);
    const own = child.find((item) => item.version === 2)!;
    expect(own).toMatchObject({ parentId: first.id, objectId: first.id, params: { space: 11 } });
    expect(own.id).not.toBe(third.id);
    expect((await rows()).some((item) => item.id === own.id)).toBe(false);
    await fork('branch', 'nested');
    expect(await rows('nested')).toEqual(child);
    await fork('branch', 'nested-early', first);
    expect(await rows('nested-early')).toEqual([first]);
    const afterKey = `revision-${new Bun.CryptoHasher('sha256').update(child[0]!.runId).digest('hex')}`;
    const [tail] = await client.queryExtension('branch', visualOwner, visualHistory, {
      afterKey,
    });
    expect(tail?.payload).toMatchObject({ rows: child.slice(1), next: null });
    const branched = await run(
      'branch-from-first',
      { ...revision, changes: [{ field: 'space', value: '14' }], sources: [source('composer', 1)] },
      // Old text can be present in the transcript. It no longer selects a base or supplies edits.
      `〔引用输入框 · "留言框" · 第1稿 · ${first.id}〕 调整 {"radius":30}\n从输入框第一稿分支，把间距设为 14`,
    );
    expect(branched.find((r) => r.version === 3)).toMatchObject({
      parentId: first.id,
      params: { space: 14, layout: 'compact', radius: 22 },
    });
    expect(branched.find((r) => r.id === first.id)).toEqual(first);
    const comparison: VisualInput = {
      ...revision,
      intent: 'compare',
      changes: [],
      sources: [source('composer', 1), source('composer', 2, 'reference')],
    };
    const compare = await run('compare', comparison);
    expect(compare).toEqual(branched);
    expect(JSON.stringify(requests.at(-1)?.messages.at(-1))).toContain('differences');
    expect(await run('compare-followup', [comparison, start('sidebar', '不应另建')])).toEqual(
      branched,
    );
    const mixed = await run(
      'compare-in-batch',
      [[comparison, start('sidebar', '不应发布')]],
      '只对比两稿',
    );
    expect(mixed).toEqual(branched);
    const batch = await runtime.getView('s');
    const batchTools = batch.executions.filter(
      (execution) => execution.runId === batch.runs.at(-1)!.id && execution.kind === 'tool',
    );
    expect(batchTools).toHaveLength(2);
    expect(batchTools.find((e) => e.callId?.endsWith('-0'))?.result).toMatchObject({
      details: { kind: 'compare' },
    });
    expect(batchTools.find((e) => e.callId?.endsWith('-1'))?.result).toMatchObject({
      outcome: 'failed',
    });
    const planRows = await run(
      'plan-design',
      start('composer', '计划输入框'),
      '讨论计划时预览输入框',
      true,
    );
    expect(planRows.find((v) => v.title === '计划输入框')).toMatchObject({ version: 1 });
    const ambiguous: VisualInput = { ...revision, changes: [], sources: [source('composer', 1)] };
    const afterGuess = await run('ambiguous', [ambiguous, start('sidebar', '不应创建')]);
    expect(afterGuess).toEqual(planRows);
    const batchGuess = await run('ambiguous-batch', [
      [ambiguous, start('sidebar', '不应创建')],
      start('sidebar', '不得换目标'),
    ]);
    expect(batchGuess).toEqual(planRows);
    expect(JSON.stringify(requests.at(-1)?.messages.at(-1))).toContain('确认');
    const miss: VisualInput = {
      ...revision,
      template: 'sidebar',
      changes: [],
      sources: [{ ...source('sidebar', 1), match: [{ field: 'width', value: '319' }] }],
    };
    const wrongTarget = await run('wrong-target', [
      miss,
      { ...miss, sources: [source('sidebar', 2)] },
    ]);
    expect(wrongTarget).toEqual(planRows);
    const corrected = await run('same-target', [
      [miss, start('sidebar', '未命中也不能另建')],
      { ...miss, sources: [source('sidebar', 1)], changes: [{ field: 'width', value: '312' }] },
    ]);
    expect(
      corrected.find((item) => item.template === 'sidebar' && item.version === 3),
    ).toMatchObject({ parentId: nav.id, params: { width: 312 } });
    expect(corrected).toHaveLength(planRows.length + 1);
    const more = await run(
      'one-publication',
      [start('chart', '趋势 A'), start('chart', '趋势 B')].map((v) => ({
        ...v,
        data: [{ label: '一月', value: 100 }],
      })),
    );
    expect(more.filter((v) => v.template === 'chart')).toHaveLength(1);
    await fork('s', 'post-compact');
    expect(await rows('post-compact')).toEqual(more);
    // Editing the second navigation turn cuts the old tail. Its v2, the branch,
    // the second composer and the chart must all disappear from subsequent lookups.
    const previous = await runtime.getView('s');
    const cut = previous.messages.find((m) => m.runId === fourth.runId && m.role === 'user')!;
    pending = [
      { ...miss, sources: [source('sidebar', -1)], changes: [{ field: 'width', value: '284' }] },
    ];
    await client.startRun('s', {
      expectedStoreId,
      commandId: 'edit-nav',
      kind: 'run.start',
      modelId: routeId('local', 'fixed'),
      content: '改为 284 像素',
      edit: {
        messageId: cut.id,
        seq: cut.seq,
        expectedContextSelectionId: previous.session.contextSelectionId,
        expectedHighWaterSeq: previous.session.nextSeq,
      },
    });
    await runtime.waitForCommand('edit-nav', { timeoutMs: 10000 });
    const edited = await rows();
    expect(edited).toHaveLength(4);
    expect(edited.some((row) => row.id === fourth.id)).toBe(false);
    expect(edited.find((row) => row.template === 'sidebar' && row.version === 2)).toMatchObject({
      parentId: nav.id,
      params: { width: 284 },
    });
    // The fork keeps the visible materials at its own cut, including the
    // chart data absent from the model receipt, even after a parent edit.
    expect(await rows('post-compact')).toEqual(more);
    expect(await rows('nested')).toEqual(child);
    expect(JSON.stringify(requests)).not.toContain('<!doctype');
  } finally {
    client.disposeNetwork();
    await service.close();
    provider.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
}, 100000);

test('visualize fails closed on ambiguous versions, malformed parameters and missing bases', () => {
  const publish = (input: VisualInput, rows: VisualRevision[], id: string) => {
    const value = resolveVisual(parseInput(input), rows, `run-${id}`, id);
    if (value.kind !== 'published') throw Error('expected_revision');
    return value.row;
  };
  const withReference = {
    ...composer,
    sources: [source('sidebar', 1, 'reference')],
    changes: [{ field: 'radius', value: '@reference' }],
  };
  expect(sameTarget(withReference, { ...withReference, title: '不同的输入框' })).toBe(false);
  const one = publish(composer, [], 'one');
  const two = publish({ ...composer, title: '另一个留言框' }, [one], 'two');
  const revise: VisualInput = { ...revision, sources: [source('composer', -1)], changes: [] };
  expect(resolveVisual(revise, [one, two], 'c', 'three').kind).toBe('multiple_matches');
  expect(() => resolveVisual({ ...revise, sources: [] }, [one], 'c', 'three')).toThrow(
    'base_required',
  );
  expect(() =>
    publish({ ...composer, changes: [{ field: 'radius', value: '999' }] }, [], 'x'),
  ).toThrow();
  expect(() =>
    publish({ ...composer, changes: [{ field: 'placeholder', value: '<script>' }] }, [], 'x'),
  ).toThrow();
  expect(() =>
    publish({ ...composer, changes: [{ field: '__proto__', value: 'bad' }] }, [], 'x'),
  ).toThrow();
  expect(() => publish({ ...start('chart', '数量') }, [], 'x')).toThrow();
  const data = [
    { label: '<10', value: 1 },
    { label: '>=10', value: 2 },
  ];
  expect(publish({ ...start('chart', '数量'), data }, [], 'comparison').data).toEqual(data);
  expect(() =>
    publish({ ...start('chart', '数量'), data: [{ label: '<script>', value: 1 }] }, [], 'html'),
  ).toThrow();
  expect(
    publish({ ...start('chart', '数量'), data: [{ label: '周一', value: -4 }] }, [], 'c').data[0]
      ?.value,
  ).toBe(-4);
});
