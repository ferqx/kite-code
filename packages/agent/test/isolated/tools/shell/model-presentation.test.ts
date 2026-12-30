import { expect, test } from 'bun:test';
import { shellOutputPreview } from '@kite-ai/trajectory';
import { canonicalJson } from '../../../../src/json';
import { modelCursor } from '../../../../src/model-cursor';
import { modelExecutionId } from '../../../../src/model-identifier';
import { shellOperationKey } from '../../../../src/shell-input';
import { formatShellResult } from '../../../../src/shell-result-presentation';
import type { ExecutionRecord, Json } from '../../../../src/storage/types';

function record(id: string, extra: Partial<ExecutionRecord> = {}): ExecutionRecord {
  return {
    id,
    sessionId: 'owner',
    runId: 'current-task',
    originCommandId: `command-${id}`,
    originStoreId: 'store',
    rootWorkCommandId: 'original-work',
    rootWorkSeq: '2',
    parentExecutionId: null,
    cancelWithParent: true,
    stepId: `step-${id}`,
    callId: `call-${id}`,
    attempt: 1,
    kind: 'tool',
    definitionId: 'shell.execute',
    definitionVersion: '1',
    status: 'succeeded',
    input: { command: 'printf original' },
    decisionSource: { private: 'PRIVATE_MODEL_DECISION' },
    result: null,
    ownerGeneration: '1',
    cancelRequestedAt: null,
    resultRevision: '1',
    reference: null,
    delivery: null,
    deliveryReason: null,
    deliveryTargetSessionId: null,
    contextSelectionId: null,
    requirements: [],
    resultAcceptance: null,
    interactionBinding: null,
    childSessionId: null,
    childConfiguration: null,
    ...extra,
  };
}

function fixture(status: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown' = 'succeeded') {
  const starter = record('original-start');
  const operation = record('original-command', {
    kind: 'job',
    runId: null,
    definitionId: 'shell.command',
    parentExecutionId: starter.id,
    status,
    result: {
      outcome: status,
      content: status === 'failed' ? 'Shell failed' : `Shell ${status}`,
      details: {
        exitCode: status === 'succeeded' ? 0 : status === 'failed' ? 17 : null,
        processTreeStopped: status !== 'outcome_unknown',
      },
    },
    authorization: { dispatched: true },
  });
  const observed: Record<string, Json> = {
    id: operation.id,
    kind: operation.kind,
    definitionId: operation.definitionId,
    definitionVersion: operation.definitionVersion,
    sessionId: operation.sessionId,
    originStoreId: operation.originStoreId,
    status,
    result: operation.result,
  };
  const ref: Record<string, Json> = {
    extensionId: 'builtin.shell',
    executionId: operation.id,
    commandId: operation.originCommandId,
    sessionId: operation.sessionId,
    originStoreId: operation.originStoreId,
    key: shellOperationKey(undefined, starter.id),
  };
  const details: Record<string, Json> = {
    ref,
    execution: observed,
    timedOut: false,
    stdout: '原始输出🪁\n',
    stderr: '',
    stdoutBytes: String(Buffer.byteLength('原始输出🪁\n')),
    stderrBytes: '0',
    truncated: false,
    droppedBytes: '0',
  };
  const result: Record<string, Json> = {
    outcome: status,
    content: canonicalJson(details),
    details,
  };
  starter.result = result;
  return { execution: starter, starter, operation, result, details, observed, ref };
}
function render(f: ReturnType<typeof fixture>) {
  const { stdout, stderr, output, ...details } = f.details;
  const page =
    ['shell.execute', 'shell.read'].includes(f.execution.definitionId) && !details.accepted;
  const preview = shellOutputPreview(
    {
      output: output ?? {
        items: [
          {
            executionId: f.operation.id,
            stream: 'stdout',
            content: [stdout, stderr].filter(Boolean).join('\n'),
          },
        ],
      },
    },
    f.operation.id,
    undefined,
  );
  if (!preview) return;
  const result = {
    ...f.result,
    content: page ? preview.text : canonicalJson(details),
    details: page
      ? {
          ...details,
          outputFormat: 'model-preview',
          outputLimited: preview.limited,
          outputGaps: preview.gaps,
          ...(f.execution.definitionId === 'shell.read'
            ? { next_cursor: details.next_cursor ?? 'end', caught_up: true, terminal: true }
            : {}),
        }
      : details,
  };
  return formatShellResult({ ...f, result: result as Record<string, Json> });
}
function lifecycle(
  f: ReturnType<typeof fixture>,
  name: 'shell.read' | 'shell.wait' | 'shell.stop',
) {
  f.execution = record(`observe-${name}`, {
    definitionId: name,
    input: { shellId: f.ref.key! },
    result: f.result,
  });
  f.result.outcome = 'succeeded';
  return f;
}

