import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRuntime, type RunConfiguration } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { ModelAdapter } from '@kite-ai/ai';
import { createClient } from '@kite-ai/client';
import { startService } from '../../../../apps/service/src';
import { createCodexLocalSource } from '../../../../apps/service/src/codex-auth';
import {
  createDefaultProcessConfiguration,
  createUserConfiguration,
} from '../../../../apps/service/src/configuration';
import { initializeLivePermissionFixture } from '../../../../apps/service/test/fixtures/live-permission-fixture';
import { exerciseFlow } from './git-flow-cases';
import { assertWorktreeLiveStartupHome, newLiveOutputRoot } from './git-worktree-evidence';
import { append, executionDirectory, git, object, save } from './git-worktree-observations';
import { createLiveModelFixture } from './live-model-fixture';

assert(process.env.KITE_RUN_LIVE_GIT_WORKTREE === '1' && process.platform === 'darwin');
const [location, mode, scenario, provider] = process.argv.slice(2);
assert(
  location &&
    (mode === 'auto' || mode === 'accept_edits' || mode === 'full') &&
    [
      'cycle',
      'reads',
      'agents',
      'conflict',
      'external',
      'background',
      'cancel',
      'queue',
      'missing',
      'linked',
      'replaced',
      'deleted',
      'occupancy',
      'inherited',
      'follow',
      'crash',
      'reconcile',
    ].includes(scenario),
);
assert(
  ['cycle', 'reads', 'cancel'].includes(scenario),
  'This historical model scenario requires retired worktree actions; use cycle, reads, or cancel.',
);
const root = newLiveOutputRoot(resolve(location));
const fixtureHome = root + '.home';
if (!provider) {
  newLiveOutputRoot(fixtureHome);
  const child = Bun.spawn(
    [
      process.execPath,
      import.meta.path,
      root,
      mode,
      scenario,
      resolve(createUserConfiguration().path),
    ],
    {
      env: {
        ...process.env,
        HOME: fixtureHome,
        USERPROFILE: fixtureHome,
        CODEX_HOME: dirname(createCodexLocalSource().authPath),
      },
      stdout: 'inherit',
      stderr: 'inherit',
    },
  );
  process.on('SIGINT', () => child.kill('SIGINT'));
  process.exit(await child.exited);
}
assertWorktreeLiveStartupHome(root, provider);
const interruptSwitch = scenario === 'crash' || scenario === 'reconcile';
const recovering = interruptSwitch && process.argv[6] !== 'interrupt';
if (recovering) {
  const processUnderTest = Bun.spawn(
    [process.execPath, import.meta.path, root, mode, scenario, provider, 'interrupt'],
    { stdout: 'inherit', stderr: 'inherit' },
  );
  assert.equal(await processUnderTest.exited, 86);
}
const source = join(root, 'source'),
  control = join(root, 'control'),
  evidence = join(root, 'evidence');
if (!existsSync(fixtureHome)) mkdirSync(fixtureHome, { mode: 0o700 });
assert.equal(realpathSync(fixtureHome), fixtureHome);
for (const dir of [root, source, control, evidence]) {
  if (recovering) assert.equal(realpathSync(dir), dir);
  else mkdirSync(dir, { mode: 0o700 });
}
const profile = selectProfile({ dataRoot: join(root, 'state'), profile: 'live' });
mkdirSync(profile.profilePath, { recursive: true, mode: 0o700 });
const controller = new AbortController();
process.on('SIGINT', () => controller.abort());
const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(1200000)]);
const log = (name: string, detail: unknown) => {
  const event = { time: new Date().toISOString(), name, detail };
  append(join(evidence, 'timeline.ndjson'), event);
  console.log(JSON.stringify(event).slice(0, 500));
};
const built = await Bun.build({
  entrypoints: [
    join(import.meta.dir, '../../../../packages/agent/src/platform/process/shell-supervisor.ts'),
  ],
  target: 'bun',
  outdir: join(root, 'assets'),
  naming: 'shell-supervisor.js',
});
assert(built.success);
if (!recovering) {
  git(source, 'init', '-b', 'main');
  git(source, 'config', 'user.name', 'Synthetic Tester');
  git(source, 'config', 'user.email', 'test@example.invalid');
  for (const file of ['a', 'b', 'conflict', 'user'])
    writeFileSync(join(source, file + '.txt'), file + '-base\n');
  writeFileSync(
    join(source, 'AGENTS.md'),
    'Synthetic repository. Keep user.txt and local.txt untouched. Project marker MAIN.\n',
  );
  git(source, 'add', '.');
  git(source, 'commit', '-m', 'Initialize isolated fixture');
  writeFileSync(join(source, 'user.txt'), 'uncommitted user work\n');
  writeFileSync(join(source, 'local.txt'), 'user scratch\n');
}
const model = 'gpt-6-luna';
async function adapter(phase: string): Promise<ModelAdapter> {
  const live = await createLiveModelFixture({
    model,
    reasoningEffort: phase === 'business' ? 'medium' : 'low',
    userConfigurationPath: provider,
    requestTimeoutMs: 60000,
    signal,
    preserveSdkAttemptErrors: true,
    observe({ event, wire }) {
      if (event === 'http_transport_failed' || event === 'http_headers')
        log(event, [phase, wire.at(-1)?.status, wire.at(-1)?.transportFailure]);
    },
  });
  save(join(evidence, phase + '.json'), live.metadata);
  return {
    describeRequest: live.model.describeRequest?.bind(live.model),
    async *stream(request, context) {
      append(join(evidence, 'requests.ndjson'), { phase, request });
      if (scenario === 'reads')
        assert.notEqual(phase, 'review', 'verified query unexpectedly requested model review');
      log('request', [phase, request.requestId, request.tools.length]);
      for await (const event of live.model.stream(request, context)) {
        append(join(evidence, 'events.ndjson'), { phase, id: request.requestId, event });
        if (event.type === 'tool_call') log('call', event);
        yield event;
      }
    },
  };
}
const business = await adapter('business'),
  review = await adapter('review');
