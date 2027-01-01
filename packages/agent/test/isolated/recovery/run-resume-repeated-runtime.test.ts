import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createArtifactStore } from '../../../src/artifacts';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';
import { binding, compressionNextWindowMode } from './run-resume-fixture';

async function until(check: () => Promise<boolean>) {
  const deadline = Date.now() + 8000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('repeated_resume_timeout');
    await Bun.sleep(5);
  }
}
test('SIGKILL during automatic compression and again before the next business request leaves only the original summary attempt', async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'kite-repeated-resume-')));
  const processes: ReturnType<typeof Bun.spawn>[] = [];
  const profile = { dataRoot: join(directory, 'data'), profile: 'test' };
  const mode = 'compression_running';
  let store: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  let runtime: ReturnType<typeof createRuntime> | undefined;
  try {
    for (const phase of ['', 'before-business']) {
      const child = Bun.spawn(
        [
          process.execPath,
          fileURLToPath(new URL('./run-resume-crash-child.ts', import.meta.url)),
          directory,
          mode,
          ...(phase ? [phase] : []),
        ],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      processes.push(child);
      await until(async () =>
        existsSync(join(directory, phase ? `ready-${phase}.json` : 'ready.json')),
      );
      child.kill('SIGKILL');
      await child.exited;
    }
    const first = JSON.parse(readFileSync(join(directory, 'ready.json'), 'utf8'));
    const second = JSON.parse(readFileSync(join(directory, 'ready-before-business.json'), 'utf8'));
    expect(second.runId).toBe(first.runId);
    expect(second.executionId).toBe(first.executionId);
    store = await openSqliteStore(profile);
    runtime = createRuntime({
      store,
      permissions: binding(directory, mode).permissions!,
      artifacts: createArtifactStore({ profile, store }),
      resolveRecoveryRunConfiguration: async () => binding(directory, mode),
    });
    const input = { ...second, commandId: 'resume-final', sessionId: 's', subjectId: 'owner' };
    const receipt = await runtime.resumeRun(input);
    await until(async () => (await store!.getRun(first.runId))?.status === 'completed');
    expect(await runtime.resumeRun(input)).toEqual(receipt);
    const view = await store.getView('s');
    expect(view.runs).toHaveLength(1);
    expect(await store.getExecution(first.executionId)).toMatchObject({
      status: 'failed',
      result: { incomplete: true },
    });
    expect(
      (await store.getModelContext({ expectedStoreId: first.expectedStoreId, sessionId: 's' }))
        .compression,
    ).toBeUndefined();
    expect(view.executions.filter((execution) => execution.kind === 'tool')).toHaveLength(1);
    const ledger = readFileSync(join(directory, 'ledger'), 'utf8').trim().split('\n');
    expect(ledger.filter((line) => line.startsWith('effect:'))).toHaveLength(1);
    expect(ledger.filter((line) => line.startsWith('model:'))).toHaveLength(3);
  } finally {
    for (const child of processes) {
      child.kill('SIGKILL');
      await child.exited;
    }
    await runtime?.close();
    await store?.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 25000);

test('replacement of a never-dispatched model survives exits on both sides of the new plan', async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'kite-context-reassembly-')));
  const profile = { dataRoot: join(directory, 'data'), profile: 'test' };
  const mode = 'planned_context_change';
  const processes: ReturnType<typeof Bun.spawn>[] = [];
  let store: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  let runtime: ReturnType<typeof createRuntime> | undefined;
  try {
    for (const phase of ['', 'retirement', 'replacement']) {
      const child = Bun.spawn(
        [
          process.execPath,
          fileURLToPath(new URL('./run-resume-crash-child.ts', import.meta.url)),
          directory,
          mode,
          ...(phase ? [phase] : []),
        ],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      processes.push(child);
      await until(async () =>
        existsSync(join(directory, phase ? `ready-${phase}.json` : 'ready.json')),
      );
      child.kill('SIGKILL');
      await child.exited;
      expect(child.signalCode).toBe('SIGKILL');
      expect(readFileSync(join(directory, 'ledger'), 'utf8')).toBe('');
      if (!phase) writeFileSync(join(directory, 'AGENTS.md'), 'Current project instruction.');
    }
    const ready = (file: string) => JSON.parse(readFileSync(join(directory, file), 'utf8'));
    const first = ready('ready.json');
    const retired = ready('ready-retirement.json');
    const replacement = ready('ready-replacement.json');
    expect(retired.runId).toBe(first.runId);
    expect(retired.executionId).toBe(first.executionId);
    expect(replacement.runId).toBe(first.runId);
    expect(replacement.executionId).not.toBe(first.executionId);
    store = await openSqliteStore(profile);
    const original = await store.getExecution(first.executionId);
    expect(original).toMatchObject({ status: 'cancelled', modelDispatched: false });
    expect(await store.getExecution(replacement.executionId)).toMatchObject({
      status: 'planned',
      modelDispatched: false,
      decisionSource: { contextRefreshOf: first.executionId },
    });
    runtime = createRuntime({
      store,
      permissions: binding(directory, mode).permissions!,
      artifacts: createArtifactStore({ profile, store }),
      resolveRecoveryRunConfiguration: async () => binding(directory, mode),
    });
    await runtime.resumeRun({
      ...replacement,
      commandId: 'finish-replacement',
      sessionId: 's',
      subjectId: 'owner',
    });
    await until(async () => (await store!.getRun(first.runId))?.status === 'completed');
    expect(readFileSync(join(directory, 'ledger'), 'utf8')).toBe(
      `model:${replacement.executionId}\n`,
    );
    expect(await store.getExecution(first.executionId)).toEqual(original);
    expect(await store.getExecution(replacement.executionId)).toMatchObject({
      status: 'succeeded',
      modelDispatched: true,
    });
  } finally {
    for (const child of processes) {
      child.kill('SIGKILL');
      await child.exited;
    }
    await runtime?.close();
    await store?.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30000);

for (const correctionBeforeResume of [false, true])
  test(`SIGKILL compresses the changed window ${correctionBeforeResume ? 'after applying a pending correction at resume' : 'after skipping the original summary and receiving a new tool result'}`, async () => {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), 'kite-resume-compression-window-')));
    const profile = { dataRoot: join(directory, 'data'), profile: 'test' };
    const mode = compressionNextWindowMode;
    const child = Bun.spawn(
      [
        process.execPath,
        fileURLToPath(new URL('./run-resume-crash-child.ts', import.meta.url)),
        directory,
        mode,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const stderr = new Response(child.stderr).text();
    let store: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
    let runtime: ReturnType<typeof createRuntime> | undefined;
    try {
      const marker = join(directory, 'ready.json');
      await until(async () => existsSync(marker));
      const ready = JSON.parse(readFileSync(marker, 'utf8')) as {
        runId: string;
        expectedStoreId: string;
        expectedOwnerGeneration: string;
        executionId: string;
      };
      child.kill('SIGKILL');
      expect(await child.exited).not.toBe(0);
      expect(await stderr).toBe('');
      store = await openSqliteStore(profile);
      const identity = {
        expectedStoreId: ready.expectedStoreId,
        sessionId: 's',
        subjectId: 'owner',
      };
      const ledger = () => readFileSync(join(directory, 'ledger'), 'utf8').trim().split('\n');
      const originalEffect = (await store.listExecutions('s')).find(
        (execution) => execution.kind === 'tool',
      )!;
      expect(originalEffect).toMatchObject({ status: 'succeeded', callId: 'call' });
      expect(await store.getExecution(ready.executionId)).toMatchObject({
        status: 'planned',
        modelDispatched: false,
        decisionSource: { compressionId: `compression-${ready.executionId}` },
      });
      expect((await store.getModelContext(identity)).compression).toBeUndefined();
      expect(ledger().filter((line) => line.startsWith('effect:'))).toEqual(['effect:8']);
      if (correctionBeforeResume) {
        const run = (await store.getRun(ready.runId))!;
        await store.acceptCommand({
          ...identity,
          commandId: 'new-correction',
          request: {
            kind: 'input.steer',
            targetRunId: run.id,
            contextSelectionId: run.contextSelectionId,
            content: 'Fresh correction at the recovered boundary.',
          },
        });
      }
      const selected = binding(directory, mode);
      runtime = createRuntime({
        store,
        permissions: selected.permissions!,
        artifacts: createArtifactStore({ profile, store }),
        resolveRecoveryRunConfiguration: async () => selected,
      });
      await runtime.resumeRun({
        ...identity,
        runId: ready.runId,
        expectedOwnerGeneration: ready.expectedOwnerGeneration,
        commandId: 'resume',
      });
      await until(async () => !(await store!.getRun(ready.runId))?.isActive);
      expect(await store.getRun(ready.runId)).toMatchObject({ status: 'completed' });
      expect(await store.getExecution(originalEffect.id)).toEqual(originalEffect);
      expect(await store.getExecution(ready.executionId)).toMatchObject({
        status: 'failed',
        modelDispatched: false,
        result: { code: 'compression_summary_not_dispatched' },
      });
      const after = ledger();
      const effects = after.filter((line) => line.startsWith('effect:'));
      const selectedWindow = (await store.getModelContext(identity)).compression;
      expect(selectedWindow?.modelExecutionId).toBeDefined();
      expect(selectedWindow?.modelExecutionId).not.toBe(ready.executionId);
      const summaryDispatch = `model:${selectedWindow!.modelExecutionId}`;
      if (correctionBeforeResume) {
        expect((await store.getCommand('new-correction'))?.status).toBe('applied');
        expect(effects).toEqual(['effect:8']);
        expect(after.filter((line) => line.startsWith('model:'))[1]).toBe(summaryDispatch);
      } else {
        expect(effects).toEqual(['effect:8', 'effect:5']);
        const originalChecks = after.filter((line) => line.startsWith('compress-check:original:'));
        expect(originalChecks).toHaveLength(1);
        const nextCheck = after.find((line) => line.startsWith('compress-check:new:'));
        expect(Number(nextCheck?.split(':').at(-1))).toBeGreaterThan(
          Number(originalChecks[0]!.split(':').at(-1)),
        );
        expect(after.indexOf(summaryDispatch)).toBeGreaterThan(after.indexOf('effect:5'));
      }
      expect(await store.getExecution(selectedWindow!.modelExecutionId)).toMatchObject({
        status: 'succeeded',
        modelDispatched: true,
      });
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
      await child.exited;
      await stderr;
      await runtime?.close();
      await store?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }, 15000);
