import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { fixtureReviewRequest } from '../../../../tests/fixtures/authorization-review-request';
import { persistentWorktreeDirectory } from '../../../../tests/fixtures/worktree-filesystem';
import { startService } from '../../src';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { createPermissionManagement } from '../../src/permission-management';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';
import { localModelConfiguration } from '../fixtures/user-configuration-fixture';

// The seed stops at the real Store dispatch edge after a Model has sealed the
// workspace read in epoch one, before native Files has read any content.
async function openFixture(root: string, source: string, pause: boolean | 'write') {
  const profile = selectProfile({ dataRoot: join(root, 'profiles'), profile: 'test' });
  const store = await openSqliteStore(profile);
  const storeId = (await store.getMetadata()).storeId;
  const observed = new Proxy(store, {
    get(target, property) {
      if (!pause || property !== 'markDispatching') return Reflect.get(target, property);
      return async (input: Parameters<typeof store.markDispatching>[0]) => {
        const execution = await store.getExecution(input.executionId);
        if (
          execution?.kind === 'tool' &&
          execution.definitionId === (pause === 'write' ? 'files.write' : 'files.read')
        ) {
          const decision = execution.decisionSource as {
            modelExecutionId: string;
            executionRoot: { epoch: string };
          };
          if (execution.status !== 'planned' || decision.executionRoot.epoch !== '1')
            throw Error('worktree_read_recovery_boundary_invalid');
          console.log(
            JSON.stringify({
              storeId,
              runId: execution.runId,
              targetId: execution.id,
              modelId: decision.modelExecutionId,
            }),
          );
          await new Promise<void>(() => {});
        }
        return store.markDispatching(input);
      };
    },
  });
  const host = createDefaultProcessConfiguration({
    profile,
    userConfigurationPath: join(profile.profilePath, 'config.jsonc'),
    localCodex: false,
    credentialBackend: createTemporaryCredentialBackend(),
    shell: {
      platform: 'darwin',
      configurationId: 'worktree-read-recovery',
      env: { PATH: '/usr/bin:/bin', HOME: source },
      supervisorPath: join(root, 'assets', 'shell-supervisor.js'),
      bunExecutable: process.execPath,
      shellExecutable: '/bin/sh',
      host: {
        controlBase: join(root, 'control'),
      },
    },
  });
  const artifacts = createArtifactStore({ profile, store });
  const locks = createWorkspaceSerialLocks(profile);
  host.bindWorkspaceSerialLocks?.(locks);
  const runtime = createRuntime({
    ...host,
    store: observed,
    artifacts,
    workspaceSerialLocks: locks,
    permissions: host.permissions!,
  });
  host.permissionManagement?.(runtime);
  return {
    profile,
    store,
    storeId,
    runtime,
    async close() {
      await runtime.close();
      await locks.close();
      await artifacts.close();
      await store.close();
    },
  };
}

async function seed(root: string, source: string, legacy: boolean, prior: boolean) {
  const f = await openFixture(root, source, prior ? 'write' : true);
  await f.runtime.createWorkspace({
    expectedStoreId: f.storeId,
    id: 'w',
    name: 'Owned recovery workspace',
    rootUri: pathToFileURL(source).href,
  });
  await f.runtime.createSession({
    expectedStoreId: f.storeId,
    sessionId: 's',
    commandId: 'create',
    workspaceId: 'w',
    subjectId: 'owner',
    title: 'Worktree read recovery',
  });
  if (legacy) {
    const { Database } = await import('bun:sqlite');
    const db = new Database(f.profile.databasePath);
    try {
      db.run('INSERT INTO session_project_instructions(session_id,sources_json) VALUES(?,?)', [
        's',
        JSON.stringify([
          {
            kind: 'project_instruction',
            role: 'system',
            scope: source,
            id: 'project:w:AGENTS.md',
            digest: 'legacy',
            content: 'RECOVERY_SOURCE_PROJECT_MARKER',
          },
        ]),
      ]);
    } finally {
      db.close();
    }
  }
  await initializeLivePermissionFixture({
    runtime: f.runtime,
    profile: f.profile,
    expectedStoreId: f.storeId,
    sessionId: 's',
    workspaceId: 'w',
    subjectId: 'owner',
    mode: 'auto',
    trusted: true,
  });
  await f.runtime.submitCommand({
    expectedStoreId: f.storeId,
    sessionId: 's',
    commandId: 'work',
    subjectId: 'owner',
    request: {
      kind: 'run.start',
      modelId: routeId('fixed', 'fixed'),
      content:
        'Create and enter a worktree, inspect it, then exit and inspect the original workspace.',
    },
  });
  await new Promise<void>(() => {});
}

