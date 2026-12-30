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
import { pathToFileURL } from 'node:url';
import { decodeShellProcessEvidence, shellProcessEvidenceEnded } from '@kite-ai/agent/jobs/shell';
import { selectProfile } from '@kite-ai/agent/profile';
import { type BackgroundExecutionItem, createClient, ExecutionOutputPages } from '@kite-ai/client';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { launchPairedService } from '../../src/paired';
import { routeId } from '../../src/user-configuration';
import {
  buildMixedShellSupervisor,
  type MixedShellLedger,
  writeMixedShellScript,
} from './multi-session-shell-load.shared';
import type { LoadTelemetry } from './multi-session-stream-load.types';

const nativeTest = process.platform === 'darwin' ? test : test.skip;
async function until(read: () => boolean | Promise<boolean>, name: string, ms = 20000) {
  const end = Date.now() + ms;
  while (!(await read())) {
    if (Date.now() > end) throw Error(`mixed_shell_deadline:${name}`);
    await Bun.sleep(30);
  }
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const percentile = (values: number[], p: number) =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))] ??
  0;
type ModelProofRow = {
  id: string;
  session_id: string;
  run_id: string;
  adapter_id: string;
  definition_version: string;
  origin_store_id: string;
  origin_command_id: string;
  root_work_command_id: string;
  state: string;
  dispatched: number;
  dispatch_authorization_json: string | null;
  result_json: string;
  decision_source_json: string;
};
function provePendingInputRecomputation(
  db: Database,
  executionId: string,
  expectedStoreId: string,
) {
  const original = db.query('SELECT * FROM execution WHERE id=?').get(executionId) as ModelProofRow;
  expect(original.origin_store_id).toBe(expectedStoreId);
  expect(original.state).toBe('failed');
  expect(original.dispatched).toBe(0);
  expect(original.dispatch_authorization_json).toBeNull();
  expect(JSON.parse(original.result_json)).toEqual({
    code: 'input_pending',
    incomplete: true,
    content: '',
    reasoning: '',
  });
  const events = (id: string, type: string) =>
    db
      .query('SELECT cursor FROM change_event WHERE object_id=? AND type=? ORDER BY cursor')
      .all(id, type) as { cursor: number }[];
  expect(events(executionId, 'execution.dispatching')).toEqual([]);
  const finished = events(executionId, 'execution.finished');
  expect(finished).toHaveLength(1);
  const originalSource = JSON.parse(original.decision_source_json) as {
    sourceIds: string[];
    continuation: { contextSelectionId: string };
  };
  const successors = db
    .query(
      "SELECT * FROM execution WHERE run_id=? AND session_id=? AND origin_store_id=? AND origin_command_id=? AND root_work_command_id=? AND adapter_id=? AND definition_version=? AND kind='model' AND state='succeeded' AND dispatched=1 AND id<>?",
    )
    .all(
      original.run_id,
      original.session_id,
      original.origin_store_id,
      original.origin_command_id,
      original.root_work_command_id,
      original.adapter_id,
      original.definition_version,
      executionId,
    ) as ModelProofRow[];
  for (const successor of successors) {
    const planned = events(successor.id, 'execution.planned');
    if (planned.length !== 1 || planned[0]!.cursor <= finished[0]!.cursor) continue;
    const source = JSON.parse(successor.decision_source_json) as { sourceIds: string[] };
    const addedReports = source.sourceIds.filter((id) => {
      if (originalSource.sourceIds.includes(id)) return false;
      const report = db
        .query(
          "SELECT c.id FROM context_snapshot c JOIN execution e ON e.id=c.execution_id WHERE c.id=? AND c.kind='result_ref' AND c.session_id=? AND c.selection_id=? AND c.origin_store_id=? AND c.result_revision=e.result_revision AND e.kind='job' AND e.adapter_id='agent/worker' AND e.session_id=? AND e.root_work_command_id=? AND e.child_session_id IS NOT NULL AND e.state IN('succeeded','cancelled')",
        )
        .get(
          id,
          original.session_id,
          originalSource.continuation.contextSelectionId,
          original.origin_store_id,
          original.session_id,
          original.root_work_command_id,
        );
      const included = events(id, 'context.result_included');
      return (
        report &&
        included.length === 1 &&
        included[0]!.cursor > finished[0]!.cursor &&
        included[0]!.cursor < planned[0]!.cursor
      );
    });
    if (!addedReports.length) continue;
    const dispatched = events(successor.id, 'execution.dispatching');
    const completed = events(successor.id, 'execution.finished');
    expect(dispatched).toHaveLength(1);
    expect(completed).toHaveLength(1);
    expect(dispatched[0]!.cursor).toBeGreaterThan(planned[0]!.cursor);
    expect(completed[0]!.cursor).toBeGreaterThan(dispatched[0]!.cursor);
    return {
      executionId,
      runId: original.run_id,
      sessionId: original.session_id,
      reason: 'input_pending',
      dispatchEvents: 0,
      finishedCursor: finished[0]!.cursor,
      successorExecutionId: successor.id,
      successorPlannedCursor: planned[0]!.cursor,
      successorCompletedCursor: completed[0]!.cursor,
      addedReports,
    };
  }
  throw Error(`mixed_shell_unproved_input_deferral:${executionId}`);
}
async function descriptors(pid: number) {
  const child = Bun.spawn(['lsof', '-a', '-p', String(pid), '-Ff'], {
    stdout: 'pipe',
    stderr: 'ignore',
  });
  const text = await new Response(child.stdout).text();
  await child.exited;
  return text.split('\n').filter((line) => /^f[0-9]+$/.test(line)).length;
}
function provider(shellCommand: (label: string) => string, slots: number) {
  const active = new Map<string, { ticks: number; finish(): void }>();
  const cancelled = new Set<string>();
  let peak = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 120,
    async fetch(request) {
      const body = (await request.json()) as {
        model: string;
        messages: { role: string; content: unknown }[];
      };
      const text = JSON.stringify(body.messages);
      const root = text.match(/MIXED_ROOT_(\d)/)?.[1];
      const child = text.match(/MIXED_CHILD_(\d)_(\d)/);
      if (root === undefined) return new Response('invalid fixture root', { status: 400 });
      const isChild = body.model === 'mixed-child';
      const label = isChild ? `child-${child?.[1]}-${child?.[2]}` : `root-${root}`;
      const chunk = (delta: unknown, finishReason: string | null = null) =>
        `data: ${JSON.stringify({ id: label, object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
      if (!body.messages.some((message) => message.role === 'tool')) {
        const calls = [
          {
            name: 'exec_command',
            args: { cmd: shellCommand(label), background: true },
          },
          ...(!isChild
            ? Array.from({ length: 3 }, (_, i) => ({
                name: 'spawn_agent',
                args: {
                  task_name: `Mixed child ${root}-${i}`,
                  message: `MIXED_ROOT_${root} MIXED_CHILD_${root}_${i}`,
                },
              }))
            : []),
        ];
        const toolCalls = calls.map((call, index) => ({
          index,
          id: `call-${label}-${index}`,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.args) },
        }));
        return new Response(
          `${chunk({ role: 'assistant', tool_calls: toolCalls })}${chunk({}, 'tool_calls')}data: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }
      // Default-four case deliberately releases parent Model permits so all child Shell requests can reach process admission.
      if (slots === 4 && !isChild)
        return new Response(
          `${chunk({ content: 'Required children still own their work.' })}${chunk({}, 'stop')}data: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      let timer: ReturnType<typeof setInterval> | undefined,
        ended = false;
      const release = () => {
        if (ended) return;
        ended = true;
        clearInterval(timer);
        active.delete(label);
      };
      return new Response(
        new ReadableStream({
          start(controller) {
            const send = (value: string) => controller.enqueue(new TextEncoder().encode(value));
            const live = {
              ticks: 0,
              finish() {
                if (ended) return;
                send(chunk({}, 'stop'));
                send('data: [DONE]\n\n');
                controller.close();
                release();
              },
            };
            active.set(label, live);
            peak = Math.max(peak, active.size);
            send(
              chunk({
                role: 'assistant',
                content: isChild ? '真实子模型持续正文🙂'.repeat(7000) : `Root ${label} streaming.`,
              }),
            );
            timer = setInterval(() => {
              if (!ended) {
                live.ticks++;
                send(chunk({ content: '持续模型片段🙂'.repeat(12) }));
              }
            }, 100);
          },
          cancel() {
            cancelled.add(label);
            release();
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  return {
    active,
    cancelled,
    get peak() {
      return peak;
    },
    baseURL: `${server.url.href}v1`,
    finish() {
      for (const live of [...active.values()]) live.finish();
    },
    close() {
      for (const live of [...active.values()]) live.finish();
      server.stop(true);
    },
  };
}
async function completeOutput(client: ReturnType<typeof createClient>, executionId: string) {
  const pages = new ExecutionOutputPages(executionId);
  const streams = { stdout: '', stderr: '' };
  const gaps: { stream: string; seq: string; throughSeq: string; droppedBytes: string | null }[] =
    [];
  let rows = 0;
  while (!pages.complete) {
    const page = pages.accept(
      await client.listExecutionOutput(executionId, {
        afterSeq: pages.afterSeq,
        upperSeq: pages.upperSeq,
        limit: 200,
      }),
    );
    for (const row of page.items) {
      rows++;
      if (row.droppedBytes !== '0' || row.throughSeq !== row.seq)
        gaps.push({
          stream: row.stream,
          seq: row.seq,
          throughSeq: row.throughSeq,
          droppedBytes: row.droppedBytes,
        });
      else if (row.stream === 'stdout' || row.stream === 'stderr')
        streams[row.stream] += row.content;
    }
  }
  return { highWaterSeq: pages.upperSeq, complete: pages.complete, rows, streams, gaps };
}
const reports: unknown[] = [];
for (const slots of [4, 16])
  nativeTest(
    `real mixed load with ${slots} Model slots and independent Session Shell capacity`,
    async () => {
      const directory = realpathSync(mkdtempSync(join(tmpdir(), 'kite-mixed-shell-load-')));
      const workspace = join(directory, 'workspace');
      mkdirSync(workspace);
      const scripts = writeMixedShellScript(workspace);
      const source = provider(scripts.shellCommand, slots);
      const profile = selectProfile({ dataRoot: join(directory, 'data'), profile: 'mixed' });
      privateDirectory(profile.profilePath);
      const metricsPath = join(directory, 'metrics.json');
      writeFileSync(
        join(profile.profilePath, 'config.jsonc'),
        JSON.stringify({
          providers: {
            mixed: {
              type: 'openai-compatible',
              baseURL: source.baseURL,
              models: Object.fromEntries(
                ['mixed-parent', 'mixed-child'].map((id) => [
                  id,
                  { contextWindowTokens: 1_000_000 },
                ]),
              ),
            },
          },
          agent: {
            tools: {
              mode: 'selected',
              include: ['task.spawn', 'shell.execute', 'shell.read', 'shell.stop'],
            },
          },
        }),
      );
      let host: Awaited<ReturnType<typeof launchPairedService>> | undefined;
      let failed = false;
      const cancelTrace: unknown[] = [];
      const controllers = new Set<AbortController>();
      const observers: Promise<unknown>[] = [];
      const ownPids = new Set<number>();
      const latencies = { body: [] as number[], output: [] as number[], health: [] as number[] };
      const phases: unknown[] = [];
      let ready = 0,
        events = 0,
        aborts = 0,
        readFailures = 0;
      const ledgers = () =>
        Array.from({ length: 4 }, (_, r) => [
          `root-${r}`,
          ...Array.from({ length: 3 }, (_, i) => `child-${r}-${i}`),
        ])
          .flat()
          .filter((label) => existsSync(scripts.ledgerPath(label)))
          .map(
            (label) =>
              JSON.parse(readFileSync(scripts.ledgerPath(label), 'utf8')) as MixedShellLedger,
          );
      try {
        const supervisorPath = await buildMixedShellSupervisor(directory);
        host = await launchPairedService({
          entrypoint: join(import.meta.dir, 'multi-session-shell-load.fixture.ts'),
          profile,
          instanceId: `mixed-shell-${slots}`,
          buildId: 'isolated-real-shell-load',
          apiMajor: 1,
          requiredCapabilities: ['sessions', 'history', 'model_outputs', 'events'],
          hostConfiguration: { slots, supervisorPath, metricsPath },
          startupTimeoutMs: 15000,
          shutdownTimeoutMs: 20000,
        });
        const client = host.client,
          storeId = host.bootstrap.storeId!;
        await client.createWorkspace({
          expectedStoreId: storeId,
          id: 'w',
          name: 'Mixed owned load',
          rootUri: pathToFileURL(workspace).href,
        });
        const trust = await client.getWorkspaceTrust('w', { storeId });
        await client.setWorkspaceTrust('w', {
          expectedStoreId: storeId,
          commandId: 'fixture-live-trust',
          trusted: true,
          ifRevision: trust.revision,
          canonicalIdentity: trust.canonicalIdentity,
          externalReadScopeDigest: trust.externalReadScopeDigest,
        });
        await Promise.all(
          Array.from({ length: 4 }, async (_, index) => {
            await client.createSession({
              expectedStoreId: storeId,
              commandId: `create-${index}`,
              sessionId: `root-${index}`,
              workspaceId: 'w',
              title: `Mixed root ${index}`,
            });
            const live = await client.getPermissionMode(`root-${index}`, { storeId });
            await client.setPermissionMode(`root-${index}`, {
              expectedStoreId: storeId,
              commandId: `fixture-live-mode-${index}`,
              mode: 'full',
              ifRevision: live.revision,
              makeDefault: false,
              ifDefaultRevision: live.defaultRevision,
            });
            await client.startRun(`root-${index}`, {
              expectedStoreId: storeId,
              commandId: `work-${index}`,
              kind: 'run.start',
              modelId: routeId('mixed', 'mixed-parent'),
              content: `MIXED_ROOT_${index}`,
            });
          }),
        );
        let items: BackgroundExecutionItem[] = [];
        await until(
          async () => {
            items = await client.listAllBackgroundExecutions();
            return (
              items.filter((item) => item.execution.definitionId === 'shell.command').length === 16
            );
          },
          'all-ordinary-shell-requests',
          35000,
        );
        const shellItems = items.filter((item) => item.execution.definitionId === 'shell.command');
        const childItems = items.filter((item) => item.execution.childSessionId);
        expect(childItems).toHaveLength(12);
        const labelsBySession = new Map(
          Array.from({ length: 4 }, (_, r) => [`root-${r}`, `root-${r}`]),
        );
        for (const item of childItems) {
          const view = await client.getView(item.execution.childSessionId!);
          const label = view.messages
            .map((m) => m.content)
            .join(' ')
            .match(/MIXED_CHILD_(\d)_(\d)/);
          if (!label) throw Error('mixed_child_label_missing');
          labelsBySession.set(view.session.id, `child-${label[1]}-${label[2]}`);
        }
        const jobsByLabel = new Map(
          shellItems.map((item) => [
            labelsBySession.get(item.execution.sessionId)!,
            item.execution.id,
          ]),
        );
        expect(jobsByLabel.size).toBe(16);
        await until(
          () => ledgers().length === jobsByLabel.size && source.active.size === slots,
          'real-process-model-concurrency',
          35000,
        );
        const initial = ledgers();
        expect(initial.every((row) => alive(row.pid) && alive(row.descendantPid))).toBe(true);
        expect(source.peak).toBe(slots);
        const checkReady = async () => {
          let running = 0;
          for (const [label, id] of jobsByLabel) {
            const job = await client.getExecution(id);
            if (job.status !== 'running') continue;
            running++;
            const db = new Database(profile.databasePath, { readonly: true });
            const row = db.query('SELECT reference_json FROM execution WHERE id=?').get(id) as {
              reference_json: string;
            };
            db.close();
            const ref = JSON.parse(row.reference_json) as {
              nonce: string;
              ownedProcesses: unknown;
            };
            const proof = decodeShellProcessEvidence(
              ref.ownedProcesses,
              { sessionId: job.sessionId, executionId: id, nonce: ref.nonce },
              host!.pid,
            );
            expect(proof?.coverage).toBe('shell-owned-coalition');
            if (proof?.version === 1) {
              ownPids.add(proof.broker.pid);
              ownPids.add(proof.guardian.pid);
              ownPids.add(proof.root.identity.pid);
              expect(proof.root.identity.pid).toBe(
                JSON.parse(readFileSync(scripts.ledgerPath(label), 'utf8')).pid,
              );
            }
          }
          expect(running).toBe(jobsByLabel.size);
          const views = await Promise.all(
            [...labelsBySession.keys()].map((sessionId) => client.getView(sessionId)),
          );
          const liveModels = views
            .flatMap((view) => view.executions)
            .filter(
              (execution) => execution.kind === 'model' && execution.status === 'dispatching',
            );
          expect(liveModels).toHaveLength(slots);
          if (slots === 16)
            expect(
              views.every((view) =>
                view.runs.some((run) => run.isActive && run.status === 'running'),
              ),
            ).toBe(true);
          for (const row of ledgers()) {
            ownPids.add(row.pid);
            ownPids.add(row.descendantPid);
          }
        };
        await checkReady();
        const phase = async (name: string) => {
          const sample: LoadTelemetry = JSON.parse(readFileSync(metricsPath, 'utf8'));
          phases.push({
            phase: name,
            ...sample,
            descriptors: await descriptors(host!.pid),
            ledgers: ledgers(),
          });
        };
        const startObserver = () => {
          const abort = new AbortController();
          controllers.add(abort);
          const observer = createClient({
            endpoint: host!.bootstrap.endpoint,
            token: host!.bootstrap.token,
            expected: {
              profile: host!.bootstrap.profile,
              apiMajor: 1,
              requiredCapabilities: ['events'],
            },
          });
          const pending = observer
            .connect()
            .then(() =>
              observer.observe({
                signal: abort.signal,
                onReady() {
                  ready++;
                },
                onChange() {
                  events++;
                },
              }),
            )
            .catch((error) => {
              if (!abort.signal.aborted) throw error;
            })
            .finally(() => {
              observer.disposeNetwork();
              controllers.delete(abort);
            });
          observers.push(pending);
          return abort;
        };
        startObserver();
        startObserver();
        const time = async <T>(kind: keyof typeof latencies, work: () => Promise<T>) => {
          const before = performance.now();
          try {
            return await work();
          } catch (error) {
            readFailures++;
            throw error;
          } finally {
            latencies[kind].push(performance.now() - before);
          }
        };
        const runningIds = () =>
          ledgers()
            .filter((row) => !row.complete)
            .map((row) => ({ row, id: jobsByLabel.get(row.label)! }));
        await phase('warmup');
        const started = performance.now();
        let rounds = 0,
          middle = false;
        const duration = slots === 16 ? 30000 : 1500;
        while (performance.now() - started < duration) {
          const running = runningIds();
          const chosen = Array.from(
            { length: 4 },
            (_, i) => running[(rounds * 4 + i) % running.length]!,
          );
          await Promise.all([
            ...chosen.map(({ id }) => time('output', () => completeOutput(client, id))),
            ...(slots === 16
              ? childItems.slice(rounds % 10, (rounds % 10) + 2).map((item) =>
                  time('body', async () => {
                    const messages = await client.listMessages(item.execution.childSessionId!);
                    const model = messages.find((m) => m.outputBody);
                    if (!model?.outputBody) throw Error('mixed_partial_body_missing');
                    await client.getModelOutput(
                      item.execution.childSessionId!,
                      model.outputBody.executionId,
                      { expectedStoreId: storeId },
                    );
                  }),
                )
              : []),
            time('health', async () => {
              const response = await fetch(`${host!.bootstrap.endpoint}/v1/lifecycle`, {
                headers: { authorization: `Bearer ${host!.bootstrap.token}` },
                signal: AbortSignal.timeout(3000),
              });
              if (!response.ok) throw Error('mixed_health_failed');
              await response.arrayBuffer();
            }),
          ]);
          const abort = new AbortController();
          const read = client.listExecutionOutput(chosen[0]!.id, { signal: abort.signal }).then(
            () => false,
            () => true,
          );
          abort.abort();
          if (await read) aborts++;
          if (rounds === 2) {
            for (const controller of controllers) controller.abort();
            startObserver();
            startObserver();
          }
          if (!middle && slots === 16 && performance.now() - started >= 15000) {
            await phase('middle');
            middle = true;
            await checkReady();
          }
          rounds++;
          await Bun.sleep(250);
        }
        const actualDurationMs = performance.now() - started;
        await phase('tail');
        await checkReady();
        expect(source.cancelled.size).toBe(0);
        expect(source.active.size).toBe(slots);
        expect(aborts).toBe(rounds);
        expect(ready).toBe(4);
        const progressed = ledgers();
        expect(
          progressed.every(
            (row) => !row.complete && row.seq > 1 && row.cpuUserUs + row.cpuSystemUs > 0,
          ),
        ).toBe(true);
        if (slots === 16)
          expect(Math.min(...progressed.map((row) => row.elapsedMs))).toBeGreaterThanOrEqual(30000);
        await client.cancelCommand('root-0', {
          expectedStoreId: storeId,
          commandId: 'cancel-root-tree',
          kind: 'command.cancel',
          targetCommandId: 'work-0',
        });
        const stopped = new Set(['root-0', 'child-0-0', 'child-0-1', 'child-0-2']);
        await until(async () => {
          const rows = await Promise.all(
            [...stopped].map((label) => client.getExecution(jobsByLabel.get(label)!)),
          );
          return rows.every((row) => row.status === 'cancelled');
        }, 'attached-root-shell-tree-stopped');
        for (const row of ledgers().filter((row) => stopped.has(row.label)))
          expect(!alive(row.pid) && !alive(row.descendantPid)).toBe(true);
        const childStopDeadline = Date.now() + 20000;
        let selectedChild:
          | {
              target: BackgroundExecutionItem;
              label: string;
              childSessionId: string;
              parentSessionId: string;
              shellExecutionId: string;
            }
          | undefined;
        await until(
          async () => {
            for (const target of childItems) {
              const childSessionId = target.execution.childSessionId!;
              const label = labelsBySession.get(childSessionId)!;
              if (stopped.has(label)) continue;
              const ledger = ledgers().find((row) => row.label === label);
              if (!ledger || ledger.complete) continue;
              if (!alive(ledger.pid) || !alive(ledger.descendantPid)) continue;
              const shellExecutionId = jobsByLabel.get(label)!;
              const shell = await client.getExecution(shellExecutionId);
              const carrier = await client.getExecution(target.execution.id);
              if (shell.status !== 'running' || carrier.status !== 'running') continue;
              ownPids.add(ledger.pid);
              ownPids.add(ledger.descendantPid);
              selectedChild = {
                target,
                label,
                childSessionId,
                parentSessionId: target.execution.sessionId,
                shellExecutionId,
              };
              return true;
            }
            return false;
          },
          'one-child-shell-tree-ready',
          Math.max(0, childStopDeadline - Date.now()),
        );
        if (!selectedChild) throw Error('mixed_running_child_missing');
        const { target, label, childSessionId, parentSessionId, shellExecutionId } = selectedChild;
        const childView = async () => {
          const view = await client.getView(childSessionId);
          return {
            session: view.session,
            runs: view.runs.map(({ id, status, isActive, reason }) => ({
              id,
              status,
              isActive,
              reason,
            })),
            executions: view.executions.map(({ result, ...execution }) => execution),
          };
        };
        cancelTrace.push({
          phase: 'before-child-stop',
          label,
          childSessionId,
          parentSessionId,
          shellExecutionId,
          target: await client.getExecution(target.execution.id),
          shell: await client.getExecution(shellExecutionId),
          view: await childView(),
        });
        const stopReceipt = await client.cancelExecution(parentSessionId, {
          expectedStoreId: storeId,
          commandId: 'stop-one-child-tree',
          kind: 'execution.cancel',
          executionId: target.execution.id,
        });
        cancelTrace.push({ phase: 'child-stop-receipt', receipt: stopReceipt });
        stopped.add(label);
        await until(
          async () => {
            const shell = await client.getExecution(shellExecutionId);
            cancelTrace.push({
              phase: 'child-stop-poll',
              shell,
              target: await client.getExecution(target.execution.id),
              view: await childView(),
            });
            return shell.status === 'cancelled';
          },
          'one-child-shell-tree-stopped',
          Math.max(0, childStopDeadline - Date.now()),
        );
        const before = new Map(
          ledgers()
            .filter((row) => !stopped.has(row.label))
            .map((row) => [row.label, row.seq]),
        );
        await Bun.sleep(450);
        expect(
          ledgers()
            .filter((row) => before.has(row.label) && !stopped.has(row.label) && !row.complete)
            .every(
              (row) =>
                row.seq > before.get(row.label)! && alive(row.pid) && alive(row.descendantPid),
            ),
        ).toBe(true);
        for (const controller of controllers) controller.abort();
        await Promise.all(observers);
        writeFileSync(scripts.finishPath, 'finish');
        await until(() => ledgers().every((row) => row.complete), 'scripts-normal-finish');
        let terminalViews: Awaited<ReturnType<typeof client.getView>>[] = [];
        await until(async () => {
          source.finish();
          const views = await Promise.all(
            [...labelsBySession.keys()].map((sessionId) => client.getView(sessionId)),
          );
          const settled =
            !source.active.size &&
            views.every((view) => view.runs.every((run) => !run.isActive)) &&
            views
              .flatMap((view) => view.executions)
              .filter(
                (row) =>
                  row.kind === 'model' ||
                  row.definitionId === 'builtin.files/collect-outputs' ||
                  row.definitionId === 'builtin.files/collect',
              )
              .every((row) =>
                ['succeeded', 'cancelled', 'failed', 'outcome_unknown'].includes(row.status),
              ) &&
            (
              await Promise.all([...jobsByLabel.values()].map((id) => client.getExecution(id)))
            ).every((job) => ['succeeded', 'cancelled'].includes(job.status));
          if (settled) terminalViews = views;
          return settled;
        }, 'all-session-runs-drained');
        expect(source.active.size).toBe(0);
        expect(
          terminalViews.every((view) =>
            view.runs.every(
              (run) => !run.isActive && ['completed', 'cancelled'].includes(run.status),
            ),
          ),
        ).toBe(true);
        for (const item of terminalViews.flatMap((view) => view.executions)) {
          if (
            item.definitionId === 'builtin.files/collect-outputs' ||
            item.definitionId === 'builtin.files/collect'
          )
            expect(['succeeded', 'cancelled']).toContain(item.status);
        }
        const terminalModels = terminalViews
          .flatMap((view) => view.executions)
          .filter((execution) => execution.kind === 'model');
        const adapterStartsPath = `${metricsPath}.model-starts.jsonl`;
        const adapterStarts = existsSync(adapterStartsPath)
          ? readFileSync(adapterStartsPath, 'utf8')
              .trim()
              .split('\n')
              .map((line) => JSON.parse(line) as { executionId: string; sessionId: string })
          : [];
        const proofStore = new Database(profile.databasePath, { readonly: true });
        let preDispatchInputDeferrals: ReturnType<typeof provePendingInputRecomputation>[];
        try {
          expect(adapterStarts.length).toBeGreaterThan(0);
          for (const start of adapterStarts)
            expect(
              terminalModels.some(
                (model) => model.id === start.executionId && model.sessionId === start.sessionId,
              ),
            ).toBe(true);
          preDispatchInputDeferrals = terminalModels
            .filter((model) => model.status === 'failed')
            .map((model) => {
              const proof = provePendingInputRecomputation(proofStore, model.id, storeId);
              expect(adapterStarts.filter((row) => row.executionId === model.id)).toEqual([]);
              expect(
                adapterStarts.filter((row) => row.executionId === proof.successorExecutionId),
              ).toEqual([{ executionId: proof.successorExecutionId, sessionId: model.sessionId }]);
              expect(model.runId).toBe(proof.runId);
              expect(proof.sessionId).toBe(model.sessionId);
              return proof;
            });
        } finally {
          proofStore.close();
        }
        const deferredIds = new Set(preDispatchInputDeferrals.map((proof) => proof.executionId));
        expect(
          terminalModels.every(
            (model) =>
              ['succeeded', 'cancelled'].includes(model.status) || deferredIds.has(model.id),
          ),
        ).toBe(true);
        const outputProofs = [];
        for (const [label, id] of jobsByLabel) {
          const job = await client.getExecution(id);
          expect(job.status).toBe(stopped.has(label) ? 'cancelled' : 'succeeded');
          const ledger = JSON.parse(
            readFileSync(scripts.ledgerPath(label), 'utf8'),
          ) as MixedShellLedger;
          expect(ledger.complete).toBe(true);
          expect(!alive(ledger.pid) && !alive(ledger.descendantPid)).toBe(true);
          const db = new Database(profile.databasePath, { readonly: true });
          const row = db
            .query('SELECT reference_json,result_json FROM execution WHERE id=?')
            .get(id) as { reference_json: string; result_json: string };
          db.close();
          const ref = JSON.parse(row.reference_json) as { nonce: string };
          const details = JSON.parse(row.result_json).details as { ownedProcesses?: unknown };
          const proof = decodeShellProcessEvidence(
            details.ownedProcesses,
            { sessionId: job.sessionId, executionId: id, nonce: ref.nonce },
            host.pid,
          );
          expect(proof !== undefined && shellProcessEvidenceEnded(proof)).toBe(true);
          const output = await time('output', () => completeOutput(client, id));
          expect(output.complete).toBe(true);
          const streams = [];
          for (const stream of ['stdout', 'stderr'] as const) {
            const text = output.streams[stream];
            expect(text.includes('\ufffd')).toBe(false);
            const retainedBytes = Buffer.byteLength(text);
            const generatedBytes = stream === 'stdout' ? ledger.stdoutBytes : ledger.stderrBytes;
            const gaps = output.gaps.filter((gap) => gap.stream === stream);
            expect(retainedBytes).toBeLessThanOrEqual(generatedBytes);
            if (!gaps.length) {
              expect(retainedBytes).toBe(generatedBytes);
              expect(createHash('sha256').update(text).digest('hex')).toBe(
                stream === 'stdout' ? ledger.stdoutHash : ledger.stderrHash,
              );
            } else {
              const missing = generatedBytes - retainedBytes;
              const knownDropped = gaps.reduce(
                (sum, gap) => sum + Number(gap.droppedBytes ?? '0'),
                0,
              );
              expect(knownDropped).toBeLessThanOrEqual(missing);
              if (gaps.every((gap) => gap.droppedBytes !== null))
                expect(knownDropped).toBe(missing);
            }
            streams.push({
              stream,
              generatedBytes,
              retainedBytes,
              actualMissingBytes: generatedBytes - retainedBytes,
              sha256Verified: !gaps.length,
              gaps,
            });
          }
          outputProofs.push({
            label,
            executionId: id,
            status: job.status,
            ledger,
            highWaterSeq: output.highWaterSeq,
            rows: output.rows,
            streams,
            ownedProcessesEnded: true,
          });
        }
        expect(readFailures).toBe(0);
        await Bun.sleep(1000);
        await phase('quiescent');
        const report = {
          slots,
          roots: 4,
          children: 12,
          actualDurationMs,
          rounds,
          providerPeak: source.peak,
          peakConcurrentShells: initial.length,
          observersReady: ready,
          events,
          aborts,
          readFailures,
          latencies: Object.fromEntries(
            Object.entries(latencies).map(([key, value]) => [
              key,
              {
                requests: value.length,
                p50Ms: percentile(value, 0.5),
                p95Ms: percentile(value, 0.95),
              },
            ]),
          ),
          phases,
          cancelTrace,
          terminal: {
            sessions: terminalViews.length,
            models: terminalModels.length,
            runs: terminalViews
              .flatMap((view) => view.runs)
              .map((run) => ({ id: run.id, status: run.status, isActive: run.isActive })),
            allModelsKnownTerminal: true,
            allDispatchedModelsSucceededOrCancelled: true,
            preDispatchInputDeferrals,
            modelAdapterStarts: adapterStarts,
            providerStreams: 0,
          },
          outputProofs,
        };
        await host.close();
        expect(await host.exited).toBe(0);
        expect([...ownPids].some(alive)).toBe(false);
        reports.push({ ...report, serviceExitCode: 0, allObservedOwnedPidsAbsent: true });
        const out = join(import.meta.dir, '../../../../.cache/native-multi-session-rendering');
        mkdirSync(out, { recursive: true });
        writeFileSync(
          join(out, 'service-shell-load.json'),
          JSON.stringify(
            {
              command: 'bun test apps/service/test/isolated/multi-session-shell-load.test.ts',
              forcedGC: false,
              reports,
            },
            null,
            2,
          ),
        );
        console.log(
          JSON.stringify({
            mixedShellLoad: {
              slots,
              actualDurationMs,
              providerPeak: source.peak,
              peakConcurrentShells: initial.length,
              jobs: outputProofs.length,
              readFailures,
              latencies: report.latencies,
              serviceExitCode: 0,
            },
          }),
        );
      } catch (error) {
        failed = true;
        console.error(
          JSON.stringify({
            mixedShellFailure: {
              slots,
              directory,
              code: (error as { code?: string }).code ?? (error as Error).message,
              diagnostics: host?.diagnostics,
              lastMetrics: existsSync(metricsPath)
                ? JSON.parse(readFileSync(metricsPath, 'utf8'))
                : null,
              cancelTrace,
              activeProviders: [...source.active.keys()],
              ledgers: ledgers(),
            },
          }),
        );
        throw error;
      } finally {
        for (const controller of controllers) controller.abort();
        writeFileSync(scripts.finishPath, 'cleanup');
        source.close();
        await Promise.allSettled(observers);
        await host?.close();
        await until(
          () => ledgers().every((row) => !alive(row.pid) && !alive(row.descendantPid)),
          'owned-script-cleanup',
          15000,
        );
        if (!failed) rmSync(directory, { recursive: true, force: true });
      }
    },
    180000,
  );