test('live background diagnostics stay provisional during recovery', () => {
  const f = fixture();
  f.starter.input = { ...(f.starter.input as Record<string, Json>), background: true };
  f.operation.status = 'running';
  f.operation.result = null;
  f.observed.status = 'running';
  f.observed.result = null;
  const receipt = {
    session_id: 3,
    execution_id: f.starter.id,
    status: 'running',
    terminal: false,
    has_more: false,
    output: 'diagnostic',
  };
  f.result.content = canonicalJson(receipt);
  f.result.details = { ...receipt, stderr: receipt.output, ref: f.ref, execution: f.observed };
  expect(JSON.parse(formatShellResult(f)!)).toMatchObject({
    ...receipt,
    guidance: expect.stringContaining('provisional'),
  });
});

test('repeated complete lines compact only in the verified model copy', () => {
  const f = fixture('succeeded');
  f.starter.result = { ...f.result, details: { session_id: 3, ref: f.ref } };
  const line = 'building 🪁\r\n';
  const output = 'start\n' + line.repeat(300) + 'done\n' + line.trimEnd();
  const receipt = { session_id: 3, status: 'succeeded', terminal: true, has_more: false, output };
  f.result = {
    outcome: 'succeeded',
    content: canonicalJson(receipt),
    details: { ...receipt, ref: f.ref, execution: f.observed },
  };
  f.execution = record('numeric-poll', {
    definitionId: 'shell.read',
    input: { shellId: 3 },
    result: f.result,
  });
  const model = JSON.parse(formatShellResult(f)!);
  expect(model.output).toBe('start\n' + line + 'done\n' + line.trimEnd());
  expect(model.repeated_output_lines).toEqual([{ line: 2, total: 300 }]);
  expect(JSON.parse(String(f.result.content))).toEqual(receipt);
});

for (const poll of [false, true]) {
  test(
    'only the final verified numeric ' + (poll ? 'poll' : 'start') + ' presents workspace commands',
    () => {
      const f = fixture('failed');
      const path = 'D:\\Project\\bin\\local.exe';
      f.operation.result = {
        outcome: 'failed',
        content: 'Shell failed',
        details: {
          exitCode: 127,
          commandLookup: { name: 'local', candidates: [{ source: 'workspace', path }] },
        },
      };
      f.observed.result = f.operation.result;
      const receipt = {
        session_id: 3,
        ...(poll ? {} : { execution_id: f.starter.id }),
        status: 'failed',
        terminal: true,
        has_more: false,
        output: 'command not found',
        exit_code: 127,
      };
      f.result = {
        outcome: 'succeeded',
        content: canonicalJson(receipt),
        details: { ...receipt, ref: f.ref, execution: f.observed },
      };
      if (poll) {
        f.starter.result = { ...f.result, details: { session_id: 3, ref: f.ref } };
        f.execution = record('numeric-poll', {
          definitionId: 'shell.read',
          input: { shellId: 3 },
          result: f.result,
        });
      }
      const presented = JSON.parse(formatShellResult(f)!);
      expect(presented).toMatchObject(receipt);
      expect(presented.guidance).toContain(
        'Candidate from current workspace: ' + JSON.stringify(path),
      );
      expect(JSON.parse(String(f.result.content))).toEqual(receipt);
      f.observed.result = { ...f.operation.result, details: { exitCode: 127 } };
      expect(formatShellResult(f) ?? '').not.toContain('Candidate from');
      f.observed.result = f.operation.result;
      const partial = { ...receipt, has_more: true };
      f.result.content = canonicalJson(partial);
      f.result.details = { ...partial, ref: f.ref, execution: f.observed };
      expect(formatShellResult(f) ?? '').not.toContain('Candidate from');
    },
  );
}