async function firstLine(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  let text = '';
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) throw Error('worktree_read_recovery_child_exited');
      text += new TextDecoder().decode(next.value);
      if (text.includes('\n')) return text.split('\n')[0]!;
    }
  } finally {
    reader.releaseLock();
  }
}

function git(cwd: string, ...args: string[]) {
  const result = Bun.spawnSync(['/usr/bin/git', ...args], {
    cwd,
    env: {
      PATH: '/usr/bin:/bin',
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (result.exitCode) throw Error(result.stderr.toString());
}

const native = process.platform === 'darwin' ? test : test.skip;
function checkoutCases(
  name: string,
  run: (legacy: boolean, prior: boolean) => Promise<void>,
  timeout: number,
) {
  for (const mode of ['system', 'scoped', 'prior-scoped'])
    native(name + ' ' + mode, () => run(mode === 'system', mode === 'prior-scoped'), timeout);
}

checkoutCases(
  'cold HTTP resume preserves the original Files call and can read the old checkout after exit',
  async (legacy, prior) => {
    const repo = persistentWorktreeDirectory('read-recovery-');
    const source = join(repo, 'source'),
      target = join(repo, 'target');
    mkdirSync(source);
    git(source, 'init', '-b', 'main');
    writeFileSync(join(source, 'AGENTS.md'), 'RECOVERY_SOURCE_PROJECT_MARKER\n');
    writeFileSync(join(source, 'where.txt'), 'RECOVERY_SOURCE_FILE\n');
    git(source, 'add', '.');
    git(
      source,
      '-c',
      'user.name=Recovery fixture',
      '-c',
      'user.email=recovery@example.invalid',
      'commit',
      '-m',
      'fixture',
    );
    git(source, 'switch', '-c', 'recovery-target');
    mkdirSync(join(source, 'nested'));
    writeFileSync(join(source, 'nested/AGENTS.md'), 'NESTED_RECOVERY_RULE');
    writeFileSync(join(source, 'nested/where.txt'), 'RECOVERY_TARGET_FILE');
    writeFileSync(
      join(source, 'AGENTS.md'),
      'RECOVERY_TARGET_PROJECT_MARKER\n' + (prior ? '&'.repeat(70000) : ''),
    );
    writeFileSync(join(source, 'where.txt'), 'RECOVERY_TARGET_FILE\n');
    git(source, 'add', '.');
    git(
      source,
      '-c',
      'user.name=Recovery fixture',
      '-c',
      'user.email=recovery@example.invalid',
      'commit',
      '-m',
      'target fixture',
    );
    git(source, 'switch', 'main');
    expect(existsSync(target)).toBe(false);
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-root-resume-')));
    const profile = selectProfile({ dataRoot: join(root, 'profiles'), profile: 'test' });
    mkdirSync(profile.profilePath, { recursive: true, mode: 0o700 });
    mkdirSync(join(root, 'control'), { mode: 0o700 });
    const supervisor = await Bun.build({
      entrypoints: [
        fileURLToPath(
          new URL(
            '../../../../packages/agent/src/platform/process/shell-supervisor.ts',
            import.meta.url,
          ),
        ),
      ],
      outdir: join(root, 'assets'),
      naming: 'shell-supervisor.js',
      target: 'bun',
    });
    expect(supervisor.success).toBe(true);
    const requests: { messages: { role: string; content: unknown }[] }[] = [];
    const calls = [
      [
        'git_worktree',
        {
          action: 'create',
          path: target,
          base_ref: 'recovery-target',
          filesystem: 'full_access',
        },
      ],
      ['read_file', { path: 'nested/where.txt' }],
      [
        'write_file',
        { path: join(target, 'native-write.txt'), content: 'RECOVERY_UNCOMMITTED_ONLY' },
      ],
      ['git_worktree', { action: 'exit' }],
      ['read_file', { path: 'where.txt' }],
      ['read_file', { path: join(target, 'native-write.txt') }],
    ] as const;
    const reviews: unknown[] = [];
    let searched = false;
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as {
          tools?: { function: { name: string } }[];
          messages: { role: string; content: unknown }[];
        };
        const reviewing = fixtureReviewRequest(body.messages.at(-1)?.content);
        if (reviewing) reviews.push(reviewing);
        const discover =
          !reviewing &&
          !searched &&
          !requests.length &&
          body.tools?.some((t) => t.function.name === 'search_tools') &&
          !body.tools.some((t) => t.function.name === 'git_worktree');
        if (discover) searched = true;
        const call = reviewing
          ? undefined
          : discover
            ? ['search_tools', { name: 'git_worktree' }]
            : calls[requests.push(body) - 1];
        // The checkout uses Auto. Require a fresh human decision for the external
        // path after exit, before returning the original final read call.
        if (call === calls[5]) {
          const controls = createPermissionManagement({ runtime: f!.runtime, profile });
          const identity = { expectedStoreId: f!.storeId, sessionId: 's', subjectId: 'owner' };
          const current = await controls.readMode(identity);
          expect(current.mode).toBe('auto');
          const changed = await controls.setMode({
            ...identity,
            commandId: 'confirm-external-read',
            mode: 'accept_edits',
            makeDefault: false,
            ifRevision: current.revision,
            ifDefaultRevision: current.defaultRevision,
          });
          expect(changed.state).toBe('applied');
        }
        const delta = reviewing
          ? {
              content: JSON.stringify({
                risk: 'high',
                authorization: 'high',
                scopeMatch: 'matched',
                prohibited: false,
                reason: 'Exact fixture operation',
                recommendation: 'Keep the original checkout path.',
              }),
            }
          : call
            ? {
                tool_calls: [
                  {
                    index: 0,
                    id: `call-${requests.length}`,
                    type: 'function',
                    function: { name: call[0], arguments: JSON.stringify(call[1]) },
                  },
                ],
              }
            : { content: 'Finished the original Run.' };
        const frame = (delta: unknown, finishReason: string | null) =>
          `data: ${JSON.stringify({ id: 'root-recovery', object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
        return new Response(
          `${frame(delta, null)}${frame({}, call ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    writeFileSync(
      join(profile.profilePath, 'config.jsonc'),
      JSON.stringify(
        localModelConfiguration(`${provider.url.href}v1`, {
          id: 'fixed',
          tools: ['git.worktree', 'files.read', 'files.write'],
        }),
      ),
    );
    const imports = [
      ['routeId', '../../src/user-configuration.ts'],
      ['createRuntime', '../../../../packages/agent/src/index.ts'],
      ['createArtifactStore', '../../../../packages/agent/src/artifacts.ts'],
      ['createTemporaryCredentialBackend', '../../../../packages/agent/src/config/index.ts'],
      ['selectProfile', '../../../../packages/agent/src/profile.ts'],
      ['createWorkspaceSerialLocks', '../../../../packages/agent/src/resources.ts'],
      ['openSqliteStore', '../../../../packages/agent/src/sqlite.ts'],
      ['createDefaultProcessConfiguration', '../../src/configuration.ts'],
      ['initializeLivePermissionFixture', '../fixtures/live-permission-fixture.ts'],
    ];
    const script = join(root, 'seed.ts');
    writeFileSync(
      script,
      `import {join,dirname} from 'node:path';import {pathToFileURL} from 'node:url';${imports.map(([name, path]) => `import {${name}} from ${JSON.stringify(fileURLToPath(new URL(path!, import.meta.url)))};`).join('')}const openFixture=${openFixture.toString()};await (${seed.toString()})(${JSON.stringify(root)},${JSON.stringify(source)},${legacy},${prior});`,
    );
    const child = Bun.spawn([process.execPath, script], { stdout: 'pipe', stderr: 'pipe' });
    let f: Awaited<ReturnType<typeof openFixture>> | undefined;
    let service: Awaited<ReturnType<typeof startService>> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const ready = JSON.parse(
        await Promise.race([
          firstLine(child.stdout),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(Error('worktree_read_recovery_seed_timeout')), 15000);
          }),
        ]),
      ) as { storeId: string; runId: string; targetId: string; modelId: string };
      clearTimeout(timer);
      child.kill('SIGKILL');
      expect(await child.exited).toBe(137);
      expect(child.signalCode).toBe('SIGKILL');
      expect(requests).toHaveLength(prior ? 3 : 2);
      if (prior) {
        expect(JSON.stringify(requests[2])).toContain('NESTED_RECOVERY_RULE');
        const { Database } = await import('bun:sqlite');
        const db = new Database(profile.databasePath, { readonly: true });
        try {
          const row = db
            .query("SELECT sources_json FROM session_project_instructions WHERE session_id='s'")
            .get() as { sources_json: string };
          const snapshots = JSON.parse(row.sources_json);
          expect(row.sources_json).toContain('NESTED_RECOVERY_RULE');
          expect(snapshots.every((s: { active?: string[] }) => !s.active)).toBe(true);
        } finally {
          db.close();
        }
      }
      writeFileSync(join(target, 'nested/AGENTS.md'), 'CHANGED_DURING_RESTART');
      f = await openFixture(root, source, false);
      const original = await f.runtime.getExecution(ready.modelId);
      expect(original?.status).toBe('succeeded');
      expect(original?.decisionSource).toMatchObject({
        capabilitySnapshot: {
          executionRoot: { epoch: '1', effectiveRootUri: pathToFileURL(target).href },
        },
      });
      const planned = await f.runtime.getExecution(ready.targetId);
      expect(planned?.status).toBe('planned');
      expect(planned?.authorization?.dispatched).toBe(false);
      expect(planned?.decisionSource).toMatchObject({
        executionRoot: { epoch: '1', effectiveRootUri: pathToFileURL(target).href },
      });
      expect(await f.runtime.getSessionExecutionRoot({ sessionId: 's' })).toMatchObject({
        epoch: '1',
        effectiveRootUri: pathToFileURL(target).href,
      });
      service = await startService({
        runtime: f.runtime,
        profile: { dataRoot: profile.dataRoot, name: profile.profile, accessKey: 'fixture' },
        subjectId: 'owner',
        buildId: 'worktree-read-recovery',
      });
      const response = await fetch(`${service.endpoint}/v1/sessions/s/commands`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${service.bootstrap.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          kind: 'run.resume',
          expectedStoreId: ready.storeId,
          commandId: 'resume',
          runId: ready.runId,
        }),
      });
      const receipt = await response.json();
      expect(response.status, JSON.stringify(receipt)).toBe(202);
      let approvalId: string | undefined;
      const deadline = Date.now() + 15000;
      while ((await f.runtime.getView('s')).runs.find((run) => run.id === ready.runId)?.isActive) {
        const cards = (
          await f.store.listInteractions({
            expectedStoreId: ready.storeId,
            sessionId: 's',
            state: 'pending',
          })
        ).interactions;
        if (cards.length) {
          expect(cards).toHaveLength(1);
          const card = cards[0]!;
          expect(card).toMatchObject({
            definitionId: 'files.read',
            kind: 'approval',
            request: { input: { path: join(target, 'native-write.txt') } },
          });
          if (approvalId) expect(card.id).toBe(approvalId);
          else {
            approvalId = card.id;
            await f.runtime.answerInteraction({
              expectedStoreId: ready.storeId,
              subjectId: 'owner',
              commandId: 'approve-external-read',
              interactionId: card.id,
              presentationSessionId: card.presentationSessionId,
              expectedRevision: card.revision,
              answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
            });
          }
        }
        if (Date.now() > deadline) throw Error('worktree_read_recovery_completion_timeout');
        await Bun.sleep(5);
      }
      const rows = await f.store.listExecutions('s');
      const tools = rows.filter((row) => row.kind === 'tool');
      if (searched)
        expect(tools.shift()?.result).toMatchObject({
          outcome: 'succeeded',
          content: expect.stringContaining('selected_tools'),
        });
      expect(
        tools.map((row) => row.status),
        JSON.stringify(tools.map((row) => row.result)),
      ).toEqual(['succeeded', 'succeeded', 'succeeded', 'succeeded', 'succeeded', 'succeeded']);
      expect(tools.map((row) => row.definitionId)).toEqual([
        'git.worktree',
        'files.read',
        'files.write',
        'git.worktree',
        'files.read',
        'files.read',
      ]);
      expect(tools[0]?.result).toMatchObject({
        outcome: 'succeeded',
        details: { action: 'create', path: target, mutation: 'completed', cwdChanged: true },
      });
      expect(tools[prior ? 2 : 1]?.id).toBe(ready.targetId);
      expect(JSON.stringify(tools[1]?.result)).toContain('RECOVERY_TARGET_FILE');
      expect(JSON.stringify(tools[1]?.result)).not.toContain('RECOVERY_SOURCE_FILE');
      expect(tools[2]?.authorization?.check).toBeUndefined();
      expect(tools[2]?.authorization?.dispatched).toBe(true);
      expect(readFileSync(join(target, 'native-write.txt'), 'utf8')).toBe(
        'RECOVERY_UNCOMMITTED_ONLY',
      );
      expect(existsSync(join(source, 'native-write.txt'))).toBe(false);
      expect(JSON.stringify(tools[4]?.result)).toContain('RECOVERY_SOURCE_FILE');
      expect(tools[3]?.result).toMatchObject({
        outcome: 'succeeded',
        details: { action: 'exit', previousWorktreePath: target },
      });
      expect(JSON.stringify(requests[4]?.messages)).toContain('previousWorktreePath');
      expect(tools[5]?.input).toMatchObject({ path: join(target, 'native-write.txt') });
      expect(JSON.stringify(tools[5]?.result)).toContain('RECOVERY_UNCOMMITTED_ONLY');
      expect((await f.runtime.getExecution(ready.modelId))?.result).toEqual(original?.result);
      expect(rows.filter((row) => row.kind === 'model' && row.runId)).toHaveLength(
        searched ? 8 : 7,
      );
      expect(requests).toHaveLength(7);
      expect(new Set(rows.filter((row) => row.runId).map((row) => row.runId)).size).toBe(1);
      expect(await f.runtime.getSessionExecutionRoot({ sessionId: 's' })).toMatchObject({
        epoch: '2',
        effectiveRootUri: pathToFileURL(source).href,
      });
      expect((await f.runtime.getWorkspace('w'))?.rootUri).toBe(pathToFileURL(source).href);
      const system = requests[0]!.messages.filter((message) => message.role === 'system');
      expect(JSON.stringify(system).includes('RECOVERY_SOURCE_PROJECT_MARKER')).toBe(legacy);
      expect(
        JSON.stringify(requests[0]!.messages.filter((m) => m.role === 'user')).includes(
          'RECOVERY_SOURCE_PROJECT_MARKER',
        ),
      ).toBe(!legacy);
      for (const [index, request] of requests.entries()) {
        expect(request.messages.filter((message) => message.role === 'system')).toEqual(system);
        expect(JSON.stringify(request.messages)).not.toContain('CHANGED_DURING_RESTART');
        if (prior && index >= 1 && index < 4) {
          expect(
            JSON.stringify(request.messages).split('Truncated by instruction budget'),
          ).toHaveLength(2);
        }
        expect(JSON.stringify(request.messages).includes('NESTED_RECOVERY_RULE')).toBe(
          !legacy && index >= 2 && index < 4,
        );
        if (index === 0) continue;
        expect(JSON.stringify(request.messages).includes('current_project_instructions')).toBe(
          legacy,
        );
        expect(JSON.stringify(request.messages)).not.toContain('current_workspace_root');
        const environment = request.messages
          .filter((m) => m.role === 'user' && String(m.content).startsWith('<environment_context>'))
          .at(-1)?.content;
        expect(environment).toContain(`<project_root>${source}</project_root>`);
        if (index < 4) expect(environment).toContain(`<cwd>${target}</cwd>`);
        else expect(environment).not.toContain('<cwd>');
        const instructions = legacy
          ? JSON.stringify(
              JSON.parse(
                String(
                  request.messages
                    .filter(
                      (m) =>
                        m.role === 'user' &&
                        String(m.content).includes('current_project_instructions'),
                    )
                    .at(-1)?.content,
                ),
              ).current_project_instructions,
            )
          : JSON.stringify(
              request.messages.filter(
                (m) => m.role === 'user' && String(m.content).startsWith('<project-instructions'),
              ),
            );
        expect(instructions).toContain(
          index < 4 ? 'RECOVERY_TARGET_PROJECT_MARKER' : 'RECOVERY_SOURCE_PROJECT_MARKER',
        );
        expect(instructions).not.toContain(
          index < 4 ? 'RECOVERY_SOURCE_PROJECT_MARKER' : 'RECOVERY_TARGET_PROJECT_MARKER',
        );
      }
      expect(reviews).toMatchObject([
        { purpose: 'tool_action', domain: 'worktree', operation: 'create' },
      ]);
      expect(approvalId).toBeTruthy();
      expect(tools[5]?.authorization?.check).toBeUndefined();
      expect(tools[5]?.authorization?.human).toMatchObject({
        interactionId: approvalId,
        accepted: true,
      });
      expect(existsSync(target)).toBe(true);
      expect(readFileSync(join(target, 'where.txt'), 'utf8')).toBe('RECOVERY_TARGET_FILE\n');
    } finally {
      clearTimeout(timer);
      if (child.exitCode === null) child.kill('SIGKILL');
      await child.exited;
      const stderr = await new Response(child.stderr).text();
      if (stderr) console.error('worktree-read-recovery-child', stderr);
      await service?.close();
      await f?.close();
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
      // The real Git worktrees stay in the existing persistent fixture area.
    }
  },
  45000,
);
