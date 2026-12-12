import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import type { ToolDefinition } from '@kite-ai/agent/extensions';
import { createTaskExtension } from '@kite-ai/agent/task';
import type { ModelAdapter, ModelEvent } from '@kite-ai/ai';
import { runServiceProcess } from '../../src/main';

const running = runServiceProcess({
  configure(startup) {
    const host = startup.hostConfiguration as {
      entered: string;
      cancelled: string;
      release: string;
      terminal: string;
      models: string;
    };
    const finish: ModelEvent = {
      type: 'finish',
      reason: 'stop',
      usage: { inputTokens: 1, outputTokens: 1 },
    };
    const call = (name: string, input: unknown): ModelEvent[] => [
      { type: 'tool_call', id: crypto.randomUUID(), name, arguments: JSON.stringify(input) },
      { ...finish, reason: 'tool_calls' },
    ];
    const model = (actor: 'parent' | 'worker' | 'leaf'): ModelAdapter => {
      let calls = 0;
      return {
        async *stream() {
          appendFileSync(host.models, `${actor}:${calls}\n`);
          const stage = calls++;
          const events =
            actor === 'leaf'
              ? stage === 0
                ? call('fixture.hold', {})
                : [finish]
              : actor === 'parent' && stage === 0
                ? [
                    ...call('spawn_agent', {
                      task_name: 'Mail observer',
                      message: 'Original worker waits for mail',
                    }).slice(0, -1),
                    ...call('spawn_agent', {
                      task_name: 'Cleanup owner',
                      message: 'Original leaf owns cleanup',
                      agent_type: 'leaf',
                    }),
                  ]
                : actor === 'parent' && stage === 1
                  ? call('fixture.wait_agent_events', {})
                  : actor === 'worker' && stage === 0
                    ? call('fixture.wait_agent_events', {})
                    : [finish];
          for (const event of events) yield event;
        },
      };
    };
    const hold: ToolDefinition = {
      id: 'fixture.hold',
      version: '1',
      description: 'Owned cancellation cleanup with an explicit release boundary',
      inputSchema: { type: 'object', additionalProperties: false },
      async execute(_input, context) {
        writeFileSync(host.entered, context.executionId);
        if (!context.signal.aborted)
          await new Promise<void>((resolve) => {
            context.signal.addEventListener('abort', () => resolve(), { once: true });
          });
        writeFileSync(host.cancelled, context.executionId);
        while (!existsSync(host.release)) await Bun.sleep(10);
        writeFileSync(host.terminal, context.executionId);
        return { outcome: 'cancelled', content: 'Original owned cleanup confirmed' };
      },
    };
    const observe: ToolDefinition = {
      id: 'fixture.wait_agent_events',
      version: '1',
      description: 'Owned generic mailbox observation for shutdown cancellation',
      inputSchema: { type: 'object', additionalProperties: false },
      async execute(_input, context) {
        // Existing mailbox events are not the shutdown signal. Advance the cursor
        // until the original wait is cancelled or exhausts its fixture budget.
        let afterSeq = '0';
        const deadline = Date.now() + 180000;
        for (;;) {
          context.signal.throwIfAborted();
          const waited = await context.operations.waitAgentEvents!({
            afterSeq,
            waitMs: Math.max(0, deadline - Date.now()),
          });
          if (waited.reason === 'timeout' || Date.now() >= deadline)
            return { outcome: 'succeeded', content: JSON.stringify(waited) };
          afterSeq = waited.nextSeq;
        }
      },
    };
    const tasks = createTaskExtension({
      defaultRole: 'worker',
      presets: ['leaf'],
      roles: [
        { id: 'worker', configurationId: 'worker', description: 'Trusted worker' },
        { id: 'leaf', configurationId: 'leaf', description: 'Trusted leaf' },
      ],
    });
    return {
      model: model('parent'),
      modelId: 'parent',
      modelConcurrency: 1,
      maxConcurrentSubagents: 2,
      extensions: [
        { ...tasks, tools: [...tasks.tools!, hold] },
        { id: 'fixture.shutdown', version: '1', apiMajor: 1, tools: [observe] },
      ],
      childConfigurations: [
        {
          id: 'worker',
          version: '1',
          model: model('worker'),
          modelId: 'worker',
          toolIds: [observe.id, hold.id],
          snapshot: {},
        },
        {
          id: 'leaf',
          version: '1',
          model: model('leaf'),
          modelId: 'leaf',
          toolIds: [hold.id],
          snapshot: {},
        },
      ],
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'fixture' };
        },
      },
    };
  },
});

// This isolated fixture exposes readiness only to its direct incomplete-startup tests.
if (process.env.KITE_SHUTDOWN_FIXTURE_READY)
  writeFileSync(process.env.KITE_SHUTDOWN_FIXTURE_READY, 'startup reader installed');
await running;