test('the numeric poll presents actual Windows scope only for the verified original Job', () => {
  const f = fixture('failed');
  f.operation.reference = {
    confinement: {
      backend: 'windows-restricted-token-job',
      filesystem: 'workspace_write',
      network: 'none',
    },
  };
  f.operation.result = {
    outcome: 'failed',
    content: 'Shell completed',
    details: { exitCode: 1, processTreeStopped: true, cleanupConfirmed: true },
  };
  f.observed.result = f.operation.result;
  f.starter.result = { ...f.result, details: { session_id: 3, ref: f.ref } };
  const receipt = {
    session_id: 3,
    status: 'failed',
    terminal: true,
    has_more: false,
    output: 'EPERM: operation not permitted, uv_spawn',
    exit_code: 1,
  };
  f.result = {
    outcome: 'succeeded',
    content: canonicalJson(receipt),
    details: { ...receipt, ref: f.ref, execution: f.observed },
  };
  f.execution = record('numeric-poll', {
    definitionId: 'shell.read',
    input: { shellId: 3 },
    result: f.result,
  });
  const presented = JSON.parse(formatShellResult(f)!);
  expect(presented).toMatchObject(receipt);
  expect(presented.guidance).toContain('if the diagnostics confirm');
  expect(presented.guidance).toContain('kite get');
  expect(presented.guidance).toContain('including localhost');
  expect(JSON.parse(String(f.result.content))).toEqual(receipt);

  f.operation.authorization = { dispatched: false };
  expect(formatShellResult(f)).toBeUndefined();
  f.operation.authorization = { dispatched: true };
  f.execution.input = { shellId: 4 };
  expect(formatShellResult(f)).toBeUndefined();
  f.execution.input = { shellId: 3 };
  f.starter.result = { ...f.result, details: { session_id: 3, ref: { ...f.ref, key: 'other' } } };
  expect(formatShellResult(f)).toBeUndefined();
});

test.each([
  ['failed', 127],
  ['failed', 2],
  ['succeeded', 0],
] as const)('presents the original Windows lookup for a %s Job with exit %d', (status, exitCode) => {
  const f = fixture(status);
  const path = 'C:\\Local Tools\\portable-cli.exe';
  const local = 'D:\\My checkout\\bin\\portable-cli.exe';
  const lookup = {
    name: 'portable-cli',
    candidates: [
      { path, source: 'configured_directory' },
      { path: local, source: 'workspace' },
    ],
  };
  f.operation.result = {
    outcome: status,
    content: 'Shell completed',
    details: { exitCode, commandLookup: lookup },
  };
  f.observed.result = f.operation.result;
  f.details.stderr = 'Original lookup error';
  const body = render(f);
  expect(body).toContain('did not resolve "portable-cli"');
  expect(body).toContain(`Exit code: ${exitCode}.`);
  expect(body).toContain(`Candidate from configured tool directory: ${JSON.stringify(path)}`);
  expect(body).toContain(`Candidate from current workspace: ${JSON.stringify(local)}`);
  expect(body).toContain('If the program is still required, check the executable and its runtime');
  expect(body).toContain('Original lookup error');

  f.observed.result = {
    outcome: status,
    content: 'Shell completed',
    details: { exitCode, commandLookup: { ...lookup, name: 'other-cli' } },
  };
  expect(render(f)).not.toContain('Candidate from');
});

for (const name of ['shell.execute', 'shell.read', 'shell.wait', 'shell.stop'] as const)
  test(`${name} presents the original starter UUID without borrowing its Job or observer identity`, () => {
    const f = fixture();
    if (name !== 'shell.execute') lifecycle(f, name);
    const before = structuredClone(f);
    const body = render(f)!;
    expect(body).toContain(`execution_id: ${JSON.stringify(modelExecutionId(f.starter.id))}`);
    expect(body).not.toContain(`execution_id: ${JSON.stringify(modelExecutionId(f.operation.id))}`);
    if (f.execution !== f.starter)
      expect(body).not.toContain(
        `execution_id: ${JSON.stringify(modelExecutionId(f.execution.id))}`,
      );
    expect(body).toContain(`shell_id: ${JSON.stringify(f.ref.key)}`);
    if (name === 'shell.read' || name === 'shell.execute')
      expect(body).toContain(String(f.details.stdout));
    else expect(body).not.toContain(String(f.details.stdout));
    expect(body).not.toContain('stdout:\n');
    expect(body).not.toContain('stderr:');
    expect(f).toEqual(before);
  });

