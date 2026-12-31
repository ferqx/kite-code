import { expect, test } from 'bun:test';
import type { NativeResult, NativeSelection } from '../src/native-bridge';
import {
  nativeContinuationAcceptedPhase,
  nativeContinuationIntent,
  nativeContinuationTarget,
  nativeInputErrorText,
  nativePlanReviewAwaitingAnswer,
  nativeTextIntent,
} from '../src/native-input';
import { promptTextForSend } from '../src/prompt-text';

const revisionInputs = [
  { extensionId: 'builtin.planning', definitionVersion: '1', input: { mode: 'revision' } },
];

test('submitted prompts remove every final LF or CRLF without trimming Markdown whitespace', () => {
  for (const ending of ['', '\n', '\n\n\n', '\r\n', '\r\n\r\n', '\r\n\n\r']) {
    expect(promptTextForSend(`  first  \n\n雪🙂 last  ${ending}`)).toBe('  first  \n\n雪🙂 last  ');
  }
  expect(promptTextForSend('\n\r\n')).toBe('');
  expect(promptTextForSend('text\n \n\n')).toBe('text\n ');
});

test('a root plan gates the main prompt even when the pending page omits its card', () => {
  const selection = {
    storeId: 'store',
    session: { id: 'root' },
    runs: [
      {
        id: 'run',
        isActive: true,
        status: 'waiting_interaction',
        originStoreId: 'store',
        sessionId: 'root',
      },
    ],
    executions: [
      {
        kind: 'tool',
        definitionId: 'planning.review',
        originStoreId: 'store',
        sessionId: 'root',
        runId: 'run',
        status: 'running',
      },
    ],
    interactions: [],
  } as unknown as NativeSelection;
  const parent = {
    id: 'root-card',
    kind: 'plan_review',
    state: 'pending',
    originStoreId: 'store',
    sessionId: 'root',
    presentationSessionId: 'root',
  } as NativeSelection['interactions'][number];
  const child = { ...parent, id: 'child-card', sessionId: 'child' };
  expect(nativePlanReviewAwaitingAnswer(selection)).toBe(true);
  expect(nativePlanReviewAwaitingAnswer({ ...selection, interactions: [parent, child] })).toBe(
    true,
  );
  expect(
    nativePlanReviewAwaitingAnswer({
      ...selection,
      interactions: [parent, { ...parent, id: 'another' }],
    }),
  ).toBe(true);
  expect(
    nativePlanReviewAwaitingAnswer({ ...selection, executions: [], interactions: [child] }),
  ).toBe(false);
});

test('Native ordinary sends always queue during an active Run, including compression/reset', () => {
  const selection = {
    storeId: 'original-store',
    session: { id: 'original-session', contextSelectionId: 'original-selection' },
    runs: [{ id: 'original-run', isActive: true, originCommandId: 'origin' }],
    activeCommand: {
      id: 'origin',
      sessionId: 'original-session',
      originStoreId: 'original-store',
      kind: 'context.compress',
    },
  } as unknown as NativeSelection;
  for (const kind of ['context.compress', 'context.compression.reset'] as const) {
    selection.activeCommand!.kind = kind;
    const intent = nativeTextIntent(selection, 'new-command', 'complete follow-up');
    expect(intent).toEqual({
      kind: 'input.follow_up',
      commandId: 'new-command',
      expectedStoreId: 'original-store',
      afterRunId: 'original-run',
      contextSelectionId: 'original-selection',
      content: 'complete follow-up',
      extensionInputs: revisionInputs,
    });
    selection.session.contextSelectionId = 'later-selection';
    expect(intent.kind === 'input.follow_up' && intent.contextSelectionId).toBe(
      'original-selection',
    );
    selection.session.contextSelectionId = 'original-selection';
  }
  selection.activeCommand!.kind = 'run.start';
  expect(nativeTextIntent(selection, 'new-command', 'steer')).toMatchObject({
    kind: 'input.follow_up',
    afterRunId: 'original-run',
    contextSelectionId: 'original-selection',
  });
  expect(nativeTextIntent({ ...selection, runs: [] }, 'new-command', 'new')).toMatchObject({
    kind: 'run.start',
    extensionInputs: revisionInputs,
  });
  expect(() =>
    nativeTextIntent({ ...selection, activeCommand: undefined }, 'new-command', 'unknown'),
  ).toThrow('active_command_identity_unavailable');
  expect(() =>
    nativeTextIntent({ ...selection, permissionUnavailable: true }, 'new-command', 'stale'),
  ).toThrow('session_view_unavailable');
});

