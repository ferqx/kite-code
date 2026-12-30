import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import type { PermissionMode } from '@kite-ai/agent/permissions';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createClient } from '@kite-ai/client';
import {
  createPrivateText,
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { historyReview } from '../fixtures/history-review';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

const reviewReason = 'Exact requested destination rejected by the safety reviewer';
async function fixture(
  mode: PermissionMode,
  decision = 'approve_once',
  guard?: 'off' | 'ssrf',
  trusted = true,
  batch = false,
  suffix = '',
  history?: ReturnType<typeof historyReview>,
) {
  const root = temporaryDirectory('kite-web-permission-');
  const workspace = join(root, 'workspace');
  privateDirectory(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'new' });
  privateDirectory(profile.profilePath);
  let dns = 0,
    sockets = 0,
    normal = 0;
  const reviews: Record<string, unknown>[] = [];
  const web = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      sockets++;
      if (new URL(request.url).searchParams.has('redirect'))
        return Response.redirect('http://different.test/page', 302);
      return new Response(
        new URL(request.url).pathname === '/robots.txt'
          ? 'User-agent: *'
          : 'complete approved body',
        { headers: { 'content-type': 'text/plain' } },
      );
    },
  });
  const url = `http://fixture.test:${web.port}/page`;
  const input = batch
    ? { urls: [url, `${url}?second${suffix}`], max_chars: 8, timeout_ms: 4000 }
    : { url: url + suffix };
  const wireTools: { function?: { name?: string; parameters?: object } }[] = [];
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as {
        messages: { role: string; content: string }[];
        tools?: { function?: { name?: string; parameters?: object } }[];
      };
      let payload: Record<string, unknown> | undefined;
      try {
        const parsed = JSON.parse(
          body.messages
            .slice()
            .reverse()
            .find((message) => message.role === 'user')?.content ?? '',
        );
        if (['authorization_check', 'shell_risk', 'tool_action'].includes(parsed.purpose))
          payload = parsed;
      } catch {}
      let delta: unknown, finish: string;
      if (payload) {
        reviews.push({ body, payload, beforeNetwork: { dns, sockets } });
        delta = {
          content: JSON.stringify(
            payload.purpose === 'tool_action'
              ? {
                  risk: 'low',
                  authorization: 'high',
                  prohibited: decision === 'reject',
                  scopeMatch: 'matched',
                  reason: 'Original destination only.',
                  recommendation: 'Keep the original service.',
                }
              : { decision, reason: reviewReason },
          ),
        };
        finish = 'stop';
      } else if (normal++ === 0) {
        wireTools.push(...(body.tools ?? []));
        delta = {
          tool_calls: [
            {
              index: 0,
              id: 'original-fetch',
              type: 'function',
              function: { name: 'web_fetch', arguments: JSON.stringify(input) },
            },
          ],
        };
        finish = 'tool_calls';
      } else {
        delta = { content: 'finished original fetch' };
        finish = 'stop';
      }
      const chunk = (value: unknown, reason: string | null) =>
        `data: ${JSON.stringify({ id: 'response', object: 'chat.completion.chunk', created: 1, model: 'local', choices: [{ index: 0, delta: value, finish_reason: reason }] })}\n\n`;
      return new Response(`${chunk(delta, null)}${chunk({}, finish)}data: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  createPrivateText(
    join(profile.profilePath, 'config.jsonc'),
    JSON.stringify({
      providers: {
        local: {
          type: 'openai-compatible',
          baseURL: `http://127.0.0.1:${provider.port}/v1`,
          models: { local: {} },
        },
      },
    }),
  );
  const host = createDefaultProcessConfiguration({
    hostConfiguration: { configuration: { tools: [{ id: 'web_fetch', definitionVersion: '1' }] } },
    userConfigurationPath: join(profile.profilePath, 'config.jsonc'),
    profile,
    permissionPolicy: {
      readPolicy: () => ({
        mode,
        workspaceTrust: true,
        revision: 'actual-web-policy',
        allowed: [
          { kind: 'model', definitionId: routeId('local', 'local'), definitionVersion: '1' },
          { kind: 'tool', definitionId: 'web_fetch', definitionVersion: '1' },
        ],
      }),
    },
    webFetch: {
      network: {
        policy: guard === 'off' ? { mode: 'off' } : { mode: 'allowlist', hosts: ['fixture.test'] },
        allowLoopbackForTests: guard !== 'ssrf',
        admitHop: async () => ({ allowed: true, revision: 'actual-test-resource-admission' }),
        resolveAddresses: async () => {
          dns++;
          return [{ address: '127.0.0.1', family: 4 }];
        },
      },
    },
  });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const runtime = createRuntime({
    ...host,
    async resolveRunConfiguration(input) {
      const binding = await host.resolveRunConfiguration!(input);
      return history?.select(binding) ?? binding;
    },
    permissions: host.permissions!,
    store,
    artifacts: createArtifactStore({ profile, store }),
  });
  host.permissionManagement?.(runtime);
  const serverProfile = {
    dataRoot: profile.dataRoot,
    name: profile.profile,
    accessKey: profile.profileAccessKey,
  };
  const service = await startService({
    runtime,
    profile: serverProfile,
    subjectId: 'owner',
    buildId: 'web-permission',
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    bootstrap: service.bootstrap,
    expected: {
      profile: serverProfile,
      apiMajor: 1,
      requiredCapabilities: ['commands', 'interactions'],
    },
  });
  await client.connect();
  await client.createWorkspace({
    expectedStoreId,
    id: 'w',
    rootUri: pathToFileURL(workspace).href,
    name: 'temporary',
  });
  await client.createSession({
    expectedStoreId,
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    title: 'web permission',
  });
  await initializeLivePermissionFixture({
    runtime,
    profile,
    expectedStoreId,
    sessionId: 's',
    subjectId: 'owner',
    workspaceId: 'w',
    mode,
    trusted,
  });
  return {
    runtime,
    store,
    client,
    expectedStoreId,
    reviews,
    url,
    input,
    wireTools,
    counts: () => ({ dns, sockets, normal }),
    run: () =>
      client.startRun('s', {
        expectedStoreId,
        commandId: 'work',
        kind: 'run.start',
        modelId: routeId('local', 'local'),
        content: 'fetch exact destination',
      }),
    done: () => runtime.waitForCommand('work', { timeoutMs: 8000 }),
    cards: () => client.listInteractions('s', { storeId: expectedStoreId }),
    tool: async () =>
      (await store.listExecutions('s', 200)).find((row) => row.definitionId === 'web_fetch'),
    async pending() {
      const deadline = Date.now() + 8000;
      while (Date.now() <= deadline) {
        const card = (
          await client.listInteractions('s', { storeId: expectedStoreId, state: 'pending' })
        ).interactions[0];
        if (card) return card;
        await Bun.sleep(10);
      }
      throw new Error('web_permission_card_deadline');
    },
    async close() {
      client.disposeNetwork();
      try {
        await service.close();
      } finally {
        await provider.stop(true);
        await web.stop(true);
        removeTemporaryDirectory(root);
      }
    },
  };
}