test('a mismatched claimed starter UUID is not formatted as a verified Shell receipt', () => {
  const f = fixture();
  f.details.execution_id = f.operation.id;
  expect(render(f)).toBeUndefined();
});

test('completed command preserves original Unicode streams and usable handle without private records', () => {
  const f = fixture();
  f.details.stdout = '第一行🪁\nJob is a business word\u0000\n';
  f.details.stderr = '程序原文：警告，不等于失败\n';
  f.result.content = canonicalJson(f.details);
  const before = structuredClone(f);
  const body = render(f)!;
  expect(body).toEndWith(`\n\n${f.details.stdout}\n${f.details.stderr}`);
  expect(body).not.toMatch(/^(stdout|stderr):$/m);
  expect(body).toContain(`shell_id: ${JSON.stringify(f.ref.key)}`);
  expect(body).toContain('Exit code: 0');
  expect(body).toContain('supervised processes have stopped');
  for (const secret of ['PRIVATE_MODEL_DECISION', 'originStoreId', 'parentExecutionId'])
    expect(body).not.toContain(secret);
  expect(f).toEqual(before);
});

test('literal stream labels printed by the command are preserved as output', () => {
  const f = fixture();
  f.details.stdout = 'stdout:\n程序自己的标签\n';
  f.details.stderr = 'stderr:\n程序自己的诊断信息\n';
  expect(render(f)).toEndWith(`\n\n${f.details.stdout}\n${f.details.stderr}`);
});

test('exit17 is a command failure with actionable original diagnostic, not an approval refusal', () => {
  const f = fixture('failed');
  f.details.stdout = '';
  f.details.stderr = 'INPUT_NOT_READY: ready.flag must contain READY.\n';
  const body = render(f)!;
  expect(body).toContain('command failed');
  expect(body).toContain('Exit code: 17');
  expect(body).toEndWith(`\n\n${f.details.stderr}`);
  expect(body).not.toMatch(/^(stdout|stderr):$/m);
  expect(body).not.toContain('user denied');
});

test('original command refusal wins over approval of the surrounding tool', () => {
  const f = fixture('failed');
  f.starter.authorization = {
    dispatched: true,
    human: {
      interactionId: 'outer-answer',
      state: 'answered',
      revision: '2',
      acceptedDecisionRevision: '2',
      accepted: true,
      decision: 'approve',
    },
  };
  f.operation.authorization = {
    dispatched: false,
    human: {
      interactionId: 'command-answer',
      state: 'answered',
      revision: '2',
      acceptedDecisionRevision: null,
      accepted: false,
      decision: 'deny',
    },
  };
  f.operation.result = {
    outcome: 'failed',
    content: 'approval_denied',
    details: { adapterAttempted: false, stopConfirmation: null },
  };
  f.observed.result = f.operation.result;
  const body = render(f)!;
  expect(body).toContain('user denied this command');
  expect(body).toContain('It was not executed');
  expect(body).toContain('Do not resubmit');
  expect(body).not.toContain('user approved');
  expect(body).not.toContain('approval_denied');
});

test('numeric refusal feedback only attributes a denial to a verified answer on the original Job', () => {
  const f = fixture('failed');
  const receipt = {
    session_id: 1,
    execution_id: f.starter.id,
    status: 'failed',
    terminal: true,
    has_more: false,
    output: '',
    error_code: 'approval_denied',
  };
  f.operation.result = {
    outcome: 'failed',
    content: 'approval_denied',
    details: { adapterAttempted: false },
  };
  f.observed.result = f.operation.result;
  f.result = {
    outcome: 'failed',
    content: canonicalJson(receipt),
    details: { ...receipt, ref: f.ref, execution: f.observed },
  };
  f.starter.result = f.result;
  expect(formatShellResult(f)).toBeUndefined();
  f.operation.authorization = { dispatched: false };
  const generic = JSON.parse(formatShellResult(f)!);
  expect(generic).toMatchObject(receipt);
  expect(generic.guidance).toContain('Approval was denied');
  expect(generic.guidance).not.toContain('user denied');
  f.observed.result = { outcome: 'failed', content: 'unverified' };
  expect(formatShellResult(f)).toBeUndefined();
});

