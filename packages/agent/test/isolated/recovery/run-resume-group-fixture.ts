import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { ModelAdapter, ModelEvent } from '@kite-ai/ai';
import type {
  AuthorizationRequest,
  Extension,
  JobEvent,
  Json,
  ToolContext,
  ToolResult,
} from '../../../src/extensions';
import type { RuntimeOptions } from '../../../src/runtime';

const finish: ModelEvent = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
export const detachedChildStartupMode = 'group_detached_child_startup';

export function groupOptions(
  directory: string,
  mode: string,
): Pick<
  RuntimeOptions,
  | 'resolveRunConfiguration'
  | 'resolveRecoveryRunConfiguration'
  | 'childConfigurations'
  | 'readMaxConcurrentSubagents'
  | 'permissions'
  | 'resolveChildRunConfiguration'
> {
  const detachedChild = mode === detachedChildStartupMode;
  const childEffect = mode === 'group_approval' || detachedChild;
  const disposed = new Set<string>();
  // Fixed controlled-operation fixture, independent of the builtin Agent tool protocol.
  const delegate = async (input: Json, context: ToolContext): Promise<ToolResult> => {
    const content = (input as { content: string }).content;
    const background = mode === 'group_background_job' && content === 'background';
    const ref = await context.operations.ensure({
      key: `owned-${context.executionId}`,
      request: background
        ? { kind: 'job', definitionId: 'fixture/background', definitionVersion: '1', input: {} }
        : { kind: 'agent', configurationId: 'worker', input: { content } },
      cancellation: background || detachedChild ? 'detached' : 'attached',
    });
    if (background || detachedChild)
      return { outcome: 'succeeded', content: 'Background operation accepted' };
    const result = await context.operations.wait(ref, { signal: context.signal });
    return { outcome: result.status as ToolResult['outcome'], content: 'Controlled child settled' };
  };
  const task: Extension = {
    id: 'fixture.group',
    version: '1',
    apiMajor: 1,
    tools: [
      {
        id: 'fixture_delegate',
        version: '1',
        description: 'Owned recovery fixture',
        inputSchema: {
          type: 'object',
          properties: { content: { type: 'string' } },
          required: ['content'],
          additionalProperties: false,
        },
        recovery: { version: '1' },
        execute: delegate,
        resume: delegate,
      },
    ],
    ...(mode === 'group_background_job'
      ? {
          jobs: [
            {
              id: 'fixture/background',
              version: '1',
              description: 'Owned background operation retaining its child configuration',
              inputSchema: { type: 'object', additionalProperties: false },
              resources: { slot: 'process' as const },
              async start(_input: Json, context: { executionId: string }) {
                appendFileSync(`${directory}/ledger`, `background-start:${context.executionId}\n`);
                return { reference: { executionId: context.executionId } };
              },
              async *observe(): AsyncIterable<JobEvent> {
                appendFileSync(`${directory}/ledger`, 'background-running\n');
                while (!existsSync(`${directory}/release-background`)) await Bun.sleep(5);
                if (disposed.has('one')) throw Error('parent_configuration_disposed');
                appendFileSync(`${directory}/ledger`, 'use-config:one\n');
                yield {
                  type: 'terminal',
                  result: { outcome: 'succeeded', content: 'Owned background operation finished' },
                  supervision: 'ended',
                };
              },
              async cancel() {
                writeFileSync(`${directory}/release-background`, 'true');
                return { status: 'stopped' as const };
              },
              async dispose() {
                appendFileSync(`${directory}/ledger`, 'background-disposed\n');
              },
            },
          ],
        }
      : {}),
  };
  const permissions = {
    async authorize(request: AuthorizationRequest) {
      if (
        mode === 'group_approval' &&
        request.kind === 'tool' &&
        request.definitionId === 'fixture/child-effect'
      )
        return {
          allowed: false,
          revision: '1',
          approval: { request: { description: 'original child effect' } },
        };
      return { allowed: true, revision: '1' };
    },
  };
  const effect: Extension = {
    id: 'group.effect',
    version: '1',
    apiMajor: 1,
    tools: [
      {
        id: 'fixture/child-effect',
        version: '1',
        description: 'owned child ledger',
        inputSchema: { type: 'object' },
        async execute(input) {
          appendFileSync(`${directory}/ledger`, `effect:${JSON.stringify(input)}\n`);
          return { outcome: 'succeeded', content: 'effect complete' };
        },
      },
    ],
  };
  const parent: ModelAdapter = {
    async *stream(request) {
      appendFileSync(`${directory}/ledger`, 'parent-model\n');
      if (request.messages.some((message) => message.role === 'tool')) {
        yield { type: 'text_delta', text: 'parent finished' };
        yield finish;
        return;
      }
      if (detachedChild)
        while (!existsSync(`${directory}/release-detached-child`)) await Bun.sleep(5);
      for (const key of mode === 'group_background_job' || detachedChild
        ? ['one']
        : mode === 'group_queued'
          ? ['one', 'two', 'three', 'four']
          : ['one', 'two', 'three'])
        yield {
          type: 'tool_call',
          id: key,
          name: 'fixture_delegate',
          arguments: JSON.stringify({ content: key }),
        };
      yield { ...finish, reason: 'tool_calls' };
    },
  };
  const child: ModelAdapter = {
    async *stream(request) {
      const key = request.messages.find(
        (message) => message.role === 'user' && message.sourceIds?.[0]?.startsWith('child-start-'),
      )?.content;
      if (!key) throw new Error('original child input unavailable');
      appendFileSync(`${directory}/ledger`, `child-model:${key}\n`);
      if (
        mode === 'group_dynamic' &&
        existsSync(`${directory}/resuming`) &&
        !request.messages.some((message) => message.role === 'tool')
      ) {
        yield {
          type: 'tool_call',
          id: `dynamic-${key}`,
          name: 'fixture/child-effect',
          arguments: JSON.stringify({ key }),
        };
        yield { ...finish, reason: 'tool_calls' };
        return;
      }
      if (childEffect && !request.messages.some((message) => message.role === 'tool')) {
        yield {
          type: 'tool_call',
          id: `effect-${key}`,
          name: 'fixture/child-effect',
          arguments: JSON.stringify({ key }),
        };
        yield { ...finish, reason: 'tool_calls' };
        return;
      }
      if (
        mode === 'group_background_job' &&
        existsSync(`${directory}/resuming`) &&
        key === 'one' &&
        !request.messages.some((message) => message.role === 'tool')
      ) {
        yield {
          type: 'tool_call',
          id: 'background',
          name: 'fixture_delegate',
          arguments: JSON.stringify({ content: 'background' }),
        };
        yield { ...finish, reason: 'tool_calls' };
        return;
      }
      const attempts = readFileSync(`${directory}/ledger`, 'utf8')
        .split('\n')
        .filter((line) => line === `child-model:${key}`).length;
      if (
        !existsSync(`${directory}/resuming`) &&
        (detachedChild ||
          (attempts === 1 &&
            mode !== 'group_approval' &&
            !(mode === 'group_terminal' && key === 'one')))
      ) {
        yield { type: 'text_delta', text: `partial ${key}` };
        await new Promise<void>(() => {});
      } else {
        yield { type: 'text_delta', text: `child ${key} finished` };
        yield finish;
      }
    },
  };
  const configuration = {
    model: parent,
    modelId: 'parent',
    extensions: childEffect ? [task, effect] : [task],
    permissions,
    snapshot: { fixture: 'group-resume', mode },
    maxConcurrentSubagents: mode === 'group_queued' ? 2 : 3,
    ...(mode === 'group_dynamic'
      ? {
          readStepCapabilities: async () => ({
            extensions: [task, effect],
            snapshot: { catalogue: 'dynamic1' },
          }),
        }
      : {}),
  };
  return {
    permissions,
    ...(mode === 'group_approval' ? { readMaxConcurrentSubagents: () => 3 } : {}),
    resolveRunConfiguration: async () => configuration,
    resolveRecoveryRunConfiguration: async () => configuration,
    ...(mode === 'group_background_job'
      ? {
          resolveChildRunConfiguration: async (
            input: Parameters<NonNullable<RuntimeOptions['resolveChildRunConfiguration']>>[0],
          ) => {
            const key = (input.parentExecution.input as { content: string }).content;
            return {
              model: child,
              modelId: 'worker',
              extensions: [task],
              permissions,
              toolIds: ['fixture_delegate'],
              snapshot: { key },
              dispose: async () => {
                disposed.add(key);
                appendFileSync(`${directory}/ledger`, `dispose-config:${key}\n`);
              },
            };
          },
        }
      : {}),
    ...(mode === 'group_dynamic'
      ? {
          resolveChildRunConfiguration: async (
            input: Parameters<NonNullable<RuntimeOptions['resolveChildRunConfiguration']>>[0],
          ) => ({
            model: child,
            modelId: 'worker',
            extensions: [task, effect],
            permissions,
            toolIds: input.parentTools
              .filter((tool) => tool.id === 'fixture/child-effect')
              .map((tool) => tool.id),
            snapshot: { roleToolIds: input.parentTools.map((tool) => tool.id) },
          }),
        }
      : {}),
    childConfigurations: [
      {
        id: 'worker',
        version: '1',
        model: child,
        modelId: 'worker',
        extensions: childEffect ? [task, effect] : [task],
        toolIds: childEffect ? ['fixture/child-effect'] : [],
        snapshot: { worker: true },
      },
    ],
  };
}
