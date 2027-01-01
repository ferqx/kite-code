import { appendFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { JobDefinition, Permissions, ToolDefinition } from '@kite-ai/agent/extensions';
import { selectProfile } from '@kite-ai/agent/profile';
import type { ModelAdapter, ModelEvent } from '@kite-ai/ai';
import { runServiceProcess } from '@kite-ai/service/main';
import { createDefaultProcessConfiguration } from '../../../service/src/configuration';

const finish = (reason: 'stop' | 'tool_calls'): ModelEvent => ({
  type: 'finish',
  reason,
  usage: { inputTokens: 1, outputTokens: 1 },
});
const tasks = new Set([
  'Original live task',
  'Guidance during model',
  'Guidance during tool',
  'Original cancellable task',
  'Queued after stop',
]);

await runServiceProcess({
  configure(startup, { subjectId }) {
    const profile = selectProfile(startup.profile);
    const root = dirname(profile.dataRoot);
    const record = (event: object) =>
      appendFileSync(join(root, 'service.jsonl'), `${JSON.stringify(event)}\n`);
    const waitForRelease = async (name: string, signal?: AbortSignal) => {
      while (!existsSync(join(root, name))) {
        signal?.throwIfAborted();
        await Bun.sleep(10);
      }
    };
    const job: JobDefinition = {
      id: 'fixture.hold.job',
      version: '1',
      description: 'An isolated gate controlled by the PTY test',
      inputSchema: { type: 'object' },
      async start(input) {
        const { mode } = input as { mode: string };
        record({ job: mode });
        return { reference: mode };
      },
      async *observe(handle) {
        await waitForRelease(`release-${handle.reference}`);
        yield {
          type: 'terminal',
          result: { outcome: 'succeeded', content: 'gate released' },
          supervision: 'ended',
        };
      },
      async cancel(handle) {
        record({ cancel: handle.reference });
        await waitForRelease(`release-${handle.reference}`);
        return { status: 'stopped' };
      },
      async dispose() {},
    };
    const tools: ToolDefinition[] = [
      {
        id: 'fixture.hold',
        version: '1',
        description: 'Test-owned hold',
        inputSchema: {
          type: 'object',
          properties: { mode: { enum: ['tool', 'cancel'] } },
          required: ['mode'],
        },
        async execute(input, context) {
          const { mode } = input as { mode: string };
          const operation = await context.operations.ensure({
            key: `held-original-${mode}`,
            request: { kind: 'job', definitionId: job.id, definitionVersion: '1', input },
          });
          try {
            await context.operations.wait(operation, { signal: context.signal });
          } catch (error) {
            await waitForRelease(`release-${mode}`);
            throw error;
          }
          return { outcome: 'succeeded', content: 'Original held tool result' };
        },
      },
      {
        id: 'fixture.approval',
        version: '1',
        description: 'Test-owned human approval',
        inputSchema: { type: 'object' },
        async execute() {
          record({ effect: 'approval tool executed' });
          return { outcome: 'succeeded', content: 'approval tool executed' };
        },
      },
    ];
    const model: ModelAdapter = {
      async *stream(request, { signal }) {
        const user = request.messages
          .filter(({ role, content }) => role === 'user' && tasks.has(content))
          .at(-1)?.content;
        const results = request.messages.flatMap((message) =>
          message.role === 'tool' ? [message.toolCallId] : [],
        );
        record({ user, results, requestId: request.requestId });
        if (user === 'Original live task') {
          yield { type: 'text_delta', text: 'Original model stream is active' };
          await waitForRelease('release-model', signal);
        }
        if (user === 'Guidance during model' || user === 'Original cancellable task') {
          const mode = user === 'Guidance during model' ? 'tool' : 'cancel';
          const id = `hold-${mode}`;
          if (!results.includes(id)) {
            yield {
              type: 'tool_call',
              id,
              name: 'fixture.hold',
              arguments: JSON.stringify({ mode }),
            };
            yield finish('tool_calls');
            return;
          }
        }
        if (user === 'Guidance during tool' && !results.includes('original-approval')) {
          yield {
            type: 'tool_call',
            id: 'original-approval',
            name: 'fixture.approval',
            arguments: '{}',
          };
          yield finish('tool_calls');
          return;
        }
        yield {
          type: 'text_delta',
          text:
            user === 'Queued after stop' ? 'Successor completed' : 'Original response completed',
        };
        yield finish('stop');
      },
    };
    const permissions: Permissions = {
      async authorize(request) {
        return request.definitionId === 'fixture.approval'
          ? {
              allowed: false,
              revision: 'fixture',
              approval: { request: { title: 'Original approval' } },
            }
          : { allowed: true, revision: 'fixture' };
      },
    };
    const configuration = createDefaultProcessConfiguration({
      profile,
      observerSubjectId: subjectId,
      userConfigurationPath: join(root, 'user.jsonc'),
      localCodex: false,
    });
    const resolve = configuration.resolveRunConfiguration!;
    return {
      ...configuration,
      extensions: [
        ...(configuration.extensions ?? []),
        { id: 'fixture', version: '1', apiMajor: 1, tools, jobs: [job] },
      ],
      async resolveRunConfiguration(input) {
        const binding = await resolve(input);
        return {
          ...binding,
          model,
          permissions,
          readStepCapabilities: undefined,
          toolIds: tools.map(({ id }) => id),
        };
      },
    };
  },
});
