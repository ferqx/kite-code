import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectProfile } from '@kite-ai/agent/profile';
import { launchPairedService } from '@kite-ai/service/paired';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { ownedUserConfiguration } from '../../../service/test/fixtures/user-configuration-fixture';
import { ptyDeadline, spawnTuiPTY, type TuiPTY, terminateTuiTree } from '../fixtures/tui-pty';

const repository = resolve(import.meta.dir, '../../../..');

async function runActiveInputFlow(modelsUnavailable: boolean) {
  const root = temporaryDirectory('kite-tui-active-input-');
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  const user = ownedUserConfiguration(join(root, 'home'));
  const executable = realpathSync(process.execPath);
  const entrypoint = join(root, 'service.mjs');
  writeFileSync(
    entrypoint,
    `import ${JSON.stringify(new URL('../fixtures/tui-active-input-service.ts', import.meta.url).href)};`,
  );
  const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  const artifact = {
    executable,
    executableSha256: hash(executable),
    entrypoint,
    entrypointSha256: hash(entrypoint),
    buildId: 'owned-active-input',
    apiMajor: 1,
  };
  const wire = join(root, 'wire.jsonl');
  const serviceEvents = join(root, 'service.jsonl');
  const servicePid = join(root, 'service.pid');
  const observations = join(root, 'observations.jsonl');
  const failModels = join(root, 'fail-models');
  const failedModelReads = join(root, 'failed-model-reads.jsonl');
  const readRows = <T>(path: string): T[] =>
    existsSync(path)
      ? readFileSync(path, 'utf8')
          .split('\n')
          .slice(0, -1)
          .map((line) => JSON.parse(line))
      : [];
  const posts = () =>
    readRows<{
      path: string;
      kind?: string;
      content?: string;
      targetRunId?: string;
      targetCommandId?: string;
      afterRunId?: string;
      commandId?: string;
      modelId?: string;
    }>(wire);
  const events = () =>
    readRows<{
      user?: string;
      results?: string[];
      job?: string;
      cancel?: string;
      effect?: string;
    }>(serviceEvents);
  const savedIntents = () => {
    const journal = join(profile.profilePath, 'ui/caller-intents.json');
    return existsSync(journal)
      ? (JSON.parse(readFileSync(journal, 'utf8')).records as {
          phase: string;
          intent: { request: { commandId: string } };
        }[])
      : [];
  };
  let pty: TuiPTY | undefined;
  let store: Database | undefined;
  let priorRunId: string | undefined;
  const activeRun = () =>
    store!
      .query<{ id: string; status: string; cancelRequestedAt: number | null }, []>(
        "SELECT id,status,cancel_requested_at AS cancelRequestedAt FROM run WHERE session_id='s' AND is_active=1",
      )
      .get();
  const until = async <T>(
    label: string,
    observe: () => T | Promise<T>,
  ): Promise<NonNullable<T>> => {
    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline && !pty?.ended) {
      const observation = await observe();
      if (observation) return observation;
      await Bun.sleep(15);
    }
    throw Error(
      `Waiting for ${label}\n${pty?.viewport()}\n${JSON.stringify(posts())}\n${JSON.stringify(events())}\n${JSON.stringify(savedIntents().map(({ phase, intent }) => ({ phase, id: intent.request.commandId })))}\n${JSON.stringify(readRows(observations).slice(-4))}`,
    );
  };
  const screen = (label: string) =>
    until(label, async () => (await pty!.projection()).text.includes(label));
  const type = async (text: string, expectedRun?: { id: string; status: string } | null) => {
    await pty!.key(text);
    await screen(text);
    if (expectedRun !== undefined) {
      await until('observed input target ready', () => {
        const latest = readRows<{ stale: boolean; run?: { id: string; status: string } }>(
          observations,
        ).at(-1);
        return (
          latest &&
          !latest.stale &&
          latest.run?.id === expectedRun?.id &&
          latest.run?.status === expectedRun?.status
        );
      });
    }
    await pty!.key('\r');
  };
  const observedPost = (content: string) =>
    until(content, () => posts().find((request) => request.content === content));
  try {
    writeFileSync(
      join(root, 'user.jsonc'),
      JSON.stringify({
        providers: {
          local: {
            type: 'openai-compatible',
            baseURL: 'http://127.0.0.1:1/v1',
            models: { 'Fixture model': {} },
          },
        },
        ui: { language: 'en-US' },
      }),
      { mode: 0o600 },
    );
    writeFileSync(user.path, JSON.stringify({ ui: { language: 'en-US' } }), { mode: 0o600 });
    const seed = await launchPairedService({
      ...artifact,
      profile,
      spawnChild: user.spawnChild,
      instanceId: 'active-input-setup',
      requiredCapabilities: ['commands', 'permission_controls'],
    });
    try {
      const expectedStoreId = seed.bootstrap.storeId!;
      await seed.client.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'Original workspace',
        rootUri: pathToFileURL(workspace).href,
      });
      const trust = await seed.client.getWorkspaceTrust('w', { storeId: expectedStoreId });
      await seed.client.setWorkspaceTrust('w', {
        expectedStoreId,
        commandId: 'trust',
        ifRevision: trust.revision,
        trusted: true,
        canonicalIdentity: trust.canonicalIdentity,
        externalReadScopeDigest: trust.externalReadScopeDigest,
      });
      await seed.client.createSession({
        expectedStoreId,
        sessionId: 's',
        commandId: 'create',
        workspaceId: 'w',
        title: 'Original session',
      });
      if (modelsUnavailable) {
        const models = await seed.client.getModelSettings('user', { storeId: expectedStoreId });
        await seed.client.startRun('s', {
          kind: 'run.start',
          expectedStoreId,
          commandId: 'existing-model',
          modelId: models.models.find((model) => model.enabled && model.configured)!.id,
          content: 'Use the existing session model',
        });
        const completed = await until('existing Run completed', async () =>
          (await seed.client.getView('s')).runs.find((run) => run.status === 'completed'),
        );
        priorRunId = completed.id;
      }
    } finally {
      await seed.close();
    }
    store = new Database(profile.databasePath, { readonly: true, strict: true });
    const runner = join(root, 'run-tui.ts');
    writeFileSync(
      runner,
      `
      import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
      import { runTUIHost } from ${JSON.stringify(pathToFileURL(join(repository, 'apps/cli/host/tui.tsx')).href)};
      import { TuiController } from ${JSON.stringify(pathToFileURL(join(repository, 'packages/ui/src/tui/controller/core.ts')).href)};
      // Screen output can lead admission reads. Observe their existing published
      // target to control the timing of a single real Enter for each input.
      const publish = TuiController.prototype.publish;
      let prior;
      TuiController.prototype.publish = function(patch) {
        publish.call(this, patch);
        const { snapshot, stale } = this.state;
        if (snapshot?.view.session.id !== 's') return;
        const run = snapshot.view.runs.find(({ isActive }) => isActive);
        const value = JSON.stringify({ stale, sessionModelId: this.state.sessionModelId, run: run && { id: run.id, status: run.status } });
        if (value !== prior) appendFileSync(${JSON.stringify(observations)}, value + '\\n');
        prior = value;
      };
      const actual = globalThis.fetch;
      globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
        const path = new URL(String(args[0])).pathname;
        if (args[1]?.method === 'POST') {
          const { kind, content, targetRunId, targetCommandId, afterRunId, commandId, modelId } = JSON.parse(String(args[1]?.body));
          appendFileSync(${JSON.stringify(wire)}, JSON.stringify({ path, kind, content, targetRunId, targetCommandId, afterRunId, commandId, modelId }) + '\\n');
        } else if (path === '/v1/config/user/models' && existsSync(${JSON.stringify(failModels)})) {
          appendFileSync(${JSON.stringify(failedModelReads)}, JSON.stringify({ path, status: 503 }) + '\\n');
          return Response.json({
            code: 'service_unavailable', message: 'fixture model settings unavailable', scope: 'request',
            requestId: 'model-settings-get', retryable: true,
          }, { status: 503 });
        }
        return actual(...args);
      }, { preconnect: actual.preconnect });
      process.exitCode = await runTUIHost({
        dataRoot: ${JSON.stringify(profile.dataRoot)}, profile: 'owned', thread: 's',
        cwd: ${JSON.stringify(workspace)}, artifact: ${JSON.stringify(artifact)},
        onLaunched: ({ pid }) => writeFileSync(${JSON.stringify(servicePid)}, String(pid), { mode: 0o600 }),
      });
    `,
    );
    pty = spawnTuiPTY({
      cmd: [executable, '--no-install', runner],
      cwd: workspace,
      env: user.homeEnvironment,
    });
    if (!priorRunId) {
      await screen('Choose an existing model or configure a provider');
      await screen('Fixture model');
      await pty.key('\r');
    }
    await until('ordinary composer after onboarding', () => /^❯\s*$/m.test(pty!.viewport()));
    await type('Original live task', null);
    await screen('Original model stream is active');
    const original = await until('running original model', activeRun);
    expect(original.status).toBe('running');
    if (modelsUnavailable) {
      expect(
        readRows<{ sessionModelId?: string }>(observations).at(-1)?.sessionModelId,
      ).toBeUndefined();
      writeFileSync(failModels, 'fail model settings GET only');
    }
    await type('Guidance during model', original);
    const duringModel = await until(
      'original steer or draft retained after settings GET',
      async () => {
        const post = posts().find(({ content }) => content === 'Guidance during model');
        if (post) return post;
        const frame = (await pty!.projection()).text;
        return frame.includes('fixture model settings unavailable') ? { failed: frame } : undefined;
      },
    );
    expect(duringModel).toMatchObject({ kind: 'input.steer', targetRunId: original.id });
    if ('failed' in duringModel) throw Error(duringModel.failed);
    if (modelsUnavailable) {
      expect(duringModel.modelId).toBeUndefined();
      expect(readRows(failedModelReads)).toContainEqual({
        path: '/v1/config/user/models',
        status: 503,
      });
    }
    writeFileSync(join(root, 'release-model'), 'go');
    await until('receipt for guidance during model', () =>
      savedIntents().some(
        ({ phase, intent }) =>
          intent.request.commandId === duringModel.commandId &&
          ['accepted', 'applied'].includes(phase),
      ),
    );

    await until('original tool job', () => events().some(({ job }) => job === 'tool'));
    if (modelsUnavailable) unlinkSync(failModels);
    await screen('fixture.hold');
    const duringToolRun = await until('original Run while tool waits', activeRun);
    await until('held Job running', () =>
      store!
        .query("SELECT id FROM execution WHERE adapter_id='fixture.hold.job' AND state='running'")
        .get(),
    );
    await type('Guidance during tool', duringToolRun);
    const duringTool = await observedPost('Guidance during tool');
    expect(events().some(({ user }) => user === 'Guidance during tool')).toBe(false);
    writeFileSync(join(root, 'release-tool'), 'go');

    await screen('Command or private draft');
    const approvalRun = await until('original Run waiting approval', activeRun);
    expect(approvalRun.status).toBe('waiting_interaction');
    const beforePrivateDraft = posts();
    await type('Keep this approval draft private');
    await screen('Command or private draft');
    expect(posts()).toEqual(beforePrivateDraft);
    await pty.key('\x1b');
    await until('original approval answer', () =>
      posts().some(({ path }) => path.endsWith('/answer')),
    );
    await until('original reply completed', () => !activeRun());
    expect(events().some(({ effect }) => effect !== undefined)).toBe(false);
    expect(events().some(({ user }) => user === 'Keep this approval draft private')).toBe(false);

    await type('Original cancellable task', null);
    const cancellable = await observedPost('Original cancellable task');
    await until('original cancellable job', () => events().some(({ job }) => job === 'cancel'));
    const stopping = await until('original cancellable Run', activeRun);
    await pty.key('\x03');
    await until(
      'cancellation requested on the original Run',
      () => activeRun()?.cancelRequestedAt != null,
    );
    await type('Queued after stop', { id: stopping.id, status: 'cancelling' });
    const queued = await observedPost('Queued after stop');
    await until(
      'successor admitted while the original still cancels',
      () =>
        store!
          .query<{ status: string }, [string]>('SELECT status FROM command WHERE id=?')
          .get(queued.commandId!)?.status === 'accepted',
    );
    expect(activeRun()).toMatchObject({ id: stopping.id, cancelRequestedAt: expect.any(Number) });
    expect(events().some(({ user }) => user === 'Queued after stop')).toBe(false);
    writeFileSync(join(root, 'release-cancel'), 'go');
    await screen('Successor completed');
    await until('successor Run terminal', () => !activeRun());
    await type('/exit');
    const [exit] = await ptyDeadline(
      Promise.all([pty.host.exited, pty.eof]),
      8000,
      'owned TUI exits',
    );
    expect(exit).toBe(0);

    expect({ duringModel, duringTool, duringToolRun, approvalRun, queued }).toMatchObject({
      duringModel: { kind: 'input.steer', targetRunId: original.id },
      duringTool: { kind: 'input.steer', targetRunId: original.id },
      duringToolRun: { id: original.id },
      approvalRun: { id: original.id },
      queued: { kind: 'input.follow_up', afterRunId: stopping.id },
    });
    expect(posts().filter(({ kind }) => kind === 'run.start')).toHaveLength(2);
    expect(posts().filter(({ kind }) => kind === 'input.steer')).toHaveLength(2);
    expect(posts().filter(({ kind }) => kind === 'input.follow_up')).toHaveLength(1);
    expect(posts().filter(({ kind }) => kind === 'command.cancel')).toEqual([
      expect.objectContaining({ targetCommandId: cancellable.commandId }),
    ]);
    expect(posts().filter(({ path }) => path.endsWith('/answer'))).toHaveLength(1);
    expect(posts().some(({ content }) => content === 'Keep this approval draft private')).toBe(
      false,
    );
    expect(events().filter(({ job }) => job === 'tool')).toHaveLength(1);
    expect(events().filter(({ cancel }) => cancel !== undefined)).toEqual([{ cancel: 'cancel' }]);
    expect(
      events().some(
        ({ user, results }) => user === 'Guidance during tool' && results?.includes('hold-tool'),
      ),
    ).toBe(true);
    expect(
      store.query("SELECT id,status FROM run WHERE session_id='s' ORDER BY rowid").all(),
    ).toEqual([
      ...(priorRunId ? [{ id: priorRunId, status: 'completed' }] : []),
      { id: original.id, status: 'completed' },
      { id: stopping.id, status: 'cancelled' },
      { id: expect.any(String), status: 'completed' },
    ]);
    const guidance = store.query<{ run_id: string; kind: string }, [string]>(`SELECT m.run_id,c.kind
      FROM command c JOIN message m ON m.id=json_extract(c.receipt_json,'$.messageId')
      WHERE c.id=?`);
    expect(guidance.get(duringModel.commandId!)).toEqual({
      run_id: original.id,
      kind: 'input.steer',
    });
    expect(guidance.get(duringTool.commandId!)).toEqual({
      run_id: original.id,
      kind: 'input.steer',
    });
  } finally {
    if (pty && !pty.ended)
      await terminateTuiTree(pty, {
        exitTimeoutMs: 4000,
        ...(existsSync(servicePid)
          ? { servicePid: Number(readFileSync(servicePid, 'utf8')), requireServiceAlive: false }
          : {}),
      });
    pty?.close();
    store?.close();
    removeTemporaryDirectory(root);
  }
}

test(
  '80x24 TUI steers the original active Run, keeps approval drafts private and queues after cancellation',
  () => runActiveInputFlow(false),
  60_000,
);
test(
  '80x24 TUI steers the original active Run when model settings fail independently',
  () => runActiveInputFlow(true),
  60_000,
);