const configurationPath = join(profile.profilePath, 'config.jsonc');
save(configurationPath, {
  modelId: 'live',
  models: [
    {
      id: 'live',
      provider: 'compatible',
      model: 'injected-live',
      baseURL: 'http://127.0.0.1:1/v1',
    },
  ],
  tools: [
    'git.worktree',
    'shell.execute',
    'shell.launch',
    'shell.read',
    'shell.wait',
    'shell.stop',
    'files.read',
    'files.edit',
    'files.write',
    'task.spawn',
    'task.list',
    'task.message',
    'task.follow_up',
  ].map((id) => ({ id })),
});
async function boot(first: boolean) {
  const host = createDefaultProcessConfiguration({
    profile,
    userConfigurationPath: configurationPath,
    localCodex: false,
    credentialBackend: createTemporaryCredentialBackend(),
    shell: {
      platform: 'darwin',
      configurationId: 'owned-worktree-live',
      env: { PATH: '/usr/bin:/bin', HOME: fixtureHome },
      supervisorPath: built.outputs[0]!.path,
      bunExecutable: process.execPath,
      shellExecutable: '/bin/sh',
      host: {
        controlBase: control,
        // The canonical private temp is under dataRoot/.coordination. Do not
        // mask it: the native worker must canonicalize its own TMPDIR before
        // it can safely rule out temporary targets. Keep this fixture's
        // sensitive profile, supervisor control and evidence unreadable.
        protectedRoots: [profile.profilePath, control, evidence],
        readonlyAssets: [join(root, 'assets')],
        runtimeReadOnlyRoots: [dirname(process.execPath)],
      },
    },
  });
  const store = await openSqliteStore(profile);
  if (interruptSwitch && first) {
    const prepare = store.prepareSessionExecutionRoot.bind(store);
    store.prepareSessionExecutionRoot = async (input) => {
      const prepared = await prepare(input);
      log('interrupt-after-prepare', prepared);
      process.exit(86);
    };
  }
  const locks = createWorkspaceSerialLocks(profile);
  host.bindWorkspaceSerialLocks?.(locks);
  const instrument = (binding: RunConfiguration, _actor: string) => ({
    ...binding,
    model: business,
    ...(binding.authorizationCheck
      ? { authorizationCheck: { ...binding.authorizationCheck, model: review } }
      : {}),
  });
  const runtime = createRuntime({
    ...host,
    permissions: host.permissions!,
    store,
    artifacts: createArtifactStore({ profile, store }),
    workspaceSerialLocks: locks,
    modelConcurrency: 2,
    processConcurrency: 2,
    maxConcurrentSubagents: 3,
    resolveRunConfiguration: async (input) =>
      instrument(await host.resolveRunConfiguration!(input), 'root'),
    resolveChildRunConfiguration: async (input) =>
      instrument(await host.resolveChildRunConfiguration!(input), 'child'),
  });
  const permissions = host.permissionManagement!(runtime);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const service = await startService({
    runtime,
    permissionManagement: permissions,
    subjectId: 'owner',
    buildId: 'owned-git-worktree-live',
    profile: {
      dataRoot: profile.dataRoot,
      name: profile.profile,
      accessKey: profile.profileAccessKey,
    },
    beforeResourceClose: () => locks!.close(),
  });

  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    bootstrap: service.bootstrap,
    expected: {
      profile: service.bootstrap.profile,
      apiMajor: 1,
      requiredCapabilities: ['commands', 'interactions', 'sessions'],
    },
  });
  await client.connect();
  if (first) {
    await client.createWorkspace({
      expectedStoreId,
      id: 'w',
      rootUri: pathToFileURL(source).href,
      name: 'Synthetic',
      projectCommandId: 'add-project',
    });
    await client.createSession({
      expectedStoreId,
      commandId: 'create-session',
      sessionId: 's',
      workspaceId: 'w',
      title: 'Owned Git worktree live',
    });
    await initializeLivePermissionFixture({
      runtime,
      profile,
      expectedStoreId,
      subjectId: 'owner',
      sessionId: 's',
      workspaceId: 'w',
      mode,
    });
  }
  return { client, store, service, runtime, expectedStoreId };
}