test('Request Approval web_fetch waits before DNS/socket; original public approval performs the fetch and exits normally', async () => {
  const f = await fixture('accept_edits');
  try {
    expect(f.counts()).toEqual({ dns: 0, sockets: 0, normal: 0 });
    await f.run();
    const card = await f.pending();
    expect(card.request).toMatchObject({
      definitionId: 'web_fetch',
      input: { url: f.url },
      policy: { mode: 'accept_edits', effects: ['network', 'unknown'] },
    });
    expect(f.counts()).toEqual({ dns: 0, sockets: 0, normal: 1 });
    expect(f.reviews).toHaveLength(0);
    await f.client.answerInteraction('s', card.id, {
      expectedStoreId: f.expectedStoreId,
      commandId: 'approve-fetch',
      expectedRevision: card.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    });
    await f.done();
    expect(await f.tool()).toMatchObject({ status: 'succeeded' });
    expect(f.counts().dns).toBeGreaterThan(0);
    expect(f.counts().sockets).toBeGreaterThan(0);
    expect((await f.runtime.getView('s')).runs[0]!.status).toBe('completed');
    expect((await f.cards()).interactions).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 15000);

test('default Auto web_fetch skips risk review while actual fetch and network guards retain their original boundaries', async () => {
  for (const guard of [undefined, 'off', 'ssrf'] as const) {
    // A rejecting reviewer response is deliberately available: the default Web
    // capability must use static admission without invoking that Model at all.
    const f = await fixture('auto', 'reject', guard);
    try {
      await f.run();
      await f.done();
      expect(f.reviews).toHaveLength(0);
      expect((await f.cards()).interactions).toHaveLength(0);
      expect(
        (await f.store.listExecutions('s')).filter((e) => e.kind === 'model' && e.runId === null),
      ).toHaveLength(0);
      const run = (await f.runtime.getView('s')).runs[0]!;
      expect(
        ((run.configuration as Record<string, unknown>).snapshot as Record<string, unknown>)
          .defaultAutoReview,
      ).toBe('dangerous_shell');
      if (!guard) {
        expect(await f.tool()).toMatchObject({ status: 'succeeded' });
        expect(JSON.stringify((await f.tool())?.result)).toContain('complete approved body');
        expect(f.counts().dns).toBeGreaterThan(0);
        expect(f.counts().sockets).toBeGreaterThan(0);
      } else {
        expect(f.counts().sockets).toBe(0);
        expect((await f.tool())?.status).toBe('failed');
        if (guard === 'off') expect(f.counts().dns).toBe(0);
        else expect((await f.tool())?.result).toMatchObject({ content: 'web_destination_denied' });
      }
      expect(run.status).toBe('completed');
    } finally {
      await f.close();
    }
  }
}, 20000);

for (const mode of ['accept_edits', 'auto', 'full'] as const)
  test.each([
    false,
    true,
  ])(`${mode} denies credential-bearing fetch before DNS (batch: %p)`, async (batch) => {
    const f = await fixture(
      mode,
      'reject',
      undefined,
      true,
      batch,
      batch ? '&token=fixture' : '?token%3Dfixture',
    );
    try {
      await f.run();
      await f.done();
      expect((await f.cards()).interactions).toHaveLength(0);
      expect(f.reviews).toHaveLength(0);
      expect(f.counts()).toEqual({ dns: 0, sockets: 0, normal: 2 });
      expect(await f.tool()).toMatchObject({
        status: 'failed',
        authorization: { dispatched: false },
        result: { details: { reason: 'action_review_private_target', adapterAttempted: false } },
      });
    } finally {
      await f.close();
    }
  }, 15000);

test.each([
  'approve_once',
  'reject',
])('sensitive Auto batch is checked before DNS and keeps redirects inside its reviewed origin: %s', async (decision) => {
  const f = await fixture(
    'auto',
    decision,
    undefined,
    true,
    true,
    '&redirect=1&note=confidential%3Aexample',
  );
  try {
    await f.run();
    await f.done();
    expect(f.reviews).toMatchObject([
      {
        payload: {
          domain: 'web',
          observations: {
            count: 2,
            marked: true,
            targets: [
              { sensitivePath: false, sensitiveQuery: false },
              { sensitivePath: false, sensitiveQuery: true },
            ],
          },
        },
        beforeNetwork: { dns: 0, sockets: 0 },
      },
    ]);
    expect(JSON.stringify(f.reviews)).not.toContain('confidential%3Aexample');
    expect((await f.cards()).interactions).toHaveLength(0);
    const tool = await f.tool();
    expect(tool?.authorization?.dispatched).toBe(decision === 'approve_once');
    if (decision === 'reject') expect(f.counts().sockets).toBe(0);
    else expect(JSON.stringify(tool?.result)).toContain('web_grant_origin_changed');
  } finally {
    await f.close();
  }
}, 15000);

test('default Auto cannot bypass untrusted workspace admission to reach Web DNS or sockets', async () => {
  const f = await fixture('auto', 'approve_once', undefined, false);
  try {
    await f.run();
    await f.done();
    expect(f.reviews).toHaveLength(0);
    expect(f.counts()).toEqual({ dns: 0, sockets: 0, normal: 2 });
    expect((await f.cards()).interactions).toHaveLength(0);
    expect(await f.tool()).toMatchObject({
      status: 'failed',
      authorization: { dispatched: false },
      result: {
        details: {
          code: 'permission_denied',
          reason: 'workspace_untrusted',
          adapterAttempted: false,
          dispatchCommitted: false,
        },
      },
    });
  } finally {
    await f.close();
  }
}, 15000);

test('Full web_fetch skips routine approval while explicit network-off and SSRF guards remain effective', async () => {
  for (const guard of [undefined, 'off', 'ssrf'] as const) {
    const f = await fixture('full', 'approve_once', guard);
    try {
      await f.run();
      await f.done();
      expect(f.reviews).toHaveLength(0);
      expect((await f.cards()).interactions).toHaveLength(0);
      if (!guard) {
        expect(await f.tool()).toMatchObject({ status: 'succeeded' });
        expect(f.counts().sockets).toBeGreaterThan(0);
        expect((await f.runtime.getView('s')).runs[0]!.status).toBe('completed');
      } else {
        expect(f.counts().sockets).toBe(0);
        expect((await f.tool())?.status).toBe('failed');
        if (guard === 'off') expect(f.counts().dns).toBe(0);
        else expect((await f.tool())?.result).toMatchObject({ content: 'web_destination_denied' });
      }
    } finally {
      await f.close();
    }
  }
}, 20000);

test('one approval covers the exact batch and limits sent on the provider wire', async () => {
  const f = await fixture('accept_edits', 'approve_once', undefined, true, true);
  try {
    await f.run();
    const card = await f.pending();
    expect(card.request).toMatchObject({
      definitionId: 'web_fetch',
      input: f.input,
      policy: { mode: 'accept_edits', effects: ['network', 'unknown'] },
    });
    expect(f.counts()).toEqual({ dns: 0, sockets: 0, normal: 1 });
    const schema = f.wireTools.find((t) => t.function?.name === 'web_fetch')?.function?.parameters;
    expect(schema).not.toHaveProperty('oneOf');
    expect(f.wireTools).toContainEqual(
      expect.objectContaining({
        type: 'function',
        function: expect.objectContaining({
          name: 'web_fetch',
          parameters: expect.objectContaining({
            type: 'object',
            properties: expect.objectContaining({
              urls: expect.objectContaining({ type: 'array', minItems: 1, maxItems: 5 }),
            }),
          }),
        }),
      }),
    );
    await f.client.answerInteraction('s', card.id, {
      expectedStoreId: f.expectedStoreId,
      commandId: 'approve-fetch-list',
      expectedRevision: card.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    });
    await f.done();
    const tool = await f.tool();
    expect(tool).toMatchObject({
      status: 'succeeded',
      result: {
        details: {
          executionId: tool!.id,
          pages: [
            { index: 0, outcome: 'succeeded' },
            { index: 1, outcome: 'succeeded' },
          ],
        },
      },
    });
    expect((await f.cards()).interactions).toHaveLength(1);
    expect(f.counts().sockets).toBe(3);
  } finally {
    await f.close();
  }
}, 15000);

for (const allowed of [true, false]) {
  test('Candidate web review preserves redirect and dispatch boundaries ' + allowed, async () => {
    const history = historyReview(allowed);
    const f = await fixture(
      'auto',
      'reject',
      undefined,
      true,
      true,
      '&redirect=1&note=confidential%3Aexample',
      history,
    );
    try {
      await f.run();
      await f.done();
      expect(history.inputs).toMatchObject([
        { domain: 'web', observations: { count: 2, marked: true } },
      ]);
      expect(JSON.stringify(history.inputs)).not.toContain('confidential%3Aexample');
      const tool = await f.tool();
      expect(tool?.authorization?.dispatched).toBe(allowed);
      expect((await f.cards()).interactions).toHaveLength(0);
      if (allowed) expect(JSON.stringify(tool?.result)).toContain('web_grant_origin_changed');
      else expect(f.counts().sockets).toBe(0);
    } finally {
      await f.close();
    }
  }, 15000);
}