test('approval timeout continuation does not manufacture a review decision', () => {
  const f = fixture();
  f.operation.authorization!.policy = { evidenceId: 'original-policy', reason: 'timeout_continue' };
  f.starter.authorization = {
    dispatched: true,
    check: {
      executionId: 'review',
      status: 'failed',
      decision: 'unavailable',
      reason: 'timeout',
      requireApproval: false,
    },
  };
  const body = render(f)!;
  expect(body).toContain('approval check timed out');
  expect(body).toContain('without a review decision');
  expect(body).not.toContain('risk review allowed');
  expect(body).not.toContain('user approved');
});

test('reused approval is described as reuse rather than a fresh review', () => {
  const f = fixture();
  f.operation.authorization!.policy = {
    evidenceId: 'original-approved-command',
    reason: 'reused_approval',
  };
  const body = render(f)!;
  expect(body).toContain('existing approval was reused');
  expect(body).not.toContain('risk review allowed');
});

test('an unaccepted approval answer is not reported as user approval', () => {
  const f = fixture();
  f.starter.authorization = {
    dispatched: true,
    human: {
      interactionId: 'stale-answer',
      state: 'answered',
      revision: '2',
      acceptedDecisionRevision: null,
      accepted: false,
      decision: 'approve',
    },
  };
  expect(render(f)).not.toContain('user approved');
});

test('unknown command effects stay unknown even if an outer observation failed', () => {
  const f = fixture('outcome_unknown');
  f.result.outcome = 'failed';
  f.details.stderr = 'original transport text\n';
  const body = render(f)!;
  expect(body).toContain('may still be running or have produced effects');
  expect(body).toContain('Do not restart');
  expect(body).toContain('original transport text\n');
  expect(body).not.toContain('processes have stopped');
});

test('cancellation receipt alone does not establish process stop or undo earlier changes', () => {
  const f = fixture('cancelled');
  f.operation.result = {
    outcome: 'cancelled',
    content: 'Shell cancelled',
    details: { processTreeStopped: false },
  };
  f.observed.result = f.operation.result;
  const body = render(f)!;
  expect(body).toContain('not rolled back');
  expect(body).not.toContain('processes have stopped');
});

test('foreground execution deadline reports cancellation and only separately proven actual stop', () => {
  const f = fixture('cancelled');
  f.details.timedOut = true;
  f.result.outcome = 'failed';
  const body = render(f)!;
  expect(body).toContain('execution deadline');
  expect(body).toContain('cancellation was requested');
  expect(body).toContain('processes have stopped');
});

for (const name of ['shell.stop', 'shell.wait'] as const)
  test(`${name} retains the original running handle and cannot imply stopped processes`, () => {
    const f = lifecycle(fixture(), name);
    f.operation.status = 'running';
    f.operation.result = null;
    f.observed.status = 'running';
    f.observed.result = null;
    if (name === 'shell.stop') f.details.cancelRequested = true;
    else f.details.timedOut = true;
    const body = render(f)!;
    expect(body).toContain(`shell_id: ${JSON.stringify(f.ref.key)}`);
    expect(body).not.toContain('processes have stopped');
    expect(body).not.toContain('command finished');
    expect(body).toContain(name === 'shell.stop' ? 'does not confirm' : 'wait did not stop');
  });

test('background admission is not command completion', () => {
  const f = fixture();
  f.starter.input = { command: 'printf original', background: true };
  delete f.details.execution;
  f.details.accepted = true;
  const body = render(f)!;
  expect(body).toContain('accepted for background execution');
  expect(body).toContain('Completion has not been confirmed');
  expect(body).not.toContain('command finished');
});