test('Native explicit Plan freezes a new Run or queued follow-up with the closed original planning input', () => {
  const selection = {
    storeId: 'original-store',
    session: { id: 'original-session', contextSelectionId: 'original-selection' },
    runs: [],
  } as unknown as NativeSelection;
  const extensionInputs = [
    { extensionId: 'builtin.planning', definitionVersion: '1', input: { mode: 'plan' } },
  ];
  expect(nativeTextIntent(selection, 'plan-command', '  original plan\n雪🙂 ', true)).toEqual({
    kind: 'run.start',
    expectedStoreId: 'original-store',
    commandId: 'plan-command',
    content: '  original plan\n雪🙂 ',
    extensionInputs,
  });
  const active = {
    ...selection,
    runs: [{ id: 'original-run', isActive: true, originCommandId: 'original-command' }],
    activeCommand: {
      id: 'original-command',
      sessionId: 'original-session',
      originStoreId: 'original-store',
      kind: 'run.start',
    },
  } as unknown as NativeSelection;
  const queued = nativeTextIntent(active, 'queued-plan', 'next plan', true);
  expect(queued).toEqual({
    kind: 'input.follow_up',
    expectedStoreId: 'original-store',
    commandId: 'queued-plan',
    content: 'next plan',
    afterRunId: 'original-run',
    contextSelectionId: 'original-selection',
    extensionInputs,
  });
  selection.session.contextSelectionId = 'later-selection';
  expect(queued.kind === 'input.follow_up' && queued.contextSelectionId).toBe('original-selection');
  expect(nativeTextIntent(active, 'ordinary', 'ordinary text').kind).toBe('input.follow_up');
});

test('Native input freezes next model and temporary effort only for a new root Run; active steering keeps the original route', () => {
  const selection = {
    storeId: 'original-store',
    session: { id: 'original-session', contextSelectionId: 'selection' },
    runs: [],
  } as unknown as NativeSelection;
  const choice = { modelId: 'actual-model-b', reasoningEffort: 'high' as const };
  const first = nativeTextIntent(selection, 'first', 'original', false, choice);
  expect(first).toMatchObject({
    kind: 'run.start',
    modelId: 'actual-model-b',
    reasoningEffort: 'high',
  });
  choice.modelId = 'later-model';
  expect(first.kind === 'run.start' && first.modelId).toBe('actual-model-b');
  const active = {
    ...selection,
    runs: [{ id: 'run', isActive: true, originCommandId: 'origin' }],
    activeCommand: {
      id: 'origin',
      sessionId: 'original-session',
      originStoreId: 'original-store',
      kind: 'run.start',
    },
  } as unknown as NativeSelection;
  const queued = nativeTextIntent(active, 'queued', 'ordinary input', false, choice);
  expect(queued).toMatchObject({
    kind: 'input.follow_up',
    modelId: 'later-model',
    reasoningEffort: 'high',
  });
  expect(nativeTextIntent(active, 'follow-up', 'next plan', true, choice)).toMatchObject({
    kind: 'input.follow_up',
    afterRunId: 'run',
    modelId: 'later-model',
    reasoningEffort: 'high',
  });
});

test('Native unconfirmed ownership freezes queued follow-up identity and next model without changing Plan or the old Run', () => {
  const selection = {
    storeId: 'store',
    session: { id: 'session', contextSelectionId: 'context' },
    runs: [
      {
        id: 'original-run',
        isActive: true,
        originCommandId: 'original-command',
        status: 'running',
      },
    ],
    activeCommand: {
      id: 'original-command',
      sessionId: 'session',
      originStoreId: 'store',
      kind: 'run.start',
    },
  } as unknown as NativeSelection;
  const before = structuredClone(selection);
  const intent = nativeTextIntent(selection, 'new-command', '  precise input 雪🙂 ', false, {
    modelId: 'next-model',
    reasoningEffort: 'high',
  });
  expect(intent).toEqual({
    kind: 'input.follow_up',
    commandId: 'new-command',
    expectedStoreId: 'store',
    content: '  precise input 雪🙂 ',
    afterRunId: 'original-run',
    contextSelectionId: 'context',
    modelId: 'next-model',
    reasoningEffort: 'high',
    extensionInputs: revisionInputs,
  });
  expect(selection).toEqual(before);
  expect(nativeTextIntent(selection, 'held-command', 'held input').kind).toBe('input.follow_up');
  expect(() =>
    nativeTextIntent({ ...selection, activeCommand: undefined }, 'x', 'x', false, undefined),
  ).toThrow('active_command_identity_unavailable');
  expect(() =>
    nativeTextIntent({ ...selection, permissionUnavailable: true }, 'x', 'x', false, undefined),
  ).toThrow('session_view_unavailable');
});

test('local draft storage failures explain that no message was sent without blaming the model', () => {
  for (const code of [
    'draft_storage_unavailable',
    'draft_revision_conflict',
    'browser_draft_save_unconfirmed',
    'draft_not_loaded',
    'draft_changed_before_send',
  ]) {
    expect(nativeInputErrorText('failed', code)).toContain('消息没有发送');
    expect(nativeInputErrorText('failed', code)).not.toContain('模型');
    expect(nativeInputErrorText('unknown', code)).toBe('发送结果尚未确认，稍后将自动核对原提交。');
  }
});

