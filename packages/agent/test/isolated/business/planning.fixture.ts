import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelEvent, ModelRequest } from '@kite-ai/ai';
import { createRuntime } from '../../../src';
import { createArtifactStore } from '../../../src/artifacts';
import {
  createPlanningValidation,
  type PlanningOptions,
  type PlanningRunPolicy,
  planningExtensionId,
} from '../../../src/business/planning';
import type { Extension, Json, NecessaryConditions, ToolDefinition } from '../../../src/extensions';
import { createFileTools, createWorkspaceFiles } from '../../../src/files';
import { openSqliteStore } from '../../../src/sqlite';
import type { InteractionAnswer } from '../../../src/storage/types';

export const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
export function call(name: string, input: Json = {}): ModelEvent[] {
  return [
    { type: 'tool_call', id: crypto.randomUUID(), name, arguments: JSON.stringify(input) },
    { ...finish, reason: 'tool_calls' },
  ];
}
export async function eventually<T>(read: () => Promise<T | null>, timeoutMs = 5000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const found = await read();
    if (found !== null) return found;
    if (Date.now() > until) throw new Error('planning_test_timeout');
    await Bun.sleep(5);
  }
}
type Script = (step: number, f: Awaited<ReturnType<typeof fixture>>) => Promise<ModelEvent[]>;
export async function fixture(
  options: PlanningOptions,
  script: Script,
  useConditions = true,
  decorate?: (extension: Extension) => Extension,
  runPolicy?: PlanningRunPolicy,
  afterEvaluation?: (
    args: Parameters<NecessaryConditions['evaluate']>,
    f: Awaited<ReturnType<typeof fixture>>,
  ) => Promise<void>,
  extraExtensions: readonly Extension[] = [],
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-business-planning-')));
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'new' });
  const business = createPlanningValidation(options);
  const files = createWorkspaceFiles({ root });
  const artifacts = createArtifactStore({
    profile: { dataRoot: join(root, 'data'), profile: 'new' },
    store,
  });
  const evaluations: Awaited<ReturnType<NecessaryConditions['evaluate']>>[] = [];
  const modelRequests: ModelRequest[] = [];
  let steps = 0,
    effects = 0,
    jobStarts = 0;
  const model: ModelAdapter = {
    async *stream(request, { signal }) {
      signal.throwIfAborted();
      modelRequests.push(request);
      for (const event of await script(steps++, f)) yield event;
    },
  };
  const effect: ToolDefinition = {
    id: 'fixture.effect',
    version: '3',
    description: 'Actual harmless effect',
    inputSchema: { type: 'object' },
    async execute(input) {
      const value = input as Record<string, Json>;
      effects++;
      return {
        outcome:
          value.status === 'failed'
            ? 'failed'
            : value.status === 'unknown'
              ? 'outcome_unknown'
              : 'succeeded',
        content: 'actual receipt',
      };
    },
  };
  const runtime = createRuntime({
    store,
    artifacts,
    model,
    modelId: 'fixed',
    modelConcurrency: 1,
    extensions: [
      decorate ? decorate(business.extension) : business.extension,
      {
        id: 'fixture',
        version: '1',
        apiMajor: 1,
        tools: [
          effect,
          ...createFileTools(files),
          {
            id: 'fixture.publish',
            version: '1',
            description: 'Actual scoped Artifact',
            inputSchema: { type: 'object' },
            async execute(input, context) {
              const ref = await context.artifacts!.publish({
                key: 'json',
                content: new TextEncoder().encode(JSON.stringify(input)),
                mediaType: 'application/json',
              });
              return { outcome: 'succeeded', content: 'published', artifactRefs: [ref] };
            },
          },
          {
            id: 'fixture.launch',
            version: '1',
            description: 'Actual parent Tool for a finite ordinary Job',
            inputSchema: { type: 'object' },
            async execute(_input, context) {
              const operation = await context.operations.ensure({
                key: 'job-proof',
                request: {
                  kind: 'job',
                  definitionId: 'fixture.job',
                  definitionVersion: '1',
                  input: {},
                },
              });
              const execution = await context.operations.wait(operation);
              return {
                outcome: 'succeeded',
                content: 'Job observed',
                details: { executionId: execution.id },
              };
            },
          },
        ],
        jobs: [
          {
            id: 'fixture.job',
            version: '1',
            description: 'Harmless finite ordinary Job',
            inputSchema: { type: 'object' },
            async start() {
              jobStarts++;
              return { reference: {} };
            },
            async *observe() {
              yield {
                type: 'terminal',
                supervision: 'ended',
                result: { outcome: 'succeeded', content: 'Actual Job receipt' },
              } as const;
            },
            async cancel() {
              return { status: 'already_finished' as const };
            },
            async dispose() {},
          },
        ],
      },
      ...extraExtensions,
    ],
    permissions: {
      async authorize() {
        return { allowed: true, revision: 'host-1' };
      },
    },
    initializeRunRequirements: (input) => business.initializeRequirements(input, runPolicy),
    ...(useConditions
      ? {
          conditions: {
            async evaluate(...args: Parameters<NecessaryConditions['evaluate']>) {
              const result = await business.conditions.evaluate(...args);
              evaluations.push(result);
              await afterEvaluation?.(args, f);
              return result;
            },
          },
        }
      : {}),
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const base = { expectedStoreId, sessionId: 's', subjectId: 'user' };
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    rootUri: pathToFileURL(root).href,
    name: 'temporary',
  });
  await runtime.createSession({
    ...base,
    commandId: 'create',
    workspaceId: 'w',
    title: 'business',
  });
  const f = {
    root,
    files,
    store,
    runtime,
    business,
    evaluations,
    modelRequests,
    base,
    get jobStarts() {
      return jobStarts;
    },
    get effects() {
      return effects;
    },
    get steps() {
      return steps;
    },
    async record(key: string) {
      return store.getExtensionRecord({ sessionId: 's', extensionId: planningExtensionId, key });
    },
    async planRef(plan: Record<string, Json>): Promise<string> {
      for (const row of (await store.listExecutions('s')).reverse()) {
        const data = (row.result as { details?: Record<string, Json> } | null)?.details;
        const original = (data?.current ?? data) as Record<string, Json> | undefined;
        if (
          row.status === 'succeeded' &&
          typeof data?.plan_ref === 'string' &&
          original?.planId === plan.planId &&
          original?.version === plan.version &&
          original?.digest === plan.digest
        )
          return data.plan_ref;
      }
      throw Error('fixture_exact_plan_reference_missing');
    },
    async progressRef(revision: string | null): Promise<string | null> {
      if (revision === null) return null;
      for (const row of (await store.listExecutions('s')).reverse()) {
        const data = (row.result as { details?: Record<string, Json> } | null)?.details;
        const original = (data?.progress ?? data) as Record<string, Json> | undefined;
        if (
          row.status === 'succeeded' &&
          typeof data?.progress_ref === 'string' &&
          original?.revision === revision
        )
          return data.progress_ref;
      }
      throw Error('fixture_exact_progress_reference_missing');
    },
    async runId() {
      return (await store.listExecutions('s')).find((x) => x.runId !== null)!.runId!;
    },
    async submit(commandId = 'work') {
      return runtime.submitCommand({
        ...base,
        commandId,
        request: { kind: 'run.start', content: '新任务：explicit business task' },
      });
    },
    async done(commandId = 'work', timeoutMs = 5000) {
      const command = await runtime.waitForCommand(commandId, { timeoutMs });
      return store.getRun((command.receipt as { runId: string }).runId);
    },
    async pending(timeoutMs?: number) {
      return eventually(
        async () =>
          (await runtime.listInteractions({ expectedStoreId, sessionId: 's', state: 'pending' }))
            .interactions[0] ?? null,
        timeoutMs,
      );
    },
    async answer(answer: InteractionAnswer) {
      const card = await f.pending();
      await runtime.answerInteraction({
        ...base,
        commandId: `answer-${card.id}`,
        presentationSessionId: 's',
        interactionId: card.id,
        expectedRevision: card.revision,
        answer,
      });
      return card;
    },
    async close() {
      await runtime.close();
      await files.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
  return f;
}
export const plan = (version: number | null) => ({
  planId: 'p',
  expectedVersion: version,
  title: 'Plan',
  body: 'Harmless precise task',
  steps: [{ id: 'a', title: 'effect' }],
});
export const modelPlan = (_version: number | null) => ({
  plan_id: 'p',
  title: 'Plan',
  body: 'Harmless precise task',
  steps: [{ id: 'a', title: 'effect' }],
});

const attachmentPlanBody = '精确原计划\r\n"完整正文'.repeat(5000);
export const attachmentPlanScript: Script = async (step, f) => {
  if (step === 0) return call('write_plan', { ...modelPlan(null), body: attachmentPlanBody });
  if (step === 1) {
    const current = (await f.record('plan.current'))!.value as Record<string, Json>;
    return call('request_plan_review', {
      plan_ref: await f.planRef({
        planId: current.planId!,
        version: current.version!,
        digest: current.digest!,
      }),
    });
  }
  if (step === 2) return call('fixture.effect');
  return [finish];
};
