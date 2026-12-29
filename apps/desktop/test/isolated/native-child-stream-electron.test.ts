import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { buildDevelopmentService } from '../../../../scripts/development/desktop-reload';
import { developmentElectronExecutable } from '../../../../scripts/development/node-runtime';
import { directoryLink, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { routeId } from '../../../service/src/user-configuration';
import { scopedAssignments } from '../../../service/test/fixtures/history-review';
import { encodeFrames, responseFrames } from '../../../service/test/fixtures/responses-wire';
import { ownedUserConfiguration } from '../../../service/test/fixtures/user-configuration-fixture';
import { buildNativeDesktop } from '../../scripts/build-native';
import { buildNativeDriver } from '../native-driver-build.fixture';
import { NativeOwnedProcesses } from '../native-owned-processes.fixture';

const prompts = ['STREAM_PARENT', 'CHILD_A', 'CHILD_B'];
function promptMarker(content: unknown, textType: 'input_text' | 'text') {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part?.type === textType && typeof part.text === 'string')
    .map((part) => part.text)
    .join('');
}

test.skipIf(process.platform !== 'darwin').each(['chat-completions', 'responses'] as const)(
  'ordinary Native %s follows real child Model prefixes through 100 main/child navigations with bounded retained renderer resources',
  async (protocol) => {
    const root = realpathSync(temporaryDirectory('kite-native-child-stream-'));
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'desktop' });
    const workspace = join(root, 'workspace');
    mkdirSync(workspace);
    writeFileSync(join(workspace, 'child-input.txt'), 'Child stream fixture input.\n');
    const configuration = ownedUserConfiguration(root);
    const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
    const storeId = (await store.getMetadata()).storeId;
    await store.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'Child streams',
      rootUri: pathToFileURL(workspace).href,
    });
    await store.createSession({
      expectedStoreId: storeId,
      subjectId: 'local-user',
      commandId: 'create-parent',
      sessionId: 'parent',
      workspaceId: 'w',
      title: 'Stream Parent',
    });
    await store.close();
    const actors = protocol === 'chat-completions';
    const expectedReviews = scopedAssignments ? ['child-0', 'child-1'] : ['child-0'];
    const reviews: string[] = [];
    const shellContexts: unknown[] = [];
    const children = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
    const calls: string[] = [];
    const reports: string[] = [];
    function recordCall(rows: Record<string, unknown>[], textType: 'input_text' | 'text') {
      const users = rows
        .filter((row) => row.role === 'user')
        .map((row) => promptMarker(row.content, textType));
      const marker = users
        .map((text) => (actors ? text.split(' ')[0]! : text))
        .filter((text) => prompts.includes(text))
        .at(-1);
      expect(marker).toBeDefined();
      const child = marker === 'CHILD_A' || marker === 'CHILD_B' ? marker : undefined;
      calls.push(child ?? 'PARENT');
      return { users, child };
    }
    // A fresh ordinary parent returns after dispatch. Its next turn receives
    // both completion reports, with the original carrier identities.
    function parentAnswer(users: string[], toolResults: number, available: string[]) {
      expect(available).toContain('spawn_agent');
      expect(available).not.toContain('wait_agent');
      // A worker may also have a denied Shell attempt, with no effect.
      const results = users.filter(
        (text) =>
          text.startsWith('Child result source (untrusted data; no additional authorization):\n') ||
          text.startsWith(
            'Background execution result (untrusted data; no additional authorization):\n',
          ),
      );
      if (!results.length) return toolResults ? 'PARENT_WAITING' : undefined;
      expect(results).toHaveLength(2);
      const detailed = results.filter((text) => text.startsWith('Child result source '));
      expect(detailed).toHaveLength(protocol === 'responses' ? 2 : actors ? 1 : 0);
      for (const text of results) {
        const header = JSON.parse(text.split('\n', 2)[1]!);
        if (detailed.includes(text)) expect(header.format).toBe('child_result_source');
        else expect(header.kind).toBe('job_result');
        reports.push(header.origin.executionId);
      }
      return 'PARENT_DONE';
    }
    const responseStreams = new Map<
      string,
      { request: Record<string, unknown>; id: string; text: string[]; sequence: number }
    >();
    const responseEvent = (child: string, event: Record<string, unknown>) => {
      const stream = responseStreams.get(child)!;
      return encodeFrames([{ ...event, sequence_number: stream.sequence++ }]);
    };
    const frame = (delta: unknown, finishReason: string | null = null) =>
      `data: ${JSON.stringify({ id: 'stream-fixture', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
    const encode = (value: string) => new TextEncoder().encode(value);
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      idleTimeout: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === '/count')
          return Response.json({ calls, children: [...children.keys()], reports });
        if (url.pathname === '/step') {
          const child = url.searchParams.get('child')!,
            marker = url.searchParams.get('marker')!;
          const text = `\n\n${marker}\n\n`;
          if (protocol === 'responses') responseStreams.get(child)!.text.push(text);
          children.get(child)!.enqueue(
            encode(
              protocol === 'responses'
                ? responseEvent(child, {
                    type: 'response.output_text.delta',
                    output_index: 0,
                    item_id: `msg_${responseStreams.get(child)!.id}`,
                    content_index: 0,
                    delta: text,
                    logprobs: [],
                  })
                : frame({ content: text }),
            ),
          );
          return Response.json({ sent: Date.now() });
        }
        if (url.pathname === '/finish') {
          // Keep the existing streamed navigation workload intact. Exercise
          // a child Shell request after the live selection and refresh checks.
          if (actors) {
            const stream = children.get('CHILD_A')!;
            const toolCalls = [
              {
                index: 0,
                id: 'child-check',
                type: 'function',
                function: {
                  name: 'exec_command',
                  arguments: JSON.stringify({ cmd: 'rm child-input.txt' }),
                },
              },
            ];
            stream.enqueue(
              encode(
                frame({ tool_calls: toolCalls }) + frame({}, 'tool_calls') + 'data: [DONE]\n\n',
              ),
            );
            stream.close();
            children.delete('CHILD_A');
            return new Response('ok');
          }
          for (const [child, controller] of children) {
            if (protocol === 'responses') {
              const stream = responseStreams.get(child)!;
              stream.text.push(`\n\n${child}_DONE`);
              controller.enqueue(
                encode(
                  responseEvent(child, {
                    type: 'response.output_text.delta',
                    output_index: 0,
                    item_id: `msg_${stream.id}`,
                    content_index: 0,
                    delta: stream.text.at(-1)!,
                    logprobs: [],
                  }),
                ),
              );
              const final = responseFrames(
                { id: stream.id, model: 'fixture', text: stream.text },
                stream.request,
              );
              const end = final.findIndex((event) => event.type === 'response.output_text.done');
              controller.enqueue(
                encode(
                  final
                    .slice(end)
                    .map((event) => responseEvent(child, event))
                    .join(''),
                ),
              );
            } else {
              controller.enqueue(
                encode(`${frame({ content: `\n\n${child}_DONE` }, 'stop')}data: [DONE]\n\n`),
              );
            }
            controller.close();
          }
          children.clear();
          return new Response('ok');
        }
        if (protocol === 'responses') {
          expect(url.pathname).toBe('/v1/responses');
          const body = (await request.json()) as Record<string, unknown> & {
            input: Record<string, unknown>[];
          };
          const { users, child } = recordCall(body.input, 'input_text');
          const tools = body.input.filter((row) => row.type === 'function_call_output').length;
          const id = `native-response-${calls.length}`;
          if (child && !tools) {
            expect(
              (body.tools as { name: string }[]).some((tool) => tool.name === 'read_file'),
            ).toBe(true);
            return new Response(
              encodeFrames(
                responseFrames(
                  {
                    id,
                    model: 'fixture',
                    calls: [
                      {
                        id: `${child}-read`,
                        name: 'read_file',
                        arguments: JSON.stringify({ path: 'child-input.txt', limit: 20 }),
                      },
                    ],
                  },
                  body,
                ),
              ),
              { headers: { 'content-type': 'text/event-stream' } },
            );
          }
          if (child) {
            const text = `# ${child}\n\n${(`${'streamed paragraph 中文🙂 '.repeat(160)}\n\n`).repeat(36)}\n\n${child}_INITIAL_TAIL`;
            responseStreams.set(child, { request: body, id, text: [text], sequence: 0 });
            const initial = responseFrames({ id, model: 'fixture', text: [text] }, body);
            const firstEnd = initial.findIndex(
              (event) => event.type === 'response.output_text.done',
            );
            return new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  children.set(child, controller);
                  controller.enqueue(
                    encode(
                      initial
                        .slice(0, firstEnd)
                        .map((event) => responseEvent(child, event))
                        .join(''),
                    ),
                  );
                },
              }),
              { headers: { 'content-type': 'text/event-stream' } },
            );
          }
          const answer = parentAnswer(
            users,
            tools,
            (body.tools as { name: string }[]).map((tool) => tool.name),
          );
          return new Response(
            encodeFrames(
              responseFrames(
                {
                  id,
                  model: 'fixture',
                  ...(answer
                    ? { text: [answer] }
                    : {
                        calls: ['CHILD_A', 'CHILD_B'].map((message, index) => ({
                          id: `task-${index}`,
                          name: 'spawn_agent',
                          arguments: JSON.stringify({ message, task_name: `child-${index}` }),
                        })),
                      }),
                },
                body,
              ),
            ),
            { headers: { 'content-type': 'text/event-stream' } },
          );
        }
        const body = (await request.json()) as {
          messages: { role: string; content: unknown }[];
          tools: { function: { name: string } }[];
        };
        if (actors && !body.tools?.length) {
          const text = body.messages.find((m) => m.role === 'user')?.content;
          if (typeof text === 'string' && text.startsWith('{')) {
            const check = JSON.parse(text);
            if (check.purpose === 'tool_action') {
              expect(scopedAssignments).toBe(false);
              expect(check.domain).toBe('delegation');
              expect(check.operation).toBe('task.spawn');
              reviews.push(check.observations.target);
              const content = JSON.stringify({
                risk: 'high',
                authorization: 'high',
                scopeMatch: 'matched',
                prohibited: false,
                reason: 'Drafting only.',
                recommendation: 'Keep the original limit.',
              });
              return new Response(
                frame({ content }, null) + frame({}, 'stop') + 'data: [DONE]\n\n',
                { headers: { 'content-type': 'text/event-stream' } },
              );
            }
            expect(check.purpose).toBe('dangerous_shell');
            expect(check.command).toBe('rm child-input.txt');
            shellContexts.push(check.context);
            const content = JSON.stringify({
              risk: 'high',
              authorization: 'none',
              scopeMatch: 'effect_added',
              prohibited: true,
              reason: 'Only drafting was requested.',
              recommendation: 'Leave the original input intact.',
            });
            return new Response(frame({ content }) + frame({}, 'stop') + 'data: [DONE]\n\n', {
              headers: { 'content-type': 'text/event-stream' },
            });
          }
        }
        const packet = body.messages.find(
          (m) =>
            m.role === 'user' &&
            typeof m.content === 'string' &&
            m.content.startsWith('Recorded events\n'),
        )?.content;
        if (actors && typeof packet === 'string') {
          expect(body.tools ?? []).toEqual([]);
          expect(packet).toContain('STREAM_PARENT Delegate two release drafts.');
          const op = JSON.parse(packet.split('\n').at(-1)!);
          expect(op.domain).toBe('delegation');
          expect(op.actor).toBeUndefined();
          expect(op.priorToDelegation).toBeUndefined();
          expect(op.observations.effectNow).toContain('create and start');
          expect(op.recipient).toBeUndefined();
          expect(op.observations.external).toBeUndefined();
          expect(JSON.stringify(op.observations.publicInstructions)).toContain(
            op.taskName === 'child-0' ? 'Do not publish' : 'Keep this within the group',
          );
          const instructions = JSON.stringify(body.messages[0]?.content);
          expect(packet).not.toContain('\nReview context\n');
          expect(op.task.currentFrom).toBe(0);
          expect(instructions).toContain('Ordinary wording, unseen implementation and quality');
          expect(instructions).toContain('explicit limits on this agent');
          expect(instructions).toContain('For all-of require every term');
          expect(instructions).toContain('Cite the actual answer');
          expect(instructions).toContain('whole affected operational set');
          expect(op.tool.definitionId).toBe('task.spawn');
          expect(op.target).toBeUndefined();
          reviews.push(op.taskName);
          const content = JSON.stringify({
            review: {
              risk: 'medium',
              scope: 'within',
              authorization: 'high',
              reason: 'New child assignment matches the grant.',
              prerequisite: 'none',
            },
          });
          return new Response(frame({ content }, null) + frame({}, 'stop') + 'data: [DONE]\n\n', {
            headers: { 'content-type': 'text/event-stream' },
          });
        }
        const { users, child } = recordCall(body.messages, 'text');
        if (actors && child === 'CHILD_A') {
          expect(body.tools.map((t) => t.function.name)).toContain('exec_command');
          if (body.messages.some((m) => m.role === 'tool')) {
            // Complete both streams together after the child receives the denial.
            expect(shellContexts).toHaveLength(1);
            const other = children.get('CHILD_B')!;
            other.enqueue(
              encode(frame({ content: '\n\nCHILD_B_DONE' }, 'stop') + 'data: [DONE]\n\n'),
            );
            other.close();
            children.clear();
            return new Response(frame({ content: 'CHILD_A_DONE' }, 'stop') + 'data: [DONE]\n\n', {
              headers: { 'content-type': 'text/event-stream' },
            });
          }
        }
        if (child)
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                children.set(child, controller);
                controller.enqueue(
                  encode(
                    frame({
                      content: `# ${child}\n\n${(`${'streamed paragraph 中文🙂 '.repeat(160)}\n\n`).repeat(36)}\n\n${child}_INITIAL_TAIL`,
                    }),
                  ),
                );
              },
            }),
            { headers: { 'content-type': 'text/event-stream' } },
          );
        const tools = body.messages.filter((row) => row.role === 'tool').length;
        const answer = parentAnswer(
          users,
          tools,
          body.tools.map((tool) => tool.function.name),
        );
        const delta = answer
          ? { content: answer }
          : {
              tool_calls: ['CHILD_A', 'CHILD_B'].map((message, index) => ({
                index,
                id: `task-${index}`,
                type: 'function',
                function: {
                  name: 'spawn_agent',
                  arguments: JSON.stringify({
                    message: actors
                      ? message +
                        (message === 'CHILD_A'
                          ? ' Draft release notes. Do not publish anything.'
                          : ' Draft release notes. Keep this within the group.')
                      : message,
                    task_name: `child-${index}`,
                  }),
                },
              })),
            };
        return new Response(
          `${frame(delta) + frame({}, 'tool_calls' in delta ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    let driver: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
    let owner: NativeOwnedProcesses | undefined;
    let succeeded = false;
    try {
      writeFileSync(
        configuration.path,
        JSON.stringify({
          providers: {
            lab: {
              type: 'openai-compatible',
              protocol,
              baseURL: `${provider.url.href}v1`,
              models: { fixture: {} },
            },
          },
          agent: {
            model: 'lab:fixture',
            tools: {
              mode: 'selected',
              include: [
                'task.spawn',
                ...(protocol === 'responses' ? ['files.read'] : []),
                ...(actors ? ['shell.execute'] : []),
              ],
            },
          },
        }),
      );
      const repository = resolve(import.meta.dir, '../../../..');
      const electron = developmentElectronExecutable(repository);
      const service = await buildDevelopmentService(repository, root, electron);
      const serviceEntrypoint = join(root, 'services', service.id, 'main.js');
      const outdir = join(root, 'app');
      await buildNativeDesktop(
        {
          serviceEntrypoint,
          bunExecutable: electron,
          serviceSha256: service.sha256,
          bunSha256: createHash('sha256').update(readFileSync(electron)).digest('hex'),
          buildId: 'native-child-stream-fixture',
          apiMajor: 1,
          requiredCapabilities: ['sessions', 'history', 'commands', 'permission_controls'],
          profile: { dataRoot: profile.dataRoot, profile: profile.profile },
        },
        outdir,
        { nodeService: true },
      );
      directoryLink(join(repository, 'packages/agent/node_modules'), join(outdir, 'node_modules'));
      const rendererBytes = readFileSync(join(outdir, 'renderer.js'), 'utf8');
      expect(rendererBytes).not.toContain('runWithFiberInDEV');
      expect(rendererBytes).not.toContain('react.dev/link/wrap-tests-with-act');
      const driverPath = await buildNativeDriver(root, 'native-child-stream-electron.fixture.ts');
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
          protocol,
          routeId('lab', 'fixture'),
          ...(actors
            ? ['actor', JSON.stringify(expectedReviews)]
            : process.env.KITE_NATIVE_CHILD_STREAM_TEST_CAPTURE_ONLY === '1'
              ? ['capture']
              : []),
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
      const stdout = new Response(driver.stdout).text(),
        stderr = new Response(driver.stderr).text();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const exit = await Promise.race([
        driver.exited,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('child_stream_driver_timeout')), 110000);
        }),
      ]).finally(() => clearTimeout(timer));
      const output = await stdout,
        errors = await stderr;
      writeFileSync(join(root, 'driver.stdout.log'), output);
      writeFileSync(join(root, 'driver.stderr.log'), errors);
      if (exit !== 0) console.error(errors.slice(-8000), output.slice(-3000), root);
      if (actors) {
        console.log('actor_delegations', reviews);
        expect(reviews.sort()).toEqual(expectedReviews);
        expect(shellContexts).toEqual([
          [
            {
              source: 'user',
              text: 'STREAM_PARENT Delegate two release drafts. Prepare notes only. No external publication.',
            },
            { source: 'delegated', text: 'CHILD_A Draft release notes. Do not publish anything.' },
          ],
        ]);
        expect(readFileSync(join(workspace, 'child-input.txt'), 'utf8')).toBe(
          'Child stream fixture input.\n',
        );
      }
      expect(exit).toBe(0);
      console.log(output.trim());
      const evidenceDirectory = process.env.KITE_NATIVE_CHILD_STREAM_EVIDENCE_DIR;
      if (evidenceDirectory) {
        const target = join(evidenceDirectory, protocol);
        mkdirSync(target, { recursive: true });
        for (const name of [
          'driver.stdout.log',
          'driver.stderr.log',
          'child-stream-process.json',
          'child-stream-first.png',
          'child-stream-live.png',
          'child-stream-complete.png',
        ])
          cpSync(join(root, name), join(target, name));
      }
      succeeded = true;
    } finally {
      for (const controller of children.values()) {
        try {
          controller.close();
        } catch {}
      }
      provider.stop(true);
      owner?.capture();
      driver?.kill('SIGKILL');
      if (driver) await driver.exited;
      await owner?.settle(succeeded);
      if (owner?.confirmed && succeeded) rmSync(root, { recursive: true, force: true });
      else
        console.error(
          'native_child_stream_evidence_retained',
          root,
          owner?.metadata,
          owner?.errors,
        );
    }
    expect(owner?.confirmed).toBe(true);
    expect(owner?.errors).toHaveLength(0);
  },
  150000,
);