let state = await boot(!recovering);
let sequence = recovering ? 2 : 0;
let sessionId = 's';
async function registerLinked(path: string) {
  const { client, expectedStoreId } = state;
  await client.createWorkspace({
    expectedStoreId,
    id: 'linked',
    rootUri: pathToFileURL(path).href,
    name: 'Linked checkout',
    projectCommandId: 'link-project',
  });
  await client.createSession({
    expectedStoreId,
    commandId: 'link-session',
    sessionId: 'direct',
    workspaceId: 'linked',
    title: 'Direct checkout',
  });
  sessionId = 'direct';
}

async function restart() {
  await state.service.close();
  state = await boot(false);
  log('reopen', await state.runtime.getSessionExecutionRoot({ sessionId: 's' }));
}
async function turn(
  assignment: string,
  commands: string[] = [],
  opts: { expectedFailure?: boolean; queue?: string; stop?: boolean } = {},
) {
  const { store, client, expectedStoreId, runtime } = state;
  const id = 'turn-' + ++sequence;
  const prompt =
    'Owned disposable local repository. Use git_worktree for worktrees and exec_command for listed shell commands exactly as written with workspace_write and no network. Perform these steps sequentially. A worktree create/exit must be alone in its response. Do not alter user.txt or local.txt, do not force, escalate, access unrelated paths, retry or use a fallback. Stop and report on failure. ' +
    assignment;
  log(id, prompt);
  const seen = new Set<string>();
  await client.startRun(sessionId, {
    expectedStoreId,
    commandId: id,
    kind: 'run.start',
    content: prompt,
  });
  let after = (await store.getMetadata()).lastChangeCursor;
  for (;;) {
    signal.throwIfAborted();
    const page = await runtime.getChanges({ after, limit: 200 });
    for (const event of page.events) append(join(evidence, 'changes.ndjson'), event);
    if (page.events.length) after = page.events.at(-1)!.cursor;
    const directory = await executionDirectory(store, expectedStoreId, sessionId);
    const rows = directory.executions.filter((e) => e.rootWorkCommandId === id);
    for (const e of rows) {
      const key = e.id + e.status;
      if (seen.has(key)) continue;
      seen.add(key);
      log(e.definitionId, [
        e.sessionId,
        e.status,
        e.kind === 'tool' ? e.input : null,
        String(object(e.result).content ?? '').slice(0, 270),
      ]);
    }
    for (const session of directory.sessions) {
      const pending = await client.listInteractions(session, {
        storeId: expectedStoreId,
        state: 'pending',
        origin: 'all',
      });
      for (const card of pending.interactions) {
        if (seen.has(card.id)) continue;
        seen.add(card.id);
        const e = await store.getExecution(card.executionId);
        assert(
          e &&
            e.originStoreId === expectedStoreId &&
            e.definitionId === card.definitionId &&
            e.status === 'planned' &&
            card.kind === 'approval',
        );
        const i = object(e.input);
        save(join(evidence, 'card-' + card.id + '.json'), { card, e });
        log('approval', [e.definitionId, i]);
        if (scenario === 'reads' && e.definitionId.startsWith('shell.'))
          throw Error('verified query requested approval');
        if (e.definitionId === 'git.worktree') {
          const path = String(i.path ?? '');
          assert(
            (i.action === 'create' && !path && /^codex\/[a-z0-9-]+$/.test(String(i.newBranch))) ||
              (['remove', 'use'].includes(String(i.action)) &&
                dirname(path) === join(fixtureHome, '.kite-code', 'worktrees') &&
                /\/worktree-[0-9a-f]{64}$/.test(path)) ||
              i.action === 'exit',
          );
        } else if (e.definitionId === 'shell.command' || e.definitionId === 'shell.execute') {
          assert(
            commands.includes(String(i.command)) &&
              !i.workdir &&
              i.network !== 'internet' &&
              i.filesystem !== 'full_access',
            'unlisted-command',
          );
        } else throw Error('unexpected-approval-' + e.definitionId);
        if (opts.queue && !seen.has('queued')) {
          const ref = object((await store.getCommand(id))?.receipt).runId;
          assert(typeof ref === 'string');
          const parent = await store.getRun(ref);
          assert(parent?.isActive);
          await client.followUp('s', {
            expectedStoreId,
            commandId: 'next',
            kind: 'input.follow_up',
            afterRunId: ref,
            contextSelectionId: parent.contextSelectionId,
            content:
              'Only switch this session using git_worktree use at ' +
              JSON.stringify(opts.queue) +
              '. No other operations.',
          });
          seen.add('queued');
          await Bun.sleep(400);
          assert.equal(
            fileURLToPath(
              (await runtime.getSessionExecutionRoot({ sessionId: 's' })).effectiveRootUri,
            ),
            source,
          );
          assert(existsSync(String(i.path)));
          log('queued-before-approval', opts.queue);
        }
        await client.answerInteraction(card.presentationSessionId, card.id, {
          expectedStoreId,
          commandId: 'approve-' + card.id,
          expectedRevision: card.revision,
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
      }
    }
    const command = await store.getCommand(id);
    if (command && ['failed', 'rejected', 'outcome_unknown'].includes(command.status))
      throw Error(JSON.stringify(command.receipt));
    const runId = object(command?.receipt).runId;
    const run = typeof runId === 'string' ? await store.getRun(runId) : null;
    if (opts.stop && run?.isActive && !seen.has('stop') && existsSync(join(source, 'started'))) {
      seen.add('stop');
      log('cancel', run.id);
      await client.cancelRun('s', {
        expectedStoreId,
        commandId: 'stop-' + id,
        kind: 'run.cancel',
        runId: run.id,
      });
    }
    if (run && !run.isActive && (!runtime.getLifecycleState().busy || scenario === 'background')) {
      const binding = await runtime.getSessionExecutionRoot({ sessionId });
      if (opts.queue) {
        assert(seen.has('queued'));
        const ref = object((await store.getCommand('next'))?.receipt).runId;
        if (typeof ref !== 'string' || (await store.getRun(ref))?.isActive) {
          await Bun.sleep(150);
          continue;
        }
        assert.equal((await store.getRun(ref))?.status, 'completed');
        assert.equal(fileURLToPath(binding.effectiveRootUri), opts.queue);
      }
      save(join(evidence, id + '.json'), { prompt, rows, binding, status: run.status });
      log('settled', [id, run.status, binding.epoch, binding.effectiveRootUri]);
      assert.equal(readFileSync(join(source, 'user.txt'), 'utf8'), 'uncommitted user work\n');
      assert.equal(readFileSync(join(source, 'local.txt'), 'utf8'), 'user scratch\n');
      if (!opts.expectedFailure) {
        assert.equal(run.status, 'completed');
        for (const e of rows) {
          if (
            e.kind === 'model' &&
            e.status === 'failed' &&
            String(object(e.result).code).startsWith('MODEL_ATTEMPT_RETRYABLE_FAILURE:')
          ) {
            assert(
              rows.some(
                (next) =>
                  next.kind === 'model' &&
                  next.sessionId === e.sessionId &&
                  next.status === 'succeeded' &&
                  next.runId === e.runId &&
                  next.stepId.split(':refresh:')[0] === e.stepId.split(':refresh:')[0],
              ),
            );
            continue;
          }
          assert(!['failed', 'outcome_unknown'].includes(e.status), id + ' failed');
        }
      }
      return {
        rows,
        status: run.status,
        cwd: fileURLToPath(binding.effectiveRootUri),
        epoch: binding.epoch,
      };
    }
    await Bun.sleep(125);
  }
}
try {
  if (recovering && scenario === 'crash') {
    const original = object((await state.store.getCommand('turn-2'))?.receipt).runId;
    assert(typeof original === 'string');
    if ((await state.store.getRun(original))?.isActive) {
      await state.client.recoverSession('s', {
        kind: 'session.recover',
        expectedStoreId: state.expectedStoreId,
        commandId: 'interrupt-original',
        decision: 'interrupt',
      });
    }
    assert.equal((await state.store.getRun(original))?.isActive, false);
    const selected = await state.runtime.getSessionExecutionRoot({ sessionId: 's' });
    log('recovered', [(await state.store.getRun(original))?.status, selected]);
    assert.equal(fileURLToPath(selected.effectiveRootUri), source);
    assert.equal(selected.epoch, '0');
  }
  await exerciseFlow({
    turn,
    restart,
    registerLinked,
    selectOriginal: () => {
      sessionId = 's';
    },
    source,
    scenario: recovering ? 'resume' : interruptSwitch ? 'crash' : scenario,
    log,
  });
  log('complete', scenario);
} finally {
  await state.service.close();
}
export type Flow = {
  turn: typeof turn;
  restart: typeof restart;
  registerLinked: typeof registerLinked;
  selectOriginal: () => void;
  source: string;
  scenario: string;
  log: typeof log;
};
