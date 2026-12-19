import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import type { Json, ToolDefinition } from '@kite-ai/agent/extensions';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createTaskExtension } from '@kite-ai/agent/task';
import type { ModelAdapter, ModelRequest, ModelUsage } from '@kite-ai/ai';
import { createLiveModelFixture } from './live-model-fixture';

const slots = ['east', 'west'] as const;
type Slot = (typeof slots)[number];
const facts: Record<Slot, string> = {
  east: 'EAST=zircon-7481',
  west: 'WEST=mallow-9362',
};
const subjectId = 'collaboration-wait-fixture';
const auditPrompt =
  '请安排两个子 Agent 分别核对 east.txt 和 west.txt 的库存记录，等两边都核对完，告诉我各自的库存记录。';
type Variant = 'natural-before' | 'natural-after';

function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw Error(reason);
}

function object(value: unknown): Record<string, Json> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, Json>)
    : {};
}

function gate() {
  let release!: () => void;
  const ready = new Promise<void>((done) => {
    release = done;
  });
  return { ready, release };
}

async function waitForGate(gate: Promise<void>, signal: AbortSignal) {
  signal.throwIfAborted();
  let onAbort!: () => void;
  try {
    await Promise.race([
      gate,
      new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

function totals(rows: readonly (ModelUsage | undefined)[]) {
  const sum = (key: 'inputTokens' | 'outputTokens' | 'cachedInputTokens' | 'totalTokens') =>
    rows.every((usage) => typeof usage?.[key] === 'number')
      ? rows.reduce((count, usage) => count + usage![key]!, 0)
      : null;
  return {
    requests: rows.length,
    completeUsageRows: rows.filter((usage) => typeof usage?.totalTokens === 'number').length,
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    cachedInputTokens: sum('cachedInputTokens'),
    totalTokens: sum('totalTokens'),
  };
}

async function run(output: string, variant: Variant, revision: string) {
  mkdirSync(output, { mode: 0o700 });
  const root = realpathSync(output);
  const workspace = join(root, 'workspace');
  mkdirSync(workspace, { mode: 0o700 });
  for (const slot of slots) writeFileSync(join(workspace, `${slot}.txt`), `${facts[slot]}\n`);
  const requests = new Map<
    string,
    { sessionId: string; runId: string | null; usage?: ModelUsage; request: ModelRequest }
  >();
  const dispatches: { physicalIndex: number; requestId: string | null; atMs: number }[] = [];
  const stages: Record<string, number> = {};
  const stage = () => Date.now() - started;
  const started = Date.now();
  const lifecycle = new AbortController();
  const live = await createLiveModelFixture({
    requestLimit: 28,
    timeoutMs: 180_000,
    requestTimeoutMs: 35_000,
    signal: lifecycle.signal,
    beforeWireRequest({ physicalIndex, requestId }) {
      dispatches.push({ physicalIndex, requestId, atMs: stage() });
    },
  });
  const profile = { dataRoot: join(root, 'data'), profile: 'wait-comparison' };
  const store = await openSqliteStore(profile);
  const identity = {
    expectedStoreId: (await store.getMetadata()).storeId,
    sessionId: 'root',
    subjectId,
  };
  const releases = { east: gate(), west: gate() };
  const children = new Map<
    Slot,
    { sessionId: string; readExecutionId: string; runId: string | undefined }
  >();
  const reader: ToolDefinition = {
    id: 'fixture.inventory-read',
    version: '1',
    model: { name: 'read_inventory' },
    description:
      'Read the inventory record in east.txt or west.txt. Select the corresponding slot.',
    inputSchema: {
      type: 'object',
      properties: { slot: { type: 'string', enum: [...slots] } },
      required: ['slot'],
      additionalProperties: false,
    },
    async execute(input, context) {
      const slot = slots.find((candidate) => candidate === object(input).slot);
      if (!slot)
        return {
          outcome: 'failed',
          content: 'Select the slot corresponding to east.txt or west.txt.',
        };
      if (context.sessionId !== 'root') {
        if (!children.has(slot)) {
          children.set(slot, {
            sessionId: context.sessionId,
            readExecutionId: context.executionId,
            runId: context.runId ?? undefined,
          });
          stages[`${slot}ReadEntered`] = stage();
        }
        await waitForGate(releases[slot].ready, AbortSignal.any([context.signal, live.signal]));
      }
      return {
        outcome: 'succeeded',
        content: readFileSync(join(workspace, `${slot}.txt`), 'utf8'),
      };
    },
  };
  const task = createTaskExtension({
    roles: [
      { id: 'general', configurationId: 'general', description: 'Independent inventory auditor.' },
    ],
  });
  const model: ModelAdapter = {
    describeRequest: live.model.describeRequest?.bind(live.model),
    async *stream(request, context) {
      const execution = await store.getExecution(request.requestId);
      check(execution?.kind === 'model', 'provider_request_identity_unconfirmed');
      const item = {
        sessionId: execution.sessionId,
        runId: execution.runId,
        request,
        usage: undefined as ModelUsage | undefined,
      };
      requests.set(request.requestId, item);
      for await (const event of live.model.stream(request, context)) {
        if (event.type === 'finish') item.usage = event.usage;
        yield event;
      }
    },
  };
  const permissions = {
    authorize: async () => ({ allowed: true as const, revision: 'owned-inventory-fixture' }),
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model,
    modelId: live.modelId,
    modelConcurrency: 4,
    extensions: [{ id: 'fixture.inventory', version: '1', apiMajor: 1, tools: [reader] }, task],
    permissions,
    afterTurn: permissions,
    childConfigurations: [
      {
        id: 'general',
        version: '1',
        model,
        modelId: live.modelId,
        toolIds: [reader.id],
        snapshot: {},
      },
    ],
  });
  async function until<T>(probe: () => Promise<T | undefined>, reason: string, budgetMs = 35_000) {
    const untilTime = Date.now() + budgetMs;
    for (;;) {
      live.signal.throwIfAborted();
      const item = await probe();
      if (item !== undefined) return item;
      check(Date.now() < untilTime, reason);
      const view = await store.getView('root');
      check(
        view.runs.every((run) => run.isActive || run.status === 'completed'),
        `root_run_${view.runs.find((run) => !run.isActive && run.status !== 'completed')?.status}`,
      );
      await delay(100, undefined, { signal: live.signal });
    }
  }
  const originalCarrier = async (slot: Slot) =>
    (await store.listExecutions('root')).find(
      (row) => row.kind === 'job' && row.childSessionId === children.get(slot)?.sessionId,
    );

  let failure: string | undefined;
  let verification: Record<string, unknown> = {};
  try {
    await runtime.createWorkspace({
      expectedStoreId: identity.expectedStoreId,
      id: 'audit',
      name: 'Synthetic inventory audit',
      rootUri: pathToFileURL(workspace).href,
    });
    await runtime.createSession({
      ...identity,
      commandId: 'create',
      workspaceId: 'audit',
      title: 'Inventory audit',
    });
    await runtime.submitCommand({
      ...identity,
      commandId: 'audit',
      request: { kind: 'run.start', content: auditPrompt },
    });
    const firstWait = await until(async () => {
      const row = (await store.listExecutions('root')).find(
        (entry) =>
          entry.definitionId === 'task.events' &&
          (entry.status === 'dispatching' || entry.status === 'running'),
      );
      return row && children.size === 2 ? row : undefined;
    }, 'both_original_children_and_wait_not_reached');
    stages.firstWaitObserved = stage();
    check(new Set([...children.values()].map((child) => child.sessionId)).size === 2, 'same_child');
    await delay(72_000, undefined, { signal: live.signal });
    stages.eastReleased = stage();
    releases.east.release();
    const east = await until(async () => {
      const carrier = await originalCarrier('east');
      return carrier?.status === 'succeeded' ? carrier : undefined;
    }, 'east_terminal_not_reached');
    stages.eastTerminalObserved = stage();
    await delay(10_000, undefined, { signal: live.signal });
    stages.westReleased = stage();
    releases.west.release();
    const west = await until(async () => {
      const carrier = await originalCarrier('west');
      return carrier?.status === 'succeeded' ? carrier : undefined;
    }, 'west_terminal_not_reached');
    stages.westTerminalObserved = stage();
    const parent = await until(async () => {
      const view = await store.getView('root');
      return view.runs.length && view.runs.every((run) => !run.isActive) ? view : undefined;
    }, 'parent_final_reply_not_reached');
    const carriers = await Promise.all([originalCarrier('east'), originalCarrier('west')]);
    const carrierResults = [east, west].map((item) => object(item.result).content);
    const final =
      parent.messages.filter((message) => message.role === 'assistant').at(-1)?.content ?? '';
    const executions = await store.listExecutions('root');
    const waits = executions.filter((item) => item.definitionId === 'task.events');
    const waitInputs = waits.map((item) => item.input);
    const waitReasons = waits.map((item) => object(object(item.result).details).reason ?? null);
    const before = stages.firstWaitObserved!;
    const parentDispatches = dispatches.filter(
      (entry) => entry.requestId && requests.get(entry.requestId)?.sessionId === 'root',
    );
    const parentRequestsWhileQuiet = parentDispatches.filter(
      (entry) => entry.atMs > before && entry.atMs < stages.eastReleased!,
    ).length;
    const parentRequestsWhileWaiting = parentDispatches.filter(
      (entry) => entry.atMs > before && entry.atMs < stages.westReleased!,
    ).length;
    const accepted = carriers.map((carrier) => carrier?.resultAcceptance);
    const finalModelInput = [...requests.values()]
      .filter((item) => item.sessionId === 'root')
      .at(-1)?.request;
    verification = {
      parentRunCount: parent.runs.length,
      parentFinished: parent.runs[0]?.status === 'completed',
      exactChildReports: slots.every((slot, index) =>
        String(carrierResults[index]).includes(facts[slot]),
      ),
      exactFinalFacts: slots.every((slot) => final.includes(facts[slot])),
      sourceAcceptance: accepted,
      finalRequestSawBothReports: accepted.every(
        (item) =>
          item?.sourceId &&
          finalModelInput?.messages.some((message) => message.sourceIds?.includes(item.sourceId)),
      ),
      parentRequestsWhileQuiet,
      parentRequestsWhileWaiting,
      waitInputs,
      waitReasons,
      waitCalls: waits.length,
      parentReadCalls: executions.filter((item) => item.definitionId === reader.id).length,
      failedParentReads: executions.filter(
        (item) => item.definitionId === reader.id && item.status === 'failed',
      ).length,
      listCalls: executions.filter((item) => item.definitionId === 'task.list').length,
      firstWaitExecutionId: firstWait.id,
      reportStaggerMs: stages.westTerminalObserved! - stages.eastTerminalObserved!,
    };
    check(
      verification.parentRunCount === 1 && verification.parentFinished,
      'original_parent_not_completed_once',
    );
    check(
      verification.exactChildReports &&
        verification.exactFinalFacts &&
        verification.finalRequestSawBothReports,
      'both_actual_child_results_not_verified',
    );
    check(
      stages.westReleased! - stages.eastTerminalObserved! >= 10_000,
      'results_not_deliberately_staggered',
    );
    if (variant === 'natural-after') {
      check(
        parentRequestsWhileWaiting === 0 && waits.length === 1 && waitReasons[0] === 'completed',
        'managed_wait_reentered_parent_model',
      );
    }
  } catch (error) {
    // Keep the local fixed check label only. Transport details may contain secrets.
    failure =
      error instanceof Error && /^[a-z0-9_]+$/.test(error.message)
        ? error.message
        : error instanceof Error
          ? error.name
          : 'live_wait_failed';
  } finally {
    lifecycle.abort();
    for (const slot of slots) releases[slot].release();
    const actual = await Promise.all(
      dispatches.map(async (entry) => {
        const request = entry.requestId ? requests.get(entry.requestId) : undefined;
        const persisted = entry.requestId ? await store.getExecution(entry.requestId) : undefined;
        const providerUsage = request?.usage;
        return {
          ...entry,
          sessionId: request?.sessionId ?? null,
          runId: request?.runId ?? null,
          status: live.wire[entry.physicalIndex]?.status,
          transportFailure: live.wire[entry.physicalIndex]?.transportFailure,
          modelUsageMatchesStore: Boolean(
            providerUsage && isDeepStrictEqual(providerUsage, object(persisted?.result).usage),
          ),
          usage: providerUsage,
        };
      }),
    );
    await runtime.close();
    const parent = actual.filter((entry) => entry.sessionId === 'root');
    const child = actual.filter((entry) => entry.sessionId !== 'root' && entry.sessionId !== null);
    const accountingComplete =
      actual.length > 0 &&
      actual.length ===
        actual.filter(
          (entry) =>
            entry.sessionId !== null && entry.status === 200 && entry.modelUsageMatchesStore,
        ).length &&
      new Set(actual.map((entry) => entry.requestId)).size === actual.length;
    const report = {
      variant,
      revision,
      userMessage: auditPrompt,
      taskSha256: createHash('sha256')
        .update(auditPrompt + JSON.stringify(facts))
        .digest('hex'),
      model: live.metadata,
      node: process.versions.bun,
      platform: `${process.platform}-${process.arch}`,
      failure: failure ?? (accountingComplete ? null : 'provider_accounting_incomplete'),
      parent: totals(parent.map((item) => item.usage)),
      children: totals(child.map((item) => item.usage)),
      accountingComplete,
      stages,
      verification,
      physicalRequests: actual,
      providerAttempts: live.attemptFailures,
    };
    writeFileSync(join(root, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, {
      mode: 0o600,
    });
    console.log(
      JSON.stringify({
        variant,
        model: live.metadata.model,
        failure: report.failure,
        parent: report.parent,
        children: report.children,
        stages,
        verification,
      }),
    );
    if (report.failure) process.exitCode = 1;
  }
}

if (import.meta.main) {
  const [output, variant, revision] = process.argv.slice(2);
  check(process.env.KITE_RUN_LIVE_COLLABORATION === '1', 'live_collaboration_requires_opt_in');
  check(
    output &&
      isAbsolute(output) &&
      !existsSync(output) &&
      (variant === 'natural-before' || variant === 'natural-after') &&
      revision &&
      /^[a-f0-9][a-f0-9+.:-]{6,110}$/.test(revision),
    'absolute_unused_output_variant_and_source_revision_required',
  );
  await run(output, variant, revision);
}