test('an unavailable native file component gives recovery advice for an unsent input only', () => {
  expect(nativeInputErrorText('failed', 'file_native_unavailable')).toBe(
    '本地文件处理组件不可用，消息未发送。请保留草稿和附件，待文件处理恢复后重试。',
  );
  expect(nativeInputErrorText('unknown', 'file_native_unavailable')).toBe(
    '发送结果尚未确认，稍后将自动核对原提交。',
  );
});

test('retry guidance requires a confirmed first-input reservation and preserves specific failures', () => {
  const unknownFailure = 'fixture_pre_journal_rejection';
  expect(nativeInputErrorText('failed', unknownFailure, true)).toContain('原会话');
  expect(nativeInputErrorText('failed', unknownFailure)).not.toContain('原会话');
  expect(nativeInputErrorText('unknown', unknownFailure, true)).toBe(
    nativeInputErrorText('unknown', unknownFailure),
  );
  expect(nativeInputErrorText('failed', 'file_native_unavailable', true)).toBe(
    nativeInputErrorText('failed', 'file_native_unavailable'),
  );
});

test('typed first-send credential and model failures provide distinct recovery advice without blaming the server', () => {
  expect(nativeInputErrorText('failed', 'credential_unavailable')).toContain(
    '本机无法读取已保存的模型凭据',
  );
  expect(nativeInputErrorText('failed', 'model_credential_readiness_unavailable')).toContain(
    '未能核验所选模型的凭据状态',
  );
  expect(nativeInputErrorText('failed', 'model_selection_unavailable')).toContain(
    '所选模型暂不可用',
  );
  expect(nativeInputErrorText('failed', 'model_reasoning_effort_unsupported')).toContain(
    '该模型不支持所选思考强度',
  );
  expect(nativeInputErrorText('unknown', 'credential_unavailable')).toBe(
    '发送结果尚未确认，稍后将自动核对原提交。',
  );
});

test('empty Send only targets the latest stopped root task in the exact selected context', () => {
  const run = {
    id: 'stopped',
    sessionId: 's',
    originStoreId: 'store',
    contextSelectionId: 'selected',
    isActive: false,
    status: 'cancelled',
    reason: 'cancel_requested',
  };
  const selection = {
    storeId: 'store',
    session: { id: 's', contextSelectionId: 'selected' },
    runs: [run],
  } as unknown as NativeSelection;
  expect(nativeContinuationTarget(selection)).toEqual({
    runId: 'stopped',
    contextSelectionId: 'selected',
  });
  const continuation = nativeContinuationTarget(selection)!;
  expect(
    nativeContinuationIntent(selection, 'continue', continuation, {
      modelId: 'chosen',
      reasoningEffort: 'medium',
    }),
  ).toEqual({
    kind: 'run.start',
    expectedStoreId: 'store',
    commandId: 'continue',
    content: '',
    continuation,
    modelId: 'chosen',
    reasoningEffort: 'medium',
  });
  expect(nativeContinuationAcceptedPhase({ phase: 'terminal' } as NativeResult)).toBe('terminal');
  expect(() =>
    nativeContinuationAcceptedPhase({
      phase: 'failed',
      error: 'input_target_changed',
    } as unknown as NativeResult),
  ).toThrow('input_target_changed');
  for (const changed of [
    { ...run, reason: 'service_shutdown' },
    { ...run, status: 'interrupted', reason: 'owner_lost' },
  ]) {
    expect(
      nativeContinuationTarget({ ...selection, runs: [changed] } as unknown as NativeSelection)
        ?.runId,
    ).toBe('stopped');
  }
  for (const invalid of [
    { ...selection, runs: [] },
    { ...selection, viewLoading: true },
    { ...selection, runs: [{ ...run, status: 'completed' }] },
    { ...selection, runs: [{ ...run, status: 'failed' }] },
    { ...selection, runs: [{ ...run, isActive: true }] },
    { ...selection, runs: [{ ...run, contextSelectionId: 'old' }] },
    { ...selection, runs: [{ ...run, reason: 'child_deadline_exceeded' }] },
    { ...selection, runs: [run, { ...run, id: 'newer', status: 'completed' }] },
  ]) {
    expect(nativeContinuationTarget(invalid as unknown as NativeSelection)).toBeUndefined();
  }
  expect(nativeTextIntent(selection, 'new', 'new explicit request')).toMatchObject({
    kind: 'run.start',
    content: 'new explicit request',
  });
  expect(nativeTextIntent(selection, 'new', 'new explicit request')).not.toHaveProperty(
    'continuation',
  );
});
