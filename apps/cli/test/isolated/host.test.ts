import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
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
import { selectProfile } from '@kite-ai/agent/profile';
import { sessionTitleInstructions } from '../../../../packages/agent/src/business/session-title/title';
import { directoryLink, privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { routeId } from '../../../service/src/user-configuration';
import { ownedUserConfiguration } from '../../../service/test/fixtures/user-configuration-fixture';
import type { CLIServiceArtifact } from '../../host';

const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
async function fixture(body: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-cli-host-')));
  const userConfiguration = ownedUserConfiguration(join(root, 'home'));
  const workspace = join(root, 'workspace'),
    elsewhere = join(root, 'elsewhere');
  privateDirectory(workspace);
  privateDirectory(elsewhere);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'driver' });
  let calls = 0;
  let titleCalls = 0;
  const observed: string[][] = [];
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    maxRequestBodySize: 64 * 1024 * 1024,
    async fetch(request) {
      const input = (await request.json()) as {
        messages: { role: string; content: unknown }[];
        tools?: unknown[];
      };
      const title = input.messages.some(
        (message) => message.role === 'system' && message.content === sessionTitleInstructions,
      );
      if (title) {
        titleCalls++;
        expect(input.tools ?? []).toEqual([]);
      } else {
        calls++;
        observed.push(
          input.messages.map((item) =>
            typeof item.content === 'string' ? item.content : JSON.stringify(item.content),
          ),
        );
      }
      const text = title
        ? 'Readable CLI conversation'
        : calls === 1
          ? body
          : 'second complete answer';
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let offset = 0; offset < text.length; offset += 32768)
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ id: 'actual', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta: { content: text.slice(offset, offset + 32768) }, finish_reason: null }] })}\n\n`,
              ),
            );
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ id: 'actual', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } })}\n\ndata: [DONE]\n\n`,
            ),
          );
          controller.close();
        },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  privateDirectory(profile.profilePath);
  writeFileSync(
    userConfiguration.path,
    JSON.stringify({
      providers: {
        configured: {
          type: 'openai-compatible',
          baseURL: `${provider.url.href}v1`,
          models: { fixture: { contextWindowTokens: 16000000 } },
        },
      },
      agent: { model: 'configured:fixture', tools: { mode: 'selected', include: [] } },
    }),
    { mode: 0o600 },
  );
  const outdir = join(root, 'apps/service/dist');
  mkdirSync(outdir, { recursive: true });
  const service = join(outdir, 'service.js');
  directoryLink(
    join(import.meta.dir, '../../../service/node_modules'),
    join(root, 'apps/service/node_modules'),
  );
  directoryLink(join(import.meta.dir, '../../../../node_modules'), join(root, 'node_modules'));
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, '../../../service/src/main.ts')],
    target: 'bun',
    packages: 'external',
    outdir,
    naming: 'service.js',
  });
  if (!result.success) throw new Error('fixture_build_failed');
  const artifact: CLIServiceArtifact = {
    entrypoint: service,
    entrypointSha256: hash(readFileSync(service)),
    executable: process.execPath,
    executableSha256: hash(readFileSync(process.execPath)),
    buildId: `cli-fixture-${hash(readFileSync(service))}`,
    apiMajor: 1,
  };
  const driver = join(root, 'driver.ts');
  writeFileSync(
    driver,
    `import { runCLIProcess } from ${JSON.stringify(join(import.meta.dir, '../../host/main.ts'))};\ntry { process.exitCode = await runCLIProcess({artifact:${JSON.stringify(artifact)},dataRoot:${JSON.stringify(profile.dataRoot)},profile:'driver',cwd:${JSON.stringify(workspace)}}); } catch(error) { process.stderr.write(String(error?.code ?? 'driver_failed')+'\\n'); process.exitCode=1; }\n`,
  );
  const children: ReturnType<typeof Bun.spawn>[] = [];
  async function run(argv: string[]) {
    const child = Bun.spawn([process.execPath, driver, ...argv], {
      cwd: elsewhere,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        PATH: process.env.PATH ?? '',
        LANG: 'C.UTF-8',
        ...userConfiguration.homeEnvironment,
      },
    });
    children.push(child);
    child.stdin.end();
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { code, stdout, stderr };
  }
  return {
    root,
    profile,
    artifact,
    run,
    calls: () => calls,
    titleCalls: () => titleCalls,
    observed,
    counts() {
      const db = new Database(profile.databasePath, { readonly: true });
      try {
        return {
          sessions: (db.query('SELECT COUNT(*) AS n FROM session').get() as { n: number }).n,
          runs: (db.query('SELECT COUNT(*) AS n FROM run').get() as { n: number }).n,
          commands: (db.query('SELECT COUNT(*) AS n FROM command').get() as { n: number }).n,
        };
      } finally {
        db.close();
      }
    },
    close() {
      for (const child of children) if (child.exitCode === null) child.kill();
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
test('new argv task without a model rejects the old configured default before provider work', async () => {
  const f = await fixture('unexpected model call');
  try {
    const result = await f.run([
      'run',
      '--thread',
      'unselected',
      '--task',
      'first',
      '--full',
      '--trust-workspace',
    ]);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('model_selection_required');
    expect(result.stdout).toContain('--model <ID>');
    expect(f.counts().runs).toBe(0);
    expect(f.calls()).toBe(0);
    expect(f.titleCalls()).toBe(0);
  } finally {
    f.close();
  }
}, 30000);

test('actual argv CLI runs and resumes its exact persisted Session through built paired Service and prints the complete 17MiB verified answer', async () => {
  const body = `${'a'.repeat(17 * 1024 * 1024)}\u0000original α tail`;
  const f = await fixture(body);
  try {
    const first = await f.run([
      'run',
      '--task',
      'first',
      '--thread',
      'original',
      '--model',
      routeId('configured', 'fixture'),
      '--full',
      '--trust-workspace',
    ]);
    expect(first.stderr).toBe('');
    expect(first.code).toBe(0);
    const lines = first.stdout.split('\n');
    const intent = JSON.parse(lines.find((line) => line.startsWith('work intent '))!.slice(12)) as {
      storeId: string;
      sessionId: string;
      commandId: string;
    };
    expect(intent.sessionId).toBe('original');
    expect(lines).toContain(`accepted ${intent.commandId}`);
    expect(lines).toContain(`terminal ${intent.commandId} succeeded`);
    const answer = JSON.parse(lines.find((line) => line.startsWith('answer '))!.slice(7)) as {
      complete: boolean;
      content: string;
      commandId: string;
      storeId: string;
      sessionId: string;
    };
    expect(answer.complete).toBe(true);
    expect(hash(answer.content)).toBe(hash(body));
    expect(answer.content.endsWith('\u0000original α tail')).toBe(true);
    expect(answer.commandId).toBe(intent.commandId);
    expect(answer.storeId).toBe(intent.storeId);
    expect(answer.sessionId).toBe('original');
    expect(f.calls()).toBe(1);
    expect(f.titleCalls()).toBe(1);
    expect(first.stdout.includes('Bearer')).toBe(false);
    const counts = f.counts();
    expect(counts).toMatchObject({ sessions: 1, runs: 1 });
    const titleDb = new Database(f.profile.databasePath, { readonly: true });
    try {
      const titleModels = titleDb
        .query(
          "SELECT e.session_id,e.run_id,e.child_session_id,e.state,p.adapter_id AS parent_definition,c.kind AS command_kind FROM execution e JOIN execution p ON p.id=e.parent_execution_id JOIN command c ON c.id=e.origin_command_id WHERE e.kind='model' AND e.run_id IS NULL",
        )
        .all();
      expect(titleModels).toEqual([
        {
          session_id: 'original',
          run_id: null,
          child_session_id: null,
          state: 'succeeded',
          parent_definition: 'builtin.session-title/generate',
          command_kind: 'session.title',
        },
      ]);
    } finally {
      titleDb.close();
    }
    const status = await f.run(['run', '--execution-status']);
    expect(status.code).toBe(0);
    expect(JSON.parse(status.stdout)).toMatchObject({
      identity: { storeId: intent.storeId, profileAccessKey: f.profile.profileAccessKey },
      scope: { sessionId: null },
      execution: {
        state: 'available',
        sandbox: { backend: 'none', available: false },
        permissions: { workspaceTrust: 'trusted', scope: 'default' },
      },
    });
    expect(status.stderr).toContain('Paired host exit stops only this Service instance');
    expect(f.counts()).toEqual(counts);
    expect(f.calls()).toBe(1);
    expect(f.titleCalls()).toBe(1);
    const missing = await f.run(['resume', '--thread', 'missing', '--task', 'do not create']);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toBe('session_not_found\n');
    expect(f.counts()).toEqual(counts);
    expect(f.calls()).toBe(1);
    expect(f.titleCalls()).toBe(1);
    const resumed = await f.run(['resume', '--thread', 'original', '--task', 'Follow up: again']);
    expect(resumed.code).toBe(0);
    expect(resumed.stderr).toBe('');
    const second = JSON.parse(
      resumed.stdout
        .split('\n')
        .find((line) => line.startsWith('answer '))!
        .slice(7),
    ) as { content: string; sessionId: string; commandId: string };
    expect(second.content).toBe('second complete answer');
    expect(second.sessionId).toBe('original');
    expect(second.commandId).not.toBe(intent.commandId);
    const database = new Database(f.profile.databasePath, { readonly: true });
    try {
      const publicCommand = database
        .query('SELECT status,request_json,receipt_json FROM command WHERE id=?')
        .get(second.commandId) as { status: string; request_json: string; receipt_json: string };
      expect(publicCommand.status).toBe('applied');
      expect(JSON.parse(publicCommand.request_json)).toEqual({
        kind: 'run.start',
        content: 'Follow up: again',
      });
      const receipt = JSON.parse(publicCommand.receipt_json);
      expect(receipt).toEqual({ runId: receipt.runId });
      expect(typeof receipt.runId).toBe('string');
      expect(
        database
          .query(
            "SELECT count(*) AS n FROM command WHERE kind IN ('human.input','human.input.decision')",
          )
          .get(),
      ).toEqual({ n: 0 });
      expect(
        database
          .query('SELECT status,root_work_command_id FROM command WHERE id=?')
          .get(second.commandId),
      ).toEqual({ status: 'applied', root_work_command_id: second.commandId });
      expect(
        database
          .query('SELECT origin_command_id,root_work_command_id,status FROM run WHERE id=?')
          .get(receipt.runId),
      ).toEqual({
        origin_command_id: second.commandId,
        root_work_command_id: second.commandId,
        status: 'completed',
      });
      const user = database
        .query("SELECT source_json FROM message WHERE run_id=? AND role='user'")
        .get(receipt.runId) as { source_json: string };
      expect(JSON.parse(user.source_json)).toMatchObject({
        content: 'Follow up: again',
        sourceIds: [second.commandId],
      });
      expect(
        database
          .query(
            "SELECT origin_command_id,root_work_command_id FROM execution WHERE run_id=? AND kind='model'",
          )
          .all(receipt.runId),
      ).toEqual([{ origin_command_id: second.commandId, root_work_command_id: second.commandId }]);
    } finally {
      database.close();
    }
    expect(f.calls()).toBe(2);
    expect(f.titleCalls()).toBe(1);
    expect(f.observed[1]!.some((text) => text.endsWith('\u0000original α tail'))).toBe(true);
    expect(f.counts().sessions).toBe(1);
    expect(f.counts().runs).toBe(2);
  } finally {
    f.close();
  }
}, 45000);

test('help, version, invalid arguments and readonly daemon status do not open a profile or start Provider work', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-cli-help-')));
  const dataRoot = join(root, 'absent');
  const driver = join(root, 'driver.ts');
  writeFileSync(
    driver,
    `import { runCLIProcess } from ${JSON.stringify(join(import.meta.dir, '../../host/main.ts'))};\ntry { process.exitCode=await runCLIProcess({dataRoot:${JSON.stringify(dataRoot)}}); } catch(error) { process.stderr.write(String(error?.code ?? 'driver_failed')+'\\n');process.exitCode=1; }\n`,
  );
  try {
    for (const [argv, expected] of [
      [['--help'], 0],
      [['--version'], 0],
      [['run', '--feature', 'x'], 1],
      [['server', 'status'], process.platform === 'darwin' ? 0 : 1],
    ] as const) {
      const child = Bun.spawn([process.execPath, driver, ...argv], {
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect(code).toBe(expected);
      if (argv[0] === 'server' && expected === 0) {
        expect(JSON.parse(stdout)).toMatchObject({ state: 'absent', targetBuildId: null });
        expect(stderr).toBe('');
      }
      expect(`${stdout}${stderr}`).not.toContain('accepted ');
      expect(existsSync(dataRoot)).toBe(false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 10000);
