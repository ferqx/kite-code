import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { appendFileSync, existsSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { selectProfile } from '@kite-ai/agent/profile';
import { connectSharedService } from '../../../apps/cli/host/shared-service';
import { buildNativeCandidate } from '../../../apps/desktop/scripts/build-native';
import { routeId } from '../../../apps/service/src/user-configuration';
import { ownedUserConfiguration } from '../../../apps/service/test/fixtures/user-configuration-fixture';
import { sessionTitleInstructions } from '../../../packages/agent/src/business/session-title/title';
import {
  installNativeBundle,
  uninstallNativeBundle,
} from '../../../scripts/release/native-install';
import {
  buildTerminalBundle,
  installedElectronDist,
} from '../../../scripts/release/terminal-bundle';
import { askUserReply } from '../../fixtures/ask-user-reply';
import { privateDirectory, temporaryDirectory } from '../../fixtures/test-filesystem';

test.skipIf(process.platform !== 'darwin')(
  'installed full Native stdin keeps EOF pending and a new CLI process answers exact work once with original IDs and complete semantic text',
  async () => {
    const root = realpathSync(temporaryDirectory('kite-native-stdin-'));
    const diagnostic = `${root}.commands.jsonl`;
    writeFileSync(diagnostic, '', { mode: 0o600 });
    const home = join(root, 'home'),
      workspace = join(home, 'workspace'),
      prefix = join(root, 'installed'),
      socket = join(root, 'daemon.sock');
    privateDirectory(workspace);
    const userConfiguration = ownedUserConfiguration(home);
    const profile = selectProfile({
      dataRoot: join(home, '.kite-code/unified-agent'),
      profile: 'default',
    });
    privateDirectory(profile.profilePath);
    const task = '完整 Native stdin 申请\r\n中🪁';
    const questions = {
      questions: [
        {
          question: 'First?',
          options: [
            { label: 'q1-o2', description: 'Exact label', recommended: true },
            { label: 'Second', description: 'Other' },
            { label: 'Third', description: 'Third choice' },
          ],
        },
        {
          question: 'Free?',
          options: [
            { label: 'One', description: 'One' },
            { label: 'Two', description: 'Two' },
            { label: 'Three', description: 'Three' },
          ],
        },
        {
          question: 'Unicode?',
          options: [
            { label: 'Yes', description: 'Y' },
            { label: 'No', description: 'N' },
            { label: 'Unsure', description: 'Undecided' },
          ],
        },
      ],
    };
    const answers = { q1: 'q1-o1', q2: { text: 'q2-o1' }, q3: { text: '  雪🪁\n第二行  ' } };
    const requests: {
      model: string;
      messages: { role: string; content: string }[];
      tools: { function: { name: string } }[];
    }[] = [];
    let titleCalls = 0;
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as (typeof requests)[number];
        if (
          body.messages.some(
            (message) => message.role === 'system' && message.content === sessionTitleInstructions,
          )
        ) {
          titleCalls++;
          expect(titleCalls).toBe(1);
          expect(body.tools ?? []).toEqual([]);
          const titleUsers = body.messages.filter((message) => message.role === 'user');
          expect(titleUsers).toEqual([{ role: 'user', content: '完整 Native stdin 申请 中🪁' }]);
          const frame = (delta: unknown, finishReason: string | null) =>
            `data: ${JSON.stringify({ id: 'stdin-title', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
          return new Response(
            `${frame({ content: '输入问答' }, null)}${frame({}, 'stop')}data: [DONE]\n\n`,
            { headers: { 'content-type': 'text/event-stream' } },
          );
        }
        requests.push(body);
        const asking = requests.length === 1;
        const frame = (delta: unknown, finishReason: string | null) =>
          `data: ${JSON.stringify({ id: 'native-stdin', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
        return new Response(
          frame(
            asking
              ? {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'original-questions',
                      type: 'function',
                      function: { name: 'ask_user', arguments: JSON.stringify(questions) },
                    },
                  ],
                }
              : { content: 'Finished' },
            null,
          ) +
            frame({}, asking ? 'tool_calls' : 'stop') +
            'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    let installed = false;
    let connection: Awaited<ReturnType<typeof connectSharedService>> | undefined;
    const execute = async (argv: string[], input = '', expectedExit = 0) => {
      const child = Bun.spawn([join(prefix, 'bin/kite'), ...argv], {
        cwd: workspace,
        env: {
          ...userConfiguration.homeEnvironment,
          PATH: '/usr/bin:/bin',
          LANG: 'C.UTF-8',
          BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
        },
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const output = Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
      try {
        child.stdin.write(input);
        child.stdin.end();
        const [code, stdout, stderr] = await output;
        appendFileSync(diagnostic, `${JSON.stringify({ argv, code, stdout, stderr })}\n`);
        if (code !== expectedExit)
          throw Error(
            `native_stdin_exit:${code}; expected:${expectedExit}; diagnostic:${diagnostic}\n${stdout}\n${stderr}`,
          );
        return { stdout, stderr };
      } finally {
        clearTimeout(timer);
        if (child.exitCode === null) {
          child.kill('SIGKILL');
          await output;
        }
      }
    };
    try {
      writeFileSync(
        userConfiguration.path,
        JSON.stringify({
          providers: {
            fixed: {
              type: 'openai-compatible',
              baseURL: `${provider.url.href}v1`,
              models: { fixed: {} },
            },
          },
        }),
        { mode: 0o600 },
      );
      const electronDist = installedElectronDist(resolve(import.meta.dir, '../../..'));
      const terminal = await buildTerminalBundle({
        destination: join(root, 'terminal-source'),
        electronDist,
      });
      const native = await buildNativeCandidate({
        terminalRoot: terminal.root,
        electronDist,
        outdir: join(root, 'native-source'),
      });
      const selected = installNativeBundle({ bundleRoot: native.root, prefix });
      installed = true;
      expect(selected.candidateId).toBe(native.digest);
      rmSync(terminal.root, { recursive: true });
      rmSync(native.root, { recursive: true });
      expect(existsSync(terminal.root)).toBe(false);
      expect(existsSync(native.root)).toBe(false);
      await execute(['server', 'start', '--server', socket, '--workspace', workspace]);
      connection = await connectSharedService({
        profile,
        server: socket,
        workspace,
        requiredCapabilities: ['sessions', 'commands', 'history', 'interactions'],
      });
      expect(connection.bootstrap.buildId).toBe(`native-${native.digest}`);
      expect(connection.bootstrap.profile).toEqual({
        dataRoot: profile.dataRoot,
        name: 'default',
        accessKey: profile.profileAccessKey,
      });
      expect(connection.fixedWorkspace).toBe(workspace);
      expect(connection.bootstrap.dataAvailability).toBe('available');
      if (connection.bootstrap.dataAvailability !== 'available')
        throw Error('native_data_unavailable');
      const storeId = connection.bootstrap.storeId;
      const client = connection.client;
      expect(() => uninstallNativeBundle(prefix)).toThrow('Lock is busy');
      const invalid = '{"q2":{"text":"   "}}\n';
      const first = await execute(
        [
          'run',
          '--model',
          routeId('fixed', 'fixed'),
          '--task',
          task,
          '--workspace',
          workspace,
          '--trust-workspace',
          '--full',
          '--server',
          socket,
        ],
        invalid,
        3,
      );
      const original = JSON.parse(first.stdout.match(/^work intent (.+)$/m)![1]!) as {
        storeId: string;
        sessionId: string;
        commandId: string;
      };
      expect(original.storeId).toBe(storeId);
      expect(requests).toHaveLength(1);
      const browserViews = await client.queryExtension(
        original.sessionId,
        'builtin.browser',
        'browser.view',
        {},
      );
      expect(browserViews.length).toBeLessThanOrEqual(1);
      if (browserViews.length)
        expect(browserViews[0]!.payload).toMatchObject({
          state: 'unavailable',
          error: expect.any(String),
        });
      const expectedNames = [
        'ask_user',
        'read_file',
        'view_images',
        'read_mcp_result',
        'search_tools',
        'call_tool',
        'write_file',
        'edit_file',
        'exec_command',
        'poll_command',
        'terminate_session',
        'load_skill',
        'follow_up_agent',
        'interrupt_agent',
        'list_agents',
        'send_agent_message',
        'spawn_agent',
        'web_fetch',
      ];
      const names = requests[0]!.tools.map((tool) => tool.function.name);
      expect([...names].sort()).toEqual([...expectedNames].sort());
      expect(names).not.toContain('wait_agent');
      const originalUsers = requests[0]!.messages.filter(
        (message) => message.role === 'user' && message.content === task,
      );
      expect(originalUsers).toHaveLength(1);
      expect(originalUsers[0]!.content).toBe(task);
      const request = {
        expectedStoreId: storeId,
        commandId: original.commandId,
        kind: 'run.start',
        modelId: routeId('fixed', 'fixed'),
        content: task,
      };
      const command = await client.getCommand(original.commandId);
      expect(command).toMatchObject({
        id: original.commandId,
        originStoreId: storeId,
        sessionId: original.sessionId,
        kind: 'run.start',
        status: 'applied',
      });
      const receipt = command.receipt;
      if (
        !receipt ||
        typeof receipt !== 'object' ||
        Array.isArray(receipt) ||
        typeof receipt.runId !== 'string'
      )
        throw Error('native_run_receipt_missing');
      const runId = receipt.runId;
      const until = async <T>(read: () => Promise<T>, done: (value: T) => boolean) => {
        const deadline = Date.now() + 10000;
        for (;;) {
          const value = await read();
          if (done(value)) return value;
          if (Date.now() > deadline) throw Error('native_question_delivery_timeout');
          await Bun.sleep(10);
        }
      };
      const run = await until(
        () => client.getRun(runId),
        (value) => !value.isActive,
      );
      expect(run).toMatchObject({
        originStoreId: storeId,
        sessionId: original.sessionId,
        originCommandId: original.commandId,
        status: 'completed',
        isActive: false,
      });
      const cards = (await client.listInteractions(original.sessionId, { storeId, limit: 100 }))
        .interactions;
      expect(cards).toHaveLength(3);
      const keys = cards.map((card) => {
        expect(card).toMatchObject({
          kind: 'question',
          definitionId: 'ask_user',
          originStoreId: storeId,
          sessionId: original.sessionId,
          presentationSessionId: original.sessionId,
          runId,
          state: 'pending',
          answer: null,
          acceptedDecisionRevision: null,
          executionId: cards[0]!.executionId,
        });
        const required = (card.request as { schema: { oneOf: { required: string[] }[] } }).schema
          .oneOf[0]!.required;
        expect(required).toHaveLength(1);
        return required[0]! as keyof typeof answers;
      });
      expect([...keys].sort()).toEqual(['q1', 'q2', 'q3']);
      expect(requests).toHaveLength(2);
      const pending = {
        status: 'pending',
        questions: (['q1', 'q2', 'q3'] as const).map((questionId) => ({
          questionId,
          interactionId: cards[keys.indexOf(questionId)]!.id,
        })),
      };
      expect(
        JSON.parse(requests[1]!.messages.find((message) => message.role === 'tool')!.content),
      ).toEqual(pending);
      const work = [
        'work',
        original.sessionId,
        '--input',
        JSON.stringify(request),
        '--server',
        socket,
      ];
      const empty = await execute(work, '', 3);
      const emptyOutcome = empty.stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
        .find((row) => row.kind === 'work.outcome');
      expect(emptyOutcome).toMatchObject({
        commandId: original.commandId,
        sessionId: original.sessionId,
        storeId,
        status: 'waiting_interaction',
        exitCode: 3,
        run: { id: runId, status: 'completed' },
      });
      for (const card of cards)
        expect(await client.getInteraction(original.sessionId, card.id, { storeId })).toEqual(card);
      expect(await client.getRun(runId)).toEqual(run);
      expect(requests).toHaveLength(2);
      const valid = keys.map((key) => JSON.stringify({ [key]: answers[key] })).join('\n') + '\n';
      const answered = await execute(work, valid + valid);
      const rows = answered.stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(rows.find((row) => row.kind === 'work.outcome')).toMatchObject({
        commandId: original.commandId,
        sessionId: original.sessionId,
        storeId,
        status: 'succeeded',
        exitCode: 0,
        run: { id: runId, status: 'completed' },
      });
      const accepted = rows.filter(
        (row) => row.kind === 'work.event' && row.line.startsWith('answer accepted '),
      );
      expect(accepted).toHaveLength(3);
      const answerIds = accepted.map(
        (row) => row.line.match(/^answer accepted ([^;]+);/)[1] as string,
      );
      expect(new Set(answerIds).size).toBe(3);
      const saved = [];
      const deliveryIds = [];
      for (const [index, card] of cards.entries()) {
        const answerId = answerIds[index]!;
        const decisionRevision = (BigInt(card.revision) + 1n).toString();
        const answerCommand = await client.getCommand(answerId);
        const receipt = answerCommand.receipt as { deliveryCommandId: string };
        expect(typeof receipt.deliveryCommandId).toBe('string');
        deliveryIds.push(receipt.deliveryCommandId);
        expect(answerCommand).toMatchObject({
          id: answerId,
          kind: 'interaction.answer',
          originStoreId: storeId,
          sessionId: original.sessionId,
          status: 'applied',
          receipt: {
            outcome: 'answer_saved',
            interactionId: card.id,
            decisionRevision,
            deliveryCommandId: deliveryIds[index],
          },
        });
        const current = await until(
          () => client.getInteraction(original.sessionId, card.id, { storeId }),
          (item) => item.acceptedDecisionRevision === decisionRevision,
        );
        expect(current).toMatchObject({
          id: card.id,
          executionId: card.executionId,
          attempt: card.attempt,
          runId,
          state: 'answered',
          revision: decisionRevision,
          acceptedDecisionRevision: decisionRevision,
          answer: { kind: 'question', answers: { [keys[index]!]: answers[keys[index]!] } },
        });
        saved.push(current);
      }
      expect(new Set(deliveryIds).size).toBe(3);
      // Internal delivery commands are not public Work lookups. Check the
      // exact receipt linkage in the original daemon's own store.
      const db = new Database(profile.databasePath, { readonly: true });
      try {
        const delivery = db.query(
          'SELECT id,status,origin_store_id,session_id FROM command WHERE id=?',
        );
        for (const id of deliveryIds)
          expect(delivery.get(id)).toEqual({
            id,
            status: 'applied',
            origin_store_id: storeId,
            session_id: original.sessionId,
          });
      } finally {
        db.close();
      }
      expect((await client.getExecution(cards[0]!.executionId)).status).toBe('succeeded');
      const view = await until(
        () => client.getView(original.sessionId),
        (value) => value.runs.every((item) => !item.isActive),
      );
      expect(view.runs.every((item) => item.status === 'completed')).toBe(true);
      expect(view.runs.some((item) => item.id === runId)).toBe(true);
      expect(requests).toHaveLength(view.runs.length + 1);
      const semantic = {
        q1: { questionId: 'q1', question: 'First?', answer: 'q1-o2' },
        q2: { questionId: 'q2', question: 'Free?', answer: answers.q2 },
        q3: { questionId: 'q3', question: 'Unicode?', answer: answers.q3 },
      };
      expect(titleCalls).toBe(1);
      expect(view.session.title).toBe('输入问答');
      const titleIds = ['builtin.session-title/fallback', 'builtin.session-title/generate'];
      const titleExecutions = view.executions.filter((execution) =>
        titleIds.includes(execution.definitionId),
      );
      expect(titleExecutions.map((execution) => execution.definitionId).sort()).toEqual(titleIds);
      expect(
        view.executions.filter(
          (execution) =>
            execution.kind !== 'model' &&
            execution.definitionId !== 'ask_user' &&
            !titleIds.includes(execution.definitionId),
        ),
      ).toEqual([]);
      expect(
        view.executions.filter(
          (execution) => execution.kind === 'model' && execution.runId !== null,
        ),
      ).toHaveLength(requests.length);
      expect(
        view.executions.filter((execution) => execution.definitionId === 'ask_user'),
      ).toHaveLength(1);
      for (const execution of titleExecutions)
        expect(execution).toMatchObject({ kind: 'job', runId: null, status: 'succeeded' });
      const generation = titleExecutions.find(
        (execution) => execution.definitionId === 'builtin.session-title/generate',
      )!;
      const titleModels = view.executions.filter(
        (execution) => execution.kind === 'model' && execution.runId === null,
      );
      expect(titleModels).toHaveLength(1);
      const titleModel = titleModels[0]!;
      expect(titleModel).toMatchObject({
        sessionId: original.sessionId,
        kind: 'model',
        runId: null,
        status: 'succeeded',
        parentExecutionId: generation.id,
        childSessionId: null,
      });
      expect(view.executions.some((execution) => execution.childSessionId !== null)).toBe(false);
      const history = await client.listMessages(original.sessionId, {
        afterSeq: '0',
        upperSeq: view.session.nextSeq,
        limit: 200,
      });
      expect(history.length).toBeLessThan(200);
      expect(JSON.parse(history.find((message) => message.role === 'tool')!.content)).toEqual(
        pending,
      );
      const replies = history.filter((message) => askUserReply(message.content));
      expect(replies).toHaveLength(3);
      for (const [index, card] of cards.entries()) {
        const reply = replies.find(
          (message) => askUserReply(message.content)?.interactionId === card.id,
        )!;
        expect(reply).toMatchObject({
          role: 'user',
          inputKind: 'interaction.answer',
          originCommandId: answerIds[index],
        });
        expect(reply.runId).not.toBe(runId);
        expect(askUserReply(reply.content)).toEqual({
          kind: 'ask_user.reply',
          originRunId: runId,
          interactionId: card.id,
          status: 'answered',
          questions: [semantic[keys[index]!]],
        });
        expect(
          requests.some((request) =>
            request.messages.some(
              (message) => message.role === 'user' && message.content === reply.content,
            ),
          ),
        ).toBe(true);
      }
      const repeated = await execute(work, valid);
      const repeatedRows = repeated.stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(repeatedRows.find((row) => row.kind === 'work.outcome')).toMatchObject({
        commandId: original.commandId,
        status: 'succeeded',
        run: { id: runId, status: 'completed' },
      });
      expect(
        repeatedRows.filter(
          (row) => row.kind === 'work.event' && row.line.startsWith('answer accepted '),
        ),
      ).toHaveLength(0);
      expect(await client.getCommand(original.commandId)).toEqual(command);
      for (const [index, card] of cards.entries())
        expect(await client.getInteraction(original.sessionId, card.id, { storeId })).toEqual(
          saved[index]!,
        );
      expect((await client.getView(original.sessionId)).runs).toEqual(view.runs);
      expect(requests).toHaveLength(view.runs.length + 1);
      expect(titleCalls).toBe(1);
      expect(() => uninstallNativeBundle(prefix)).toThrow('Lock is busy');
    } catch (error) {
      console.error(`native_stdin_diagnostic:${diagnostic}`);
      throw error;
    } finally {
      try {
        await connection?.close();
        if (installed) {
          await execute(['server', 'stop', '--server', socket]);
          const status = await execute(['server', 'status', '--server', socket, '--json']);
          expect(JSON.parse(status.stdout).state).toBe('absent');
          uninstallNativeBundle(prefix);
        }
        rmSync(root, { recursive: true });
      } finally {
        provider.stop(true);
      }
    }
  },
  180000,
);