test('paged original output keeps stream order, Unicode, cursor and missing-byte qualification', () => {
  const f = lifecycle(fixture(), 'shell.read');
  delete f.details.stdout;
  delete f.details.stderr;
  const scope = { kind: 'shell_output', ref: f.ref };
  f.execution.input = {
    shellId: f.ref.key!,
    cursor: modelCursor(scope, { afterSeq: '1', upperSeq: '4' }),
  };
  f.details.next_cursor = modelCursor(scope, { afterSeq: '4' });
  f.details.caught_up = true;
  f.details.terminal = true;
  f.details.output = {
    items: [
      {
        executionId: f.operation.id,
        seq: '2',
        throughSeq: '2',
        stream: 'stderr',
        content: '原错误🪁\n',
        droppedBytes: '7',
      },
      {
        executionId: f.operation.id,
        seq: '3',
        throughSeq: '3',
        stream: 'stderr',
        content: '',
        droppedBytes: '9',
      },
      {
        executionId: f.operation.id,
        seq: '4',
        throughSeq: '4',
        stream: 'stdout',
        content: '下一行\n',
        droppedBytes: '0',
      },
    ],
    highWaterSeq: '4',
  };
  const body = render(f)!;
  const errorOutput = body.indexOf('原错误🪁\n');
  expect(errorOutput).toBeGreaterThan(-1);
  expect(body.indexOf('下一行\n')).toBeGreaterThan(errorOutput);
  expect(body).toContain('Output bytes unavailable: 7');
  expect(body).toContain('Output bytes unavailable: 9 (stderr).');
  expect(body).not.toMatch(/^(stdout|stderr):$/m);
  expect(body).toContain(JSON.stringify(f.details.next_cursor));
  expect(body).toContain('"caught_up":true');
  expect(body).toContain('"terminal":true');
});

test('a bounded output preview remains explicitly incomplete and recovers the same shell', () => {
  const f = fixture();
  f.details.truncated = true;
  const body = render(f)!;
  expect(body).toContain('This output is incomplete');
  expect(body).toContain('Inspect the original execution for retained output');
  expect(body).not.toContain('shell_read');
  expect(body).toContain('do not rerun');
  expect(body).toContain(f.details.stdout as string);
});

test('the default model preview preserves both ends within the approximate 10000-token budget', () => {
  const f = fixture();
  f.details.stdout = `start 🪁${'你'.repeat(15000)}end`;
  const body = render(f)!;
  expect(body).toContain('start 🪁');
  expect(body).toContain('end');
  expect(body).toContain('Model output preview omitted');
  expect(body).not.toContain('\uFFFD');
  expect(Buffer.byteLength(body)).toBeLessThan(40500);
  expect(f.details.stdout).toEndWith(`${'你'.repeat(15000)}end`);
});

test('a smaller receiving model trims a saved Shell output without rewriting the original receipt', () => {
  const f = fixture();
  const saved = `stdout:\nstart 🪁${'你'.repeat(1500)}end`;
  for (const key of ['stdout', 'stderr', 'stdoutBytes', 'stderrBytes']) delete f.details[key];
  f.details.outputFormat = 'model-preview';
  f.details.outputLimited = false;
  f.result.content = saved;
  expect(formatShellResult(f)).toContain(saved);
  const smaller = formatShellResult({ ...f, modelTokenLimit: 100 })!;
  expect(smaller).toContain('stdout:\nstart 🪁');
  expect(smaller).toContain('Model output preview omitted');
  expect(smaller).toContain('end\n');
  expect(smaller).not.toContain(saved);
  expect(smaller).not.toContain('\uFFFD');
  const output = smaller.slice(
    smaller.indexOf('stdout:'),
    smaller.indexOf('\nInspect the original'),
  );
  expect(Buffer.byteLength(output)).toBeLessThanOrEqual(400);
  const smallest = formatShellResult({ ...f, modelTokenLimit: 1 })!;
  expect(smallest).toContain('\n…\nInspect the original execution');
  expect(f.result.content).toBe(saved);
});

