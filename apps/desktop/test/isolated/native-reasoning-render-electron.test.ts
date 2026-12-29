import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { buildDevelopmentService } from '../../../../scripts/development/desktop-reload';
import { developmentElectronExecutable } from '../../../../scripts/development/node-runtime';
import { directoryLink, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { routeId } from '../../../service/src/user-configuration';
import { ownedUserConfiguration } from '../../../service/test/fixtures/user-configuration-fixture';
import { buildNativeDesktop } from '../../scripts/build-native';
import { buildNativeDriver } from '../native-driver-build.fixture';
import { NativeOwnedProcesses } from '../native-owned-processes.fixture';

test.skipIf(process.platform !== 'darwin')(
  'ordinary Native separates reasoning from stage prose across three Models, real reads, delayed tool facts, and reopened history',
  async () => {
    const root = realpathSync(temporaryDirectory('kite-native-reasoning-render-'));
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'desktop' });
    const workspace = join(root, 'workspace');
    mkdirSync(workspace);
    writeFileSync(join(workspace, 'read-only.txt'), 'ACTUAL_READ_ONLY_TOOL_RESULT\n');
    const configuration = ownedUserConfiguration(root);
    const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
    const storeId = (await store.getMetadata()).storeId;
    await store.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'Reasoning stream',
      rootUri: pathToFileURL(workspace).href,
    });
    await store.createSession({
      expectedStoreId: storeId,
      subjectId: 'local-user',
      commandId: 'create-parent',
      sessionId: 'parent',
      workspaceId: 'w',
      title: 'Reasoning Stream',
    });
    await store.createSession({
      expectedStoreId: storeId,
      subjectId: 'local-user',
      commandId: 'create-other',
      sessionId: 'other',
      workspaceId: 'w',
      title: 'Other Stream',
    });
    await store.close();
    let active: ReadableStreamDefaultController<Uint8Array> | undefined;
    let calls = 0;
    let toolObserved = false;
    const frame = (delta: unknown, finishReason: string | null = null) =>
      `data: ${JSON.stringify({ id: 'reasoning-fixture', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
    const send = (delta: unknown, finish?: string) =>
      active!.enqueue(new TextEncoder().encode(frame(delta, finish ?? null)));
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      idleTimeout: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === '/count')
          return Response.json({ calls, active: !!active, toolObserved });
        if (url.pathname === '/step') {
          const stage = url.searchParams.get('stage');
          if (stage === 'initial-reasoning')
            send({ reasoning_content: '**PRIVATE_REASONING_SENTINEL_INITIAL**\n\n核对原记录。' });
          else if (stage === 'long')
            send({ reasoning_content: 'PRIVATE_REASONING_SENTINEL '.repeat(20000) });
          else if (stage === 'stage-prose')
            send({ content: 'PUBLIC_STAGE_PROSE: I will read the isolated file.' });
          else if (stage === 'stage-code') send({ content: ' Checking `windows_setup' });
          else if (stage === 'stage-end') send({ content: '_native_build_failed` and retrying.' });
          else if (stage === 'stage-single') send({ content: '新' });
          else if (stage === 'stage-burst') {
            for (let i = 0; i < 180; i++) {
              send({ content: i % 30 === 0 ? '\n\nFrame ' : '字' });
              await Bun.sleep(6);
            }
            send({ content: ' BURST_END' });
          } else if (stage === 'tool-reasoning')
            send({
              reasoning_content: `核对工具。\n\nPRIVATE_REASONING_SENTINEL_TOOL_MODEL\n${'核对工具结果。\n'.repeat(60)}`,
            });
          else if (stage === 'tool' || stage === 'pure-tool') {
            send(
              {
                tool_calls: Array.from({ length: stage === 'tool' ? 2 : 1 }, (_, index) => ({
                  index,
                  id: `read-only-call-${calls}-${index}`,
                  type: 'function',
                  function: {
                    name: 'read_file',
                    arguments: JSON.stringify({
                      path: stage === 'tool' && index === 0 ? 'missing-read.txt' : 'read-only.txt',
                    }),
                  },
                })),
              },
              'tool_calls',
            );
            active!.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
            active!.close();
            active = undefined;
          } else if (stage === 'body') send({ content: 'PUBLIC_LIVE_PREFIX' });
          else if (stage === 'plain-chunk')
            send({ content: ' 这是一段普通的第二轮文字回复。'.repeat(42) });
          else if (stage === 'plain-tail') send({ content: `END_OF_TURN_${calls - 3}` });
          else if (stage === 'inline-append') send({ content: ' additional inline text' });
          else if (stage === 'later-reasoning')
            send({ reasoning_content: ' PRIVATE_REASONING_SENTINEL_AFTER_BODY' });
          else if (stage === 'finish' || stage === 'plain-stop') {
            send(stage === 'finish' ? { content: '\n\nPUBLIC_FINAL_REPLY' } : {}, 'stop');
            active!.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
            active!.close();
            active = undefined;
          } else return new Response('invalid_stage', { status: 400 });
          return Response.json({ stage, sent: Date.now() });
        }
        const body = (await request.json()) as { messages: { role: string; content: string }[] };
        calls++;
        if (calls >= 2)
          toolObserved = body.messages.some(
            (message) =>
              message.role === 'tool' && message.content.includes('ACTUAL_READ_ONLY_TOOL_RESULT'),
          );
        if (calls > 7) return new Response('unexpected_extra_model', { status: 500 });
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              active = controller;
              if (calls === 3)
                send({
                  reasoning_content: '核对结果。\n\nPRIVATE_REASONING_SENTINEL_SECOND_MODEL',
                });
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    let driver: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
    let owner: NativeOwnedProcesses | undefined;
    let outputReads: Promise<string>[] = [];
    let readFailures: unknown[] = [];
    let succeeded = false;
    try {
      writeFileSync(
        configuration.path,
        JSON.stringify({
          providers: {
            lab: {
              type: 'openai-compatible',
              baseURL: `${provider.url.href}v1`,
              models: { fixture: {} },
            },
          },
          agent: { model: 'lab:fixture', tools: { mode: 'selected', include: ['files.read'] } },
        }),
      );
      const repository = resolve(import.meta.dir, '../../../..');
      const electron = developmentElectronExecutable(repository);
      const version = await buildDevelopmentService(repository, root, electron);
      const serviceEntrypoint = join(root, 'services', version.id, 'main.js');
      const outdir = join(root, 'app');
      await buildNativeDesktop(
        {
          serviceEntrypoint,
          bunExecutable: electron,
          serviceSha256: version.sha256,
          bunSha256: createHash('sha256').update(readFileSync(electron)).digest('hex'),
          buildId: 'native-reasoning-render-fixture',
          apiMajor: 1,
          requiredCapabilities: ['sessions', 'history', 'commands', 'permission_controls'],
          profile: { dataRoot: profile.dataRoot, profile: profile.profile },
        },
        outdir,
        { nodeService: true },
      );
      directoryLink(join(repository, 'packages/agent/node_modules'), join(outdir, 'node_modules'));
      const driverPath = await buildNativeDriver(
        root,
        'native-reasoning-render-electron.fixture.ts',
      );
      directoryLink(
        resolve(import.meta.dir, '../../../../node_modules'),
        join(root, 'node_modules'),
      );
      driver = Bun.spawn(
        [
          realpathSync(Bun.which('node')!),
          driverPath,
          outdir,
          root,
          electron,
          provider.url.href.replace(/\/$/, ''),
          routeId('lab', 'fixture'),
        ],
        {
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
          env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
        },
      );
      owner = new NativeOwnedProcesses({
        pid: driver.pid,
        nodeExecutable: realpathSync(Bun.which('node')!),
        driverPath,
        root,
      });
      const capture = (stream: ReadableStream<Uint8Array>, path: string) =>
        new Response(
          stream.pipeThrough(
            new TransformStream<Uint8Array, Uint8Array>({
              transform(chunk, target) {
                appendFileSync(path, chunk);
                target.enqueue(chunk);
              },
            }),
          ),
        ).text();
      const stdout = capture(driver.stdout, join(root, 'driver.stdout.log')),
        stderr = capture(driver.stderr, join(root, 'driver.stderr.log'));
      outputReads = [stdout, stderr];
      let timer: ReturnType<typeof setTimeout> | undefined;
      const exit = await Promise.race([
        driver.exited,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('reasoning_render_driver_timeout')), 110000);
        }),
      ]).finally(() => clearTimeout(timer));
      const output = await stdout,
        errors = await stderr;
      writeFileSync(join(root, 'driver.stdout.log'), output);
      writeFileSync(join(root, 'driver.stderr.log'), errors);
      if (exit !== 0) console.error(errors.slice(-8000), output.slice(-3000), root);
      expect(exit).toBe(0);
      console.log(output.trim());
      succeeded = true;
    } finally {
      try {
        active?.close();
      } catch {}
      provider.stop(true);
      owner?.capture();
      driver?.kill('SIGKILL');
      if (driver) await driver.exited;
      await owner?.settle(succeeded);
      const drained = await Promise.allSettled(outputReads);
      readFailures = drained.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : [],
      );
      if (owner?.confirmed && succeeded) rmSync(root, { recursive: true, force: true });
      else
        console.error(
          'native_reasoning_render_evidence_retained',
          root,
          owner?.metadata,
          owner?.errors,
        );
    }
    expect(readFailures).toHaveLength(0);
    expect(owner?.confirmed).toBe(true);
    expect(owner?.errors).toHaveLength(0);
  },
  150000,
);