for (const damage of [
  'reference',
  'reference-store',
  'handle',
  'parent',
  'owner',
  'store',
  'starter-owner',
  'command',
  'permission',
  'output-owner',
] as const)
  test(`${damage} mismatch cannot borrow an original command receipt or approval`, () => {
    const f = fixture();
    if (damage === 'reference') f.ref.executionId = 'another-command';
    if (damage === 'reference-store') f.ref.originStoreId = 'another-store';
    if (damage === 'handle') f.ref.key = 'another-shell';
    if (damage === 'parent') f.operation.parentExecutionId = 'another-start';
    if (damage === 'owner') f.operation.sessionId = 'another-agent';
    if (damage === 'store') f.operation.originStoreId = 'another-store';
    if (damage === 'starter-owner') f.starter.sessionId = 'another-agent';
    if (damage === 'command') f.operation.input = { command: 'different effect' };
    if (damage === 'permission')
      f.operation.input = {
        command: 'printf original',
        permissions: { filesystem: 'full_access', network: 'internet' },
      };
    if (damage === 'output-owner')
      f.details.output = {
        highWaterSeq: '1',
        items: [{ executionId: 'foreign', stream: 'stdout', content: 'FOREIGN_OUTPUT' }],
      };
    expect(render(f)).toBeUndefined();
  });

test('unmatched saved payload cannot be shortened into a trusted command result', () => {
  const f = fixture();
  f.result.content = '{"unrelated":"FOREIGN_OUTPUT"}';
  expect(formatShellResult(f)).toBeUndefined();
});

test('an original command rejection preserves its verified review reason without leaking the execution envelope', () => {
  const f = fixture('failed');
  const reason = 'The command deletes protected source data.';
  f.operation.authorization = {
    dispatched: false,
    check: {
      executionId: 'original-check',
      status: 'succeeded',
      decision: 'reject',
      reason,
      requireApproval: false,
    },
  };
  f.operation.result = {
    outcome: 'failed',
    content: 'Permission denied; this job was not executed. Reason: hidden-wrapper',
    details: { code: 'permission_denied', reason, adapterAttempted: false },
  };
  f.observed.result = f.operation.result;
  const body = render(f)!;
  expect(body).toContain('Automatic approval rejected this request.');
  expect(body).toContain('avoids the denied effect');
  expect(body).toContain('continue any independent work');
  expect(body).toContain(reason);
  expect(body).toContain('It was not executed.');
  expect(body).not.toContain('hidden-wrapper');
  expect(body).not.toContain('permission_denied');
  expect(body).not.toMatch(/\bjob\b/i);
  expect(f.operation.result).toMatchObject({ content: expect.stringContaining('this job') });
});

for (const droppedBytes of ['9', null])
  test(`saved paged output preserves structured gap ${droppedBytes} when re-trimmed`, () => {
    const f = lifecycle(fixture(), 'shell.read');
    const original = shellOutputPreview(
      {
        output: {
          items: [
            {
              executionId: f.operation.id,
              stream: 'stdout',
              content: 'a'.repeat(1000),
              droppedBytes: '0',
            },
            { executionId: f.operation.id, stream: 'stderr', content: '', droppedBytes },
            {
              executionId: f.operation.id,
              stream: 'stdout',
              content: 'z'.repeat(1000),
              droppedBytes: '0',
            },
          ],
        },
      },
      f.operation.id,
      10000,
    )!;
    for (const key of ['stdout', 'stderr', 'droppedBytes', 'truncated']) delete f.details[key];
    Object.assign(f.details, {
      outputFormat: 'model-preview',
      outputLimited: false,
      outputGaps: original.gaps,
      next_cursor: 'next',
      caught_up: true,
      terminal: true,
    });
    f.result.content = original.text;
    const before = canonicalJson(f.result);
    const smaller = formatShellResult({ ...f, modelTokenLimit: 100 })!;
    const warning =
      droppedBytes === null
        ? 'Output gap in stderr (byte count unavailable for this page).'
        : 'Output bytes unavailable: 9 (stderr).';
    expect(smaller).toContain(warning);
    expect(smaller).toContain('Model output preview omitted');
    expect(smaller).toContain('Output cursor:');
    expect(smaller).toContain('Inspect the original execution for its retained output');
    expect(canonicalJson(f.result)).toBe(before);
    const output = smaller.slice(
      smaller.indexOf('\n\n') + 2,
      smaller.indexOf('\nInspect the original'),
    );
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(400);
    f.details.outputGaps = [];
    expect(formatShellResult({ ...f, modelTokenLimit: 100 })).not.toContain(warning);
    f.details.outputGaps = [{ stream: 'stderr', droppedBytes: 'not-a-count' }];
    expect(formatShellResult({ ...f, modelTokenLimit: 100 })).toBeUndefined();
  });
