import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  type AgentClient,
  ClientError,
  type Execution,
  type Message,
  type Run,
} from '@kite-ai/client';
import { decodeNativeRequest } from '../../electron/native-ipc';
import { nativeLiveShellInputFact } from '../../electron/tool-message-fact';
import { authorizationApproval, desktopToolMessage } from '../../src/native-tool-messages';
import {
  nativeShellCommandChunkBytes,
  nativeToolMessagePageBytes,
} from '../../src/tool-messages-bridge';
import { fixture } from './fixture';

export function registerContextTests() {
  test('only verified terminal Run facts survive session navigation; current observation and message identity still gate reuse', async () => {
    let permission = true;
    const f = fixture(() => permission);
    f.add('stable', 'succeeded', 'terminal');
    f.add('active', 'succeeded', 'live');
    f.messages.set('other', { ...f.messages.get('stable')!, id: 'other', sessionId: 'other' });
    const reads: string[] = [];
    let live = true;
    const info = (dataAvailability: 'available' | 'unavailable' = 'available') =>
      ({ dataAvailability }) as Awaited<ReturnType<AgentClient['verifyConnection']>>;
    f.client.verifyConnection = async () => info();
    f.client.getRun = async (id) => {
      reads.push(id);
      const isActive = live && id === 'live';
      return {
        id,
        originStoreId: 'store',
        originCommandId: `work-${id}`,
        sessionId: f.scope.sessionId,
        status: isActive ? 'running' : 'completed',
        isActive,
        createdAt: 1000,
        finishedAt: isActive ? null : 3000,
        reason: null,
      };
    };
    const read = (messageIds: string[]) =>
      f.manager.runs({
        method: 'toolMessages.runs',
        generation: f.scope.generation,
        viewSelection: f.scope.viewSelection,
        historyEpoch: f.scope.historyEpoch,
        readId: crypto.randomUUID(),
        messageIds,
      });
    expect((await read(['stable', 'active'])).runs.map(({ status }) => status)).toEqual([
      'completed',
      'running',
    ]);
    f.manager.release(true);
    f.scope = { ...f.scope, sessionId: 'other', viewSelection: 3 };
    expect((await read(['other'])).runs[0]?.sessionId).toBe('other');
    f.manager.release(true);
    f.scope = { ...f.scope, sessionId: 's', viewSelection: 4 };
    live = false;
    expect((await read(['stable', 'active'])).runs.map(({ status }) => status)).toEqual([
      'completed',
      'completed',
    ]);
    expect(reads).toEqual(['terminal', 'live', 'terminal', 'live']);
    f.messages.set('revised', { ...f.messages.get('stable')!, id: 'revised' });
    await read(['revised']);
    expect(reads).toHaveLength(5);
    let verification = 0;
    f.client.verifyConnection = async () =>
      info(++verification === 1 ? 'available' : 'unavailable');
    await expect(read(['revised'])).rejects.toMatchObject({ code: 'native_selection_changed' });
    expect(reads).toHaveLength(5);
    f.client.verifyConnection = async () => info();
    f.scope = { ...f.scope, historyEpoch: 1 };
    await read(['revised']);
    expect(reads).toHaveLength(6);
    f.client.verifyConnection = async () => {
      permission = false;
      return info('unavailable');
    };
    f.client.getRun = async () => {
      throw new ClientError('permission_denied');
    };
    await expect(read(['revised'])).rejects.toMatchObject({ code: 'permission_denied' });
  });

  test('restored source and sealed Fork ask_user receipts preserve the original questions and human answers as read-only facts', async () => {
    const f = fixture();
    f.add('restored-ask', 'succeeded', 'original-run', 'ask_user');
    const call = f.messages.get('call-restored-ask')!,
      message = f.messages.get('restored-ask')!,
      execution = f.executions.get('execution-restored-ask')!;
    const questions = [{ question: '保留哪个实现？', options: [{ label: '原PC界面' }] }];
    call.toolCalls![0]!.arguments = JSON.stringify({ questions });
    message.content = JSON.stringify({ answer: '原PC界面', answers: { q1: '原PC界面' } });
    execution.originStoreId = 'original-store';
    execution.result = { outcome: 'succeeded', content: message.content };
    f.client.getRun = async () => {
      throw Error('source_run_state_must_not_be_read');
    };
    try {
      const direct = await f.list([message.id]);
      expect(direct.entries[0]!.ask).toEqual({
        questions: [{ id: 'q1', question: questions[0]!.question }],
        summary: '原PC界面',
        answers: { q1: '原PC界面' },
      });
      for (const row of [call, message]) {
        row.originMessage = {
          storeId: 'original-store',
          sessionId: 'source',
          messageId: `original-${row.id}`,
          runId: 'original-run',
        };
        row.runId = null;
      }
      execution.sessionId = 'source';
      execution.authorization = { dispatched: false };
      const sealed = await f.list([message.id]);
      expect(sealed.entries[0]!.ask).toEqual(direct.entries[0]!.ask);
      expect(sealed.entries[0]!.authorization).toBeUndefined();
      expect(message.originMessage!.storeId).toBe('original-store');
      execution.toolCallId = message.toolCallId;
      execution.toolInput = { questions };
      f.messages.delete(call.id);
      expect((await f.list([message.id])).entries[0]!.ask).toEqual(direct.entries[0]!.ask);
      expect(f.reads).toEqual([execution.id, execution.id, execution.id]);
    } finally {
      f.manager.release();
    }
  });
  test('a single ask_user receipt recovers its original title when the Model call is outside the history page', async () => {
    const f = fixture();
    f.add('one-question', 'succeeded', 'one-question', 'ask_user');
    const message = f.messages.get('one-question')!;
    const originalCall = f.messages.get('call-one-question')!;
    const execution = f.executions.get('execution-one-question')!;
    const question = '你希望采用哪些方案？';
    const options = ['方案一', '方案二', '方案三'].map((label) => ({ label, description: label }));
    const input = { questions: [{ question, options, multiple: true }] };
    const labels = options.map(({ label }) => label);
    const result = JSON.stringify({ answer: labels.join(', '), answers: { q1: labels } });
    const expected = {
      questions: [{ id: 'q1', question }],
      summary: labels.join(', '),
      answers: { q1: labels.join(', ') },
    };
    message.content = result;
    execution.result = { outcome: 'succeeded', content: result };
    execution.toolCallId = message.toolCallId;
    execution.toolInput = input;
    f.messages.delete(originalCall.id);

    expect((await f.list([message.id])).entries[0]!.ask).toEqual(expected);
    message.content = result.slice(0, 15);
    message.deferredText = {
      bytes: String(Buffer.byteLength(result)),
      sha256: createHash('sha256').update(result).digest('hex'),
    };
    expect((await f.list([message.id])).entries[0]!.ask).toEqual(expected);

    originalCall.toolCalls![0]!.arguments = JSON.stringify(input);
    f.messages.set(originalCall.id, originalCall);
    expect((await f.list([message.id])).entries[0]!.ask).toEqual(expected);
    originalCall.toolCalls![0]!.arguments = JSON.stringify({
      questions: [{ ...input.questions[0], question: '另一个问题' }],
    });
    expect((await f.list([message.id])).entries[0]!.ask?.questions).toEqual([]);
    originalCall.toolCalls!.push({ ...originalCall.toolCalls![0]! });
    expect((await f.list([message.id])).entries[0]!.ask?.questions).toEqual([]);
    f.messages.delete(originalCall.id);
    execution.toolCallId = 'other-call';
    expect((await f.list([message.id])).entries[0]!.ask?.questions).toEqual([]);
  });

  test('known ask_user receipts keep the actual human answer and information cancellation; an ambiguous request or future version cannot invent question ownership', async () => {
    const f = fixture();
    const questions = [
      {
        question: '选择主线 雪🙂',
        options: [
          { label: '保留原代码', description: '完整迁入' },
          { label: '继续阅读', description: '查看源码' },
        ],
      },
      {
        question: '补充约束',
        options: [
          { label: 'macOS', description: '宿主优先' },
          { label: '等待', description: '暂缓' },
        ],
      },
    ];
    const set = (id: string, value: unknown) => {
      f.add(id, 'succeeded', `run-${id}`, 'ask_user');
      f.messages.get(`call-${id}`)!.toolCalls![0]!.arguments = JSON.stringify({ questions });
      const content = JSON.stringify(value);
      f.messages.get(id)!.content = content;
      f.executions.get(`execution-${id}`)!.result = { outcome: 'succeeded', content };
    };
    set('answered', {
      answer: '选择主线 雪🙂: 保留原代码\n补充约束:  原文 雪🙂\r\n',
      answers: { q1: '保留原代码', q2: ' 原文 雪🙂\r\n' },
    });
    const answered = (await f.list(['answered'])).entries[0]!;
    expect(answered.ask?.questions).toEqual([
      { id: 'q1', question: questions[0]!.question },
      { id: 'q2', question: questions[1]!.question },
    ]);
    expect(answered.ask?.answers).toEqual({ q1: '保留原代码', q2: ' 原文 雪🙂\r\n' });
    expect(answered.status).toBe('succeeded');
    set('answered-multiple', {
      answer: '选择主线 雪🙂: 保留原代码, 继续阅读, 测试, 文档, 补充原文\n补充约束: macOS',
      answers: { q1: ['保留原代码', '继续阅读', '测试', '文档', '补充原文'], q2: 'macOS' },
    });
    f.messages.get('call-answered-multiple')!.toolCalls![0]!.arguments = JSON.stringify({
      questions: [
        {
          ...questions[0],
          multiple: true,
          options: [
            ...questions[0]!.options,
            { label: '测试', description: '验证' },
            { label: '文档', description: '说明' },
          ],
        },
        questions[1],
      ],
    });
    expect((await f.list(['answered-multiple'])).entries[0]!.ask?.answers).toEqual({
      q1: '保留原代码, 继续阅读, 测试, 文档, 补充原文',
      q2: 'macOS',
    });
    set('cancelled-info', { cancelled: true });
    const cancelled = (await f.list(['cancelled-info'])).entries[0]!;
    expect(cancelled.ask?.cancelled).toBe(true);
    expect(cancelled.status).toBe('succeeded');
    f.messages
      .get('call-answered')!
      .toolCalls!.push({ ...f.messages.get('call-answered')!.toolCalls![0]! });
    expect((await f.list(['answered'])).entries[0]!.ask?.questions).toEqual([]);
    expect((await f.list(['answered'])).entries[0]!.ask?.summary).toBe(answered.ask?.summary);
    f.executions.get('execution-answered')!.definitionVersion = 'future';
    expect((await f.list(['answered'])).entries[0]!.ask).toBeUndefined();
  });

  test('only exact Core pre-dispatch freshness receipts gain neutral display facts, including cold original history', async () => {
    const f = fixture();
    const make = (id: string, code = 'context_refresh_required') => {
      f.add(id, 'failed', id, 'files.read');
      const message = f.messages.get(id)!,
        execution = f.executions.get(`execution-${id}`)!;
      message.content = code;
      execution.result = {
        outcome: 'failed',
        content: code,
        details: { code, adapterAttempted: false, dispatchCommitted: false },
      };
      execution.authorization = { dispatched: false };
      return { message, execution };
    };
    try {
      make('context');
      make('capability', 'capability_refresh_required');
      make('forged-dispatched').execution.authorization = { dispatched: true };
      delete make('missing-dispatch').execution.authorization;
      make('missing-adapter-proof').execution.result = {
        outcome: 'failed',
        content: 'context_refresh_required',
        details: { code: 'context_refresh_required', dispatchCommitted: false },
      };
      make('wrong-code', 'approval_denied');
      make('body-only').execution.result = {
        outcome: 'failed',
        content: 'context_refresh_required',
      };
      const inconsistent = make('inconsistent');
      inconsistent.execution.result = {
        outcome: 'failed',
        content: 'context_refresh_required',
        details: {
          code: 'capability_refresh_required',
          adapterAttempted: false,
          dispatchCommitted: false,
        },
      };
      const unknown = make('unknown');
      unknown.execution.status = 'outcome_unknown';
      unknown.execution.result = {
        outcome: 'outcome_unknown',
        content: unknown.message.content,
        details: {
          code: 'context_refresh_required',
          adapterAttempted: false,
          dispatchCommitted: false,
        },
      };
      const cancelled = make('cancelled-refresh');
      cancelled.execution.status = 'cancelled';
      cancelled.execution.result = {
        outcome: 'cancelled',
        content: cancelled.message.content,
        details: {
          code: 'context_refresh_required',
          adapterAttempted: false,
          dispatchCommitted: false,
        },
      };
      const success = make('successful-refresh');
      success.execution.status = 'succeeded';
      success.execution.result = {
        outcome: 'succeeded',
        content: success.message.content,
        details: {
          code: 'context_refresh_required',
          adapterAttempted: false,
          dispatchCommitted: false,
        },
      };
      for (const id of ['cancelled-refresh', 'successful-refresh'])
        expect((await f.list([id])).entries[0]?.decisionRefresh).toBeUndefined();
      const ids = [
        'context',
        'capability',
        'forged-dispatched',
        'missing-dispatch',
        'missing-adapter-proof',
        'wrong-code',
        'body-only',
        'inconsistent',
        'unknown',
      ];
      const original = structuredClone([...f.executions.values()]);
      const entries = (await f.list(ids)).entries;
      expect(entries.map((entry) => entry.decisionRefresh)).toEqual([
        'context_refresh_required',
        'capability_refresh_required',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
      expect(entries.map((entry) => entry.status)).toEqual([
        ...Array(8).fill('failed'),
        'outcome_unknown',
      ]);
      expect([...f.executions.values()]).toEqual(original);
      // A cold restored view proves the original Execution, without gaining current approval authority.
      f.scope = { ...f.scope, storeId: 'restored' };
      f.messages.get('context')!.originMessage = {
        storeId: 'store',
        sessionId: 's',
        messageId: 'original-context',
        runId: 'context',
      };
      const cold = (await f.list(['context'])).entries[0]!;
      expect(cold.decisionRefresh).toBe('context_refresh_required');
      expect(cold.status).toBe('failed');
      expect(cold.authorization).toBeUndefined();
      f.executions.get('execution-context')!.runId = 'unrelated-run';
      await expect(f.list(['context'])).rejects.toMatchObject({
        code: 'tool_message_identity_mismatch',
      });
    } finally {
      f.manager.release();
    }
  });

  test('current context uses the original request forecast and full window, independently of cached or cumulative usage', async () => {
    const f = fixture();
    const message: Message = {
      id: 'context-message',
      sessionId: 's',
      runId: 'run',
      seq: '1',
      role: 'assistant',
      status: 'complete',
      content: 'answer',
      sourceIds: ['model'],
    };
    f.messages.set(message.id, message);
    f.executions.set('model', {
      id: 'model',
      originStoreId: 'store',
      sessionId: 's',
      runId: 'run',
      kind: 'model',
      definitionId: 'route',
      definitionVersion: '1',
      resultRevision: '1',
      cancelRequestedAt: null,
      status: 'succeeded',
      result: { content: 'answer', usage: { inputTokens: 100000, cachedInputTokens: 99000 } },
    } as Execution);
    const reads: unknown[] = [];
    let failure: ClientError | undefined;
    let legacy = false;
    let source = 'reported_baseline';
    let window: number | undefined = 500;
    const breakdown = {
      mcpTools: 4,
      systemTools: 6,
      systemPrompt: 10,
      skills: 0,
      messages: 5,
      projectFiles: 0,
      other: 0,
      mcpToolCount: 1,
      mcpToolNames: ['lookup'],
      projectFileCount: 0,
      projectFileNames: [],
    };
    let lastActualOnly = false;
    const matchingModel = { id: 'route', modelCapabilities: { contextWindowTokens: 500 } };
    let fallbackRun: Pick<Run, 'id' | 'sessionId' | 'originStoreId' | 'configuration'> = {
      id: 'run',
      sessionId: 's',
      originStoreId: 'store',
      configuration: {
        modelId: 'route',
        snapshot: {
          configuration: { models: [matchingModel] },
          contextTokenModelBindingDigest: 'b'.repeat(64),
        },
      },
    };
    const runReads: string[] = [];
    const stateReads: string[] = [];
    Object.assign(f.client, {
      getContextEstimate: async (
        sessionId: string,
        query: { includeBreakdown?: 'true'; includeModelBinding?: 'true' },
      ) => {
        reads.push([sessionId, query]);
        if (failure) throw failure;
        if (legacy && query.includeBreakdown) throw new ClientError('invalid_request');
        return {
          storeId: 'store',
          sessionId: 's',
          runId: 'run',
          modelId: 'route',
          modelInputExecutionId: 'model',
          contextSelectionId: 'selected',
          source,
          ...(query.includeModelBinding && source === 'reported_baseline'
            ? { modelBindingDigest: 'a'.repeat(64) }
            : {}),
          ...(lastActualOnly
            ? {
                forecastUnavailable: true,
                lastActualInput: { executionId: 'model', inputTokens: 340 },
              }
            : {}),
          totalInputTokens: 340,
          contextWindowTokens: window,
          usableInputTokens: 100,
          utilization: 3.4,
          cumulativeUsage: { inputTokens: 1000000, cachedInputTokens: 990000 },
          ...(query.includeBreakdown ? { breakdown } : {}),
        };
      },
      getRun: async (id: string) => {
        runReads.push(id);
        return fallbackRun;
      },
      getView: async () => {
        throw Error('forecast loaded full history to check metadata');
      },
      getSessionState: async (sessionId: string) => {
        stateReads.push(sessionId);
        return {
          storeId: 'store',
          session: { id: 's', workspaceId: 'w', contextSelectionId: 'selected', deletedAt: null },
        };
      },
    });
    const request = {
      method: 'toolMessages.contextUsage' as const,
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      readId: 'context-read',
      messageIds: [message.id],
    };
    const result = await f.manager.contextUsage({
      ...request,
      messageIds: [...request.messageIds],
    });
    expect(reads).toEqual([
      [
        's',
        {
          storeId: 'store',
          executionId: 'model',
          includeBreakdown: 'true',
          includeModelBinding: 'true',
        },
      ],
    ]);
    expect(stateReads).toEqual(['s']);
    expect(result.context).toEqual({
      modelId: 'route',
      contextSelectionId: 'selected',
      totalInputTokens: 340,
      reportedBaseline: true,
      modelBindingDigest: 'a'.repeat(64),
      contextWindowTokens: 500,
      usableInputTokens: 100,
      breakdown,
    });
    expect(JSON.stringify(result)).not.toContain('cachedInputTokens');
    expect(JSON.stringify(result)).not.toContain('answer');
    expect(runReads).toEqual([]);
    expect(decodeNativeRequest(request)).toEqual(request);
    expect(decodeNativeRequest({ ...request, messageIds: [] })).toEqual({
      ...request,
      messageIds: [],
    });
    for (const invalid of [
      { ...request, messageIds: ['a', 'b'] },
      { ...request, viewSelection: 0 },
      { ...request, historyEpoch: -1 },
      { ...request, path: 'arbitrary' },
    ])
      expect(() => decodeNativeRequest(invalid)).toThrow();

    const read = () => f.manager.contextUsage(request);
    lastActualOnly = true;
    expect((await read()).context).toMatchObject({
      forecastUnavailable: true,
      lastActualInput: { executionId: 'model', inputTokens: 340 },
    });
    lastActualOnly = false;
    legacy = true;
    expect((await read()).context).toEqual({
      modelId: 'route',
      contextSelectionId: 'selected',
      totalInputTokens: 340,
      reportedBaseline: true,
      contextWindowTokens: 500,
      usableInputTokens: 100,
    });
    source = 'local_estimate';
    expect((await read()).context?.totalInputTokens).toBe(340);
    expect((await read()).context?.breakdown).toBeUndefined();
    failure = new ClientError('context_estimate_unavailable');
    expect((await read()).context).toEqual({
      modelId: 'route',
      contextSelectionId: 'selected',
      contextWindowTokens: 500,
      modelBindingDigest: 'b'.repeat(64),
    });
    expect(runReads).toEqual(['run']);
    const originalRun = fallbackRun;
    fallbackRun = {
      ...originalRun,
      configuration: { snapshot: { configuration: { models: [matchingModel, matchingModel] } } },
    };
    expect((await read()).context).toEqual({ modelId: 'route', contextSelectionId: 'selected' });
    fallbackRun = { ...originalRun, originStoreId: 'other' };
    await expect(read()).rejects.toMatchObject({ code: 'model_usage_identity_mismatch' });
    failure = new ClientError('network_outcome_unknown');
    await expect(read()).rejects.toMatchObject({ code: 'network_outcome_unknown' });
    expect(runReads).toEqual(['run', 'run', 'run']);

    failure = undefined;
    window = undefined;
    const model = { id: 'route', provider: 'compatible', model: 'custom' };
    fallbackRun = {
      ...originalRun,
      configuration: { snapshot: { configuration: { models: [model] } } },
    };
    f.messages.clear();
    const active = { ...f.executions.get('model')!, status: 'dispatching' as const };
    f.executions.set(active.id, active);
    const activeRequest = { ...request, messageIds: [], activeExecutionId: active.id };
    expect(decodeNativeRequest(activeRequest)).toEqual(activeRequest);
    expect(() => decodeNativeRequest({ ...request, activeExecutionId: active.id })).toThrow();
    expect((await f.manager.contextUsage(activeRequest)).context).toBeUndefined();
    expect(
      (await f.manager.contextUsage(activeRequest, { ...active, originStoreId: 'foreign' }))
        .context,
    ).toBeUndefined();
    const activeResult = await f.manager.contextUsage(activeRequest, active);
    expect(activeResult.context).toMatchObject({
      totalInputTokens: 340,
      contextWindowTokens: 262144,
    });
  });

  test('a context forecast can use the latest saved reply without waiting for the full history read', async () => {
    const f = fixture();
    const message: Message = {
      id: 'tail-reply',
      sessionId: 's',
      runId: 'run',
      seq: '399',
      role: 'assistant',
      status: 'complete',
      content: 'answer',
      sourceIds: ['model'],
    };
    f.executions.set('model', {
      id: 'model',
      originStoreId: 'store',
      sessionId: 's',
      runId: 'run',
      kind: 'model',
      definitionId: 'route',
      definitionVersion: '1',
      resultRevision: '1',
      cancelRequestedAt: null,
      status: 'succeeded',
      result: { content: 'answer' },
    } as Execution);
    const state = {
      storeId: 'store',
      snapshotCursor: '42',
      session: {
        id: 's',
        workspaceId: 'w',
        contextSelectionId: 'selected',
        deletedAt: null,
        nextSeq: '400',
      },
    };
    let snapshotCursor = state.snapshotCursor;
    let historyMessage = message;
    Object.assign(f.client, {
      getSessionState: async () => ({ ...state, snapshotCursor }),
      listMessages: async (
        sessionId: string,
        options: { upperSeq: string; newestFirst: boolean; limit: number },
      ) => {
        expect(sessionId).toBe('s');
        expect(options).toMatchObject({ upperSeq: '400', newestFirst: true, limit: 24 });
        return [{ ...message, id: 'latest-user', seq: '400', role: 'user' }, historyMessage];
      },
      getContextEstimate: async () => ({
        storeId: 'store',
        sessionId: 's',
        runId: 'run',
        modelId: 'route',
        modelInputExecutionId: 'model',
        contextSelectionId: 'selected',
        snapshotCursor: '42',
        source: 'local_estimate',
        totalInputTokens: 340,
        contextWindowTokens: 500,
      }),
    });
    const read = () =>
      f.manager.contextUsage({
        method: 'toolMessages.contextUsage',
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        readId: 'latest-context',
        messageIds: [],
      });
    expect(f.messages.size).toBe(0);
    expect(await read()).toMatchObject({
      latest: { upperSeq: '400', snapshotCursor: '42' },
      context: { totalInputTokens: 340, contextWindowTokens: 500 },
    });
    const full = '历史回复。'.repeat(8000);
    const deferredText = {
      sha256: createHash('sha256').update(full).digest('hex'),
      bytes: String(Buffer.byteLength(full)),
    };
    historyMessage = { ...message, content: full.slice(0, 2048), deferredText };
    f.executions.set('model', { ...f.executions.get('model')!, result: { content: full } });
    expect((await read()).context?.totalInputTokens).toBe(340);
    historyMessage = {
      ...historyMessage,
      deferredText: { ...deferredText, sha256: '0'.repeat(64) },
    };
    expect((await read()).context).toBeUndefined();
    historyMessage = { ...message, content: full };
    snapshotCursor = '43';
    await expect(read()).rejects.toMatchObject({ code: 'context_selection_changed' });
  });

  test('context forecasts reject changed selections, departed reads and foreign receipts, discard invalid optional numbers', async () => {
    const f = fixture();
    const message: Message = {
      id: 'context-message',
      sessionId: 's',
      runId: 'run',
      seq: '1',
      role: 'assistant',
      status: 'complete',
      content: 'answer',
      sourceIds: ['model'],
    };
    f.messages.set(message.id, message);
    const execution = {
      id: 'model',
      originStoreId: 'store',
      sessionId: 's',
      runId: 'run',
      kind: 'model',
      definitionId: 'route',
      definitionVersion: '1',
      resultRevision: '1',
      cancelRequestedAt: null,
      status: 'succeeded',
      result: { content: 'answer' },
    } as Execution;
    f.executions.set('model', execution);
    const estimate = {
      storeId: 'store',
      sessionId: 's',
      runId: 'run',
      modelId: 'route',
      modelInputExecutionId: 'model',
      contextSelectionId: 'selected',
      source: 'local_estimate',
      totalInputTokens: 0,
      contextWindowTokens: 500,
    };
    let next: Record<string, unknown> = estimate;
    Object.assign(f.client, {
      getContextEstimate: async () => next,
      getRun: async () => ({ id: 'run', sessionId: 's', originStoreId: 'store' }),
      getSessionState: async () => ({
        storeId: 'store',
        session: { id: 's', workspaceId: 'w', contextSelectionId: 'selected', deletedAt: null },
      }),
    });
    const read = () =>
      f.manager.contextUsage({
        method: 'toolMessages.contextUsage',
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        readId: 'context-read',
        messageIds: [message.id],
      });
    expect((await read()).context?.totalInputTokens).toBe(0);
    next = { ...estimate, contextWindowTokens: undefined };
    expect((await read()).context?.contextWindowTokens).toBeUndefined();
    for (const invalid of [
      { contextSelectionId: 'different' },
      { storeId: 'other' },
      { modelId: 'other-route' },
      { modelInputExecutionId: 'other' },
    ]) {
      next = { ...estimate, ...invalid };
      await expect(read()).rejects.toBeDefined();
    }
    for (const invalid of [
      { totalInputTokens: -1 },
      { totalInputTokens: Number.NaN },
      { contextWindowTokens: 0 },
    ]) {
      next = { ...estimate, ...invalid };
      expect((await read()).context).toBeUndefined();
    }
    next = estimate;
    f.executions.set('model', { ...execution, originStoreId: 'other' });
    await expect(read()).rejects.toMatchObject({ code: 'model_usage_identity_mismatch' });
    f.executions.set('model', execution);
    let release!: () => void;
    let signal: AbortSignal | undefined;
    Object.assign(f.client, {
      getContextEstimate: async (
        _sessionId: string,
        _query: unknown,
        options: { signal: AbortSignal },
      ) => {
        signal = options.signal;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return estimate;
      },
    });
    const pending = read();
    while (!release) await Bun.sleep(1);
    f.manager.release();
    release();
    await expect(pending).rejects.toMatchObject({ code: 'native_selection_changed' });
    expect(signal?.aborted).toBe(true);
  });

  test('Native check authorization produces checking state and preserves human precedence', () => {
    for (const status of ['planned', 'dispatching', 'running'] as const) {
      const authorization = {
        dispatched: false,
        check: {
          executionId: 'check',
          status,
          decision: 'unavailable' as const,
          reason: 'exact check reason',
          requireApproval: false,
        },
      };
      expect(authorizationApproval(authorization)).toMatchObject({
        source: 'auto',
        state: 'checking',
        reason: 'exact check reason',
      });
      expect(
        authorizationApproval({
          ...authorization,
          human: {
            interactionId: 'human',
            state: 'pending',
            revision: '1',
            acceptedDecisionRevision: null,
            accepted: false,
            decision: null,
          },
        }),
      ).toMatchObject({ source: 'user', state: 'awaiting_user', reason: 'exact check reason' });
    }
  });

  test('only the current check observation supplies an automatic approval state', () => {
    expect(
      authorizationApproval({
        dispatched: false,
        check: {
          executionId: 'current',
          status: 'running',
          decision: 'unavailable',
          reason: 'current checker',
          requireApproval: false,
        },
      }),
    ).toMatchObject({ state: 'checking', reason: 'current checker' });
  });

  test('known Shell commands use Unicode-safe bounded metadata fragments without changing other metadata budgets', async () => {
    const f = fixture();
    const commands = new Map<string, string>();
    for (let index = 0; index < 32; index++) {
      const id = `command-${index}`;
      f.add(id, 'succeeded', id, index % 2 ? 'shell.execute' : 'shell.launch');
      const command = `printf '\\n'\n${'雪🙂\n\t'.repeat(3000)}\necho ${index}`;
      commands.set(id, command);
      const input = { key: id, command };
      f.messages.get(`call-${id}`)!.toolCalls![0]!.arguments = JSON.stringify(input);
      f.executions.get(`execution-${id}`)!.toolInput = input;
    }
    let offsets: Record<string, number> = {},
      rounds = 0;
    const complete = new Map<string, string>();
    let ids = [...commands.keys()];
    try {
      while (ids.length) {
        const page = await f.manager.list({
          method: 'toolMessages.list',
          generation: 1,
          viewSelection: 2,
          historyEpoch: 0,
          readId: crypto.randomUUID(),
          messageIds: ids,
          commandOffsets: offsets,
        });
        expect(
          Buffer.byteLength(JSON.stringify(page.entries.map((entry) => entry.shellInput?.command))),
        ).toBeLessThan(nativeToolMessagePageBytes);
        expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(4 * 1048576);
        const next: Record<string, number> = {};
        for (const fact of page.entries) {
          const input = fact.shellInput!;
          expect(input.commandOffset).toBe(offsets[fact.messageId] ?? 0);
          expect(Buffer.byteLength(input.command!)).toBeLessThanOrEqual(
            nativeShellCommandChunkBytes,
          );
          expect(Buffer.byteLength(JSON.stringify(input.command!)) - 2).toBeLessThanOrEqual(
            nativeShellCommandChunkBytes,
          );
          expect(input.command).not.toContain('\uFFFD');
          complete.set(fact.messageId, (complete.get(fact.messageId) ?? '') + input.command!);
          if (input.commandNextOffset !== null) next[fact.messageId] = input.commandNextOffset!;
          expect(fact.target).toEndWith('…');
        }
        offsets = next;
        ids = Object.keys(next);
        expect(++rounds).toBeLessThan(20);
      }
      expect(rounds).toBeGreaterThan(1);
      expect(complete).toEqual(commands);

      f.add('large-ask', 'succeeded', 'large-ask', 'ask_user');
      const input = { questions: [{ question: 'Question?' }] };
      f.messages.get('call-large-ask')!.toolCalls![0]!.arguments = JSON.stringify(input);
      const content = JSON.stringify({ answer: 'a'.repeat(600000), answers: { q1: 'yes' } });
      f.messages.get('large-ask')!.content = content;
      f.executions.get('execution-large-ask')!.result = { outcome: 'succeeded', content };
      const askPage = await f.list(['large-ask']);
      expect(Buffer.byteLength(JSON.stringify(askPage))).toBeGreaterThan(
        nativeToolMessagePageBytes,
      );
      expect(askPage.entries[0]?.ask?.summary).toHaveLength(600000);

      const request = {
        method: 'toolMessages.list' as const,
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        readId: 'owned',
        messageIds: ['command-0'],
        commandOffsets: { 'command-0': 1 },
      };
      expect(decodeNativeRequest(request)).toEqual(request);
      for (const commandOffsets of [
        null,
        [],
        { other: 0 },
        { 'command-0': -1 },
        { 'command-0': 0.5 },
        { 'command-0': 524289 },
      ]) {
        expect(() => decodeNativeRequest({ ...request, commandOffsets })).toThrow(
          'invalid_native_request',
        );
        await expect(f.manager.list({ ...request, commandOffsets } as never)).rejects.toMatchObject(
          {
            code: 'invalid_native_request',
          },
        );
      }
      await expect(
        f.manager.list({ ...request, commandOffsets: { 'command-0': 99999 } }),
      ).rejects.toMatchObject({ code: 'tool_message_command_offset_invalid' });
      await expect(f.manager.list({ ...request, generation: 2 })).rejects.toMatchObject({
        code: 'native_selection_changed',
      });
      // A rejected read released its lease; the same ID remains reusable.
      expect(
        (await f.manager.list({ ...request, commandOffsets: { 'command-0': 0 } })).entries,
      ).toHaveLength(1);
    } finally {
      f.manager.release();
    }
  });

  test('Native Shell facts separate Tool acceptance, exact Job state, ordered output, stop requests and unverified original records', async () => {
    let branch: string | null | undefined;
    const f = fixture(undefined, async () => branch);
    const receipt = (
      operation: string,
      status: Execution['status'],
      extra: Record<string, unknown> = {},
    ) => {
      const id = `shell-${operation}-${f.executions.size}`;
      f.add(id, status, id, `shell.${operation}`);
      const input: Record<string, string> = ['execute', 'launch'].includes(operation)
        ? { key: id, command: 'printf first\nprintf second\n' }
        : { shellId: id };
      f.messages.get(`call-${id}`)!.toolCalls![0]!.arguments = JSON.stringify(input);
      const execution = f.executions.get(`execution-${id}`)!;
      execution.toolInput = input;
      const ref = {
        key: id,
        extensionId: 'builtin.shell',
        sessionId: 's',
        originStoreId: 'store',
        commandId: `cmd-${id}`,
        executionId: `job-${id}`,
      };
      const job = {
        id: ref.executionId,
        sessionId: 's',
        originStoreId: 'store',
        kind: 'job',
        definitionId: 'shell.command',
        definitionVersion: '1',
        status: 'succeeded',
        result: { outcome: 'succeeded', content: 'Shell succeeded', details: { exitCode: 0 } },
      };
      const details: Record<string, unknown> = { ref, execution: job, ...extra };
      const save = (content = JSON.stringify(details)) => {
        f.messages.get(id)!.content = content;
        execution.result = { outcome: status, content, details } as Execution['result'];
      };
      save();
      const read = async () => {
        const fact = (await f.list([id])).entries[0]!;
        return { fact, message: desktopToolMessage(fact, id, f.messages.get(id)!.content) };
      };
      return { id, execution, details, ref, job, save, read };
    };
    try {
      const foreground = receipt('execute', 'succeeded', {
        stdout: 'first\nsecond\n',
        stderr: 'warning\n',
        stdoutBytes: '13',
        stderrBytes: '8',
        droppedBytes: '0',
        truncated: false,
        timedOut: false,
      });
      expect((await foreground.read()).message).toMatchObject({
        toolName: 'shell_execute',
        status: 'completed',
        shell: {
          operation: 'execute',
          command: 'printf first\nprintf second\n',
          jobStatus: 'succeeded',
          exitCode: 0,
          output: 'first\nsecond\n\nwarning\n',
          outputComplete: true,
        },
      });

      const numeric = receipt('execute', 'succeeded');
      Object.assign(numeric.job, {
        parentExecutionId: numeric.execution.id,
        originCommandId: numeric.ref.commandId,
      });
      Object.assign(numeric.details, {
        session_id: 17,
        status: 'succeeded',
        terminal: true,
        has_more: false,
        output: 'visible output\nwarning\n',
        exit_code: 0,
        execution_id: numeric.execution.id,
        ref: numeric.ref,
        execution: numeric.job,
        stdout: 'visible output\n',
        stderr: 'warning\n',
        truncated: false,
        outputStart: { afterSeq: '0', offset: 0 },
        outputPosition: { afterSeq: '2', offset: 0 },
      });
      numeric.save(
        JSON.stringify({
          session_id: 17,
          status: 'succeeded',
          terminal: true,
          has_more: false,
          output: 'visible output\nwarning\n',
          exit_code: 0,
          execution_id: numeric.execution.id,
        }),
      );
      expect((await numeric.read()).fact.shellResultVerified).toBe(true);
      numeric.execution.authorization = { dispatched: true };
      Object.assign(numeric.job.result.details, { executionCwd: '/registered-worktree' });
      const unavailable = (await numeric.read()).fact;
      expect(unavailable.shellExecutionEnvironmentReset).toBe(true);
      expect(unavailable.shellExecutionEnvironment).toBeUndefined();
      expect(JSON.stringify(unavailable)).not.toContain('/registered-worktree');
      branch = null;
      const verified = (await numeric.read()).fact;
      expect(verified.shellExecutionEnvironment).toEqual({
        cwd: '/registered-worktree',
        branch: null,
      });
      expect(verified.shellExecutionEnvironmentReset).toBeUndefined();
      numeric.execution.authorization.dispatched = false;
      expect((await numeric.read()).fact.shellExecutionEnvironment).toBeUndefined();
      numeric.execution.authorization.dispatched = true;
      Object.assign(numeric.job.result.details, { executionCwd: 'relative/worktree' });
      expect((await numeric.read()).fact.shellExecutionEnvironment).toBeUndefined();
      expect((await numeric.read()).message.shell).toMatchObject({
        operation: 'execute',
        jobStatus: 'succeeded',
        output: 'visible output\nwarning\n',
        outputComplete: true,
      });
      numeric.details.truncated = true;
      expect((await numeric.read()).message.shell?.outputComplete).toBe(false);

      foreground.details.droppedBytes = '2';
      foreground.save();
      expect((await foreground.read()).message.shell).toMatchObject({
        outputComplete: false,
      });

      const current = receipt('execute', 'succeeded', {
        outputFormat: 'model-preview',
        outputLimited: true,
        truncated: false,
      });
      const modelOutput =
        'stdout:\n可见输出 🪁\n[Model output preview omitted 123 retained bytes.]';
      current.save(modelOutput);
      expect((await current.read()).message).toMatchObject({
        text: '',
        shell: { output: modelOutput, jobStatus: 'succeeded', exitCode: 0, outputComplete: false },
      });
      const deferred = f.messages.get(current.id)!;
      deferred.content = modelOutput.slice(0, 12);
      deferred.deferredText = {
        bytes: String(Buffer.byteLength(modelOutput)),
        sha256: createHash('sha256').update(modelOutput).digest('hex'),
      };
      expect((await current.read()).fact.shellDisplay).toMatchObject({ output: modelOutput });
      current.job.id = 'unrelated-job';
      current.save(modelOutput);
      expect((await current.read()).fact.shellOutputReceipt).toBeUndefined();
      expect((await current.read()).fact.shellDisplay).toBeUndefined();
      expect((await current.read()).fact.shellOutputError).toBe(true);

      const denied = receipt('execute', 'failed');
      const visible = {
        session_id: 18,
        status: 'failed',
        terminal: true,
        has_more: false,
        output: '',
        error_code: 'approval_denied',
        execution_id: denied.execution.id,
      };
      const proof = { dispatched: false, human: { state: 'answered', decision: 'deny' } };
      Object.assign(denied.job, {
        parentExecutionId: denied.execution.id,
        originCommandId: denied.ref.commandId,
        status: 'failed',
        authorization: proof,
        result: {
          outcome: 'failed',
          content: 'approval_denied',
          details: { adapterAttempted: false },
        },
      });
      Object.assign(denied.details, visible, {
        outputPosition: { afterSeq: '0', offset: 0 },
        outputStart: { afterSeq: '0', offset: 0 },
      });
      denied.execution.authorization = { dispatched: true };
      denied.save(JSON.stringify(visible));
      expect((await denied.read()).message).toMatchObject({
        approval: { state: 'rejected', source: 'user' },
        dispatchCommitted: false,
        shell: { deniedBeforeStart: true },
      });
      proof.dispatched = true;
      expect((await denied.read()).message.shell?.deniedBeforeStart).toBeUndefined();
      proof.dispatched = false;
      proof.human.decision = 'approve';
      expect((await denied.read()).message.shell?.deniedBeforeStart).toBeUndefined();
      proof.human.decision = 'deny';
      Object.assign(denied.job.result.details, { exitCode: 1 });
      expect((await denied.read()).message.shell?.deniedBeforeStart).toBeUndefined();

      const refused = receipt('execute', 'failed', {
        outputFormat: 'model-preview',
        outputLimited: false,
        truncated: false,
      });
      refused.details.execution = {
        ...refused.job,
        status: 'failed',
        result: {
          outcome: 'failed',
          content: 'Shell failed',
          details: { exitCode: 1, supervisorFailure: 'original shell startup failure' },
        },
      };
      refused.save('');
      expect((await refused.read()).message.shell).toMatchObject({
        output: '',
        jobStatus: 'failed',
        failureReason: 'original shell startup failure',
      });

      const launch = receipt('launch', 'succeeded', { accepted: true, presentation: 'standalone' });
      launch.details.shellId = launch.id;
      delete (launch.details as Record<string, unknown>).execution;
      launch.save();
      expect((await launch.read()).message.shell).toEqual({
        operation: 'launch',
        accepted: true,
        shellId: launch.id,
        jobExecutionId: `job-${launch.id}`,
        command: 'printf first\nprintf second\n',
      });

      const background = receipt('execute', 'succeeded', { accepted: true });
      const backgroundInput = {
        command: 'printf first\nprintf second\n',
        description: '启动输出任务',
        background: true,
      };
      background.execution.toolInput = backgroundInput;
      f.messages.get(`call-${background.id}`)!.toolCalls![0]!.arguments =
        JSON.stringify(backgroundInput);
      background.details.shellId = background.id;
      background.details.shell_id = background.id;
      delete background.details.execution;
      background.save();
      const backgroundResult = await background.read();
      expect(backgroundResult.fact.target).toBe(backgroundInput.command);
      expect(backgroundResult.message.shell).toEqual({
        operation: 'launch',
        accepted: true,
        shellId: background.id,
        jobExecutionId: `job-${background.id}`,
        command: backgroundInput.command,
      });
      expect(backgroundResult.message.shell?.jobStatus).toBeUndefined();
      const acceptedJobId = backgroundResult.fact.shellJobExecutionId!;
      const completedJob: Execution = {
        ...background.execution,
        id: acceptedJobId,
        parentExecutionId: background.execution.id,
        runId: null,
        kind: 'job',
        definitionId: 'shell.command',
        status: 'succeeded',
        result: { outcome: 'succeeded', content: 'Shell completed' },
      };
      f.executions.set(acceptedJobId, completedJob);
      expect((await background.read()).message.shell?.jobStatus).toBe('succeeded');
      for (const mismatch of [
        { id: 'different-job' },
        { parentExecutionId: 'unrelated-tool' },
        { runId: 'unrelated-run' },
        { originStoreId: 'unrelated-store' },
        { sessionId: 'unrelated-session' },
      ]) {
        f.executions.set(acceptedJobId, { ...completedJob, ...mismatch });
        expect((await background.read()).message.shell?.jobStatus).toBeUndefined();
      }
      f.executions.set(acceptedJobId, {
        ...completedJob,
        status: 'failed',
        result: { outcome: 'failed', content: 'Shell failed', details: { exitCode: 7 } },
      });
      expect((await background.read()).message.shell).toMatchObject({
        jobStatus: 'failed',
        exitCode: 7,
      });
      const originalBackground = f.messages.get(background.id)!;
      f.messages.set(background.id, {
        ...originalBackground,
        runId: null,
        originMessage: {
          storeId: 'store',
          sessionId: originalBackground.sessionId,
          messageId: background.id,
          runId: originalBackground.runId ?? null,
        },
      });
      expect((await background.read()).message.shell?.jobStatus).toBeUndefined();
      f.messages.set(background.id, originalBackground);
      const liveBackground = nativeLiveShellInputFact({
        ...background.execution,
        toolCallId: 'repeated',
      })!;
      expect(liveBackground.shellInput).toMatchObject({
        operation: 'launch',
        command: backgroundInput.command,
      });
      expect(liveBackground.target).toBe(backgroundInput.command);
      expect(liveBackground.shellInput?.shellId).toBeUndefined();
      f.messages.get(`call-${background.id}`)!.toolCalls![0]!.arguments = JSON.stringify({
        ...backgroundInput,
        description: 'conflicting purpose',
      });
      const conflicting = await background.read();
      expect(conflicting.fact.target).toBeUndefined();
      expect(conflicting.fact.inputPending).toBe(true);
      expect(conflicting.message.shell?.command).toBeUndefined();

      const keylessForeground = receipt('execute', 'succeeded', {
        stdout: 'first\nsecond\n',
        stderr: '',
        stdoutBytes: '13',
        stderrBytes: '0',
        droppedBytes: '0',
        truncated: false,
        timedOut: false,
      });
      const keylessInput = { command: 'printf first\nprintf second\n', description: '核对输出' };
      keylessForeground.execution.toolInput = keylessInput;
      f.messages.get(`call-${keylessForeground.id}`)!.toolCalls![0]!.arguments =
        JSON.stringify(keylessInput);
      keylessForeground.details.shell_id = keylessForeground.id;
      keylessForeground.save();
      expect((await keylessForeground.read()).message.shell).toMatchObject({
        operation: 'execute',
        shellId: keylessForeground.id,
        command: keylessInput.command,
        jobStatus: 'succeeded',
        output: 'first\nsecond\n',
      });
      keylessForeground.details.shell_id = 'unrelated-handle';
      keylessForeground.save();
      expect((await keylessForeground.read()).message.shell?.jobStatus).toBeUndefined();

      const read = receipt('read', 'succeeded');
      read.job.status = 'running';
      read.job.result = null as never;
      read.details.output = {
        highWaterSeq: '4',
        items: [
          {
            executionId: read.ref.executionId,
            seq: '1',
            throughSeq: '1',
            stream: 'stdout',
            content: 'one\n',
            droppedBytes: null,
          },
          {
            executionId: read.ref.executionId,
            seq: '2',
            throughSeq: '2',
            stream: 'stderr',
            content: 'two\n',
            droppedBytes: null,
          },
          {
            executionId: read.ref.executionId,
            seq: '3',
            throughSeq: '3',
            stream: 'stdout',
            content: 'three\n',
            droppedBytes: null,
          },
        ],
      };
      read.save();
      expect((await read.read()).message).toMatchObject({
        status: 'completed',
        shell: {
          operation: 'read',
          jobStatus: 'running',
          output:
            'one\n\nOutput gap in stdout (byte count unavailable for this page).\ntwo\n\nOutput gap in stderr (byte count unavailable for this page).\nthree\n\nOutput gap in stdout (byte count unavailable for this page).',
          outputComplete: false,
        },
      });
      const wait = receipt('wait', 'succeeded', { timedOut: true });
      wait.job.status = 'running';
      wait.job.result = null as never;
      wait.save();
      expect((await wait.read()).message.shell).toMatchObject({
        operation: 'wait',
        jobStatus: 'running',
        timedOut: true,
        outputComplete: false,
      });
      const stop = receipt('stop', 'succeeded', { cancelRequested: true });
      stop.job.status = 'running';
      stop.job.result = null as never;
      stop.save();
      expect((await stop.read()).message.shell).toMatchObject({
        operation: 'stop',
        jobStatus: 'running',
        cancelRequested: true,
      });

      const timeout = receipt('execute', 'failed', {
        timedOut: true,
        stdout: '',
        stderr: 'deadline',
        stdoutBytes: '0',
        stderrBytes: '8',
        droppedBytes: '0',
        truncated: false,
      });
      timeout.job.status = 'cancelled';
      timeout.job.result = {
        outcome: 'cancelled',
        content: 'Shell cancelled',
        details: { exitCode: 143 },
      };
      timeout.save();
      expect((await timeout.read()).message).toMatchObject({
        status: 'failed',
        shell: { jobStatus: 'cancelled', timedOut: true, exitCode: 143 },
      });
      const observed = receipt('execute', 'cancelled', { cancellationObserved: true });
      observed.job.status = 'cancelled';
      observed.job.result = {
        outcome: 'cancelled',
        content: 'Shell cancelled',
        details: { exitCode: 143 },
      };
      observed.save();
      expect((await observed.read()).message.shell).toMatchObject({
        jobStatus: 'cancelled',
        outputComplete: false,
      });
      expect((await observed.read()).message.shell?.stdout).toBeUndefined();

      const unknown = receipt('execute', 'outcome_unknown', {
        stdout: 'partial\n',
        stderr: '',
        stdoutBytes: '8',
        stderrBytes: '0',
        droppedBytes: '0',
        truncated: false,
        timedOut: false,
      });
      unknown.job.status = 'outcome_unknown';
      unknown.job.result = {
        outcome: 'outcome_unknown',
        content: 'stop unconfirmed',
        details: { exitCode: 0 },
      };
      unknown.save();
      expect((await unknown.read()).message).toMatchObject({
        status: 'unknown',
        shell: { jobStatus: 'outcome_unknown', output: 'partial\n' },
      });
      const malformed = receipt('execute', 'succeeded', {
        stdout: '',
        stderr: '',
        stdoutBytes: '100',
        stderrBytes: '0',
        droppedBytes: '0',
        truncated: false,
        timedOut: false,
      });
      const invalid = await malformed.read();
      expect(invalid.message.shell?.jobStatus).toBeUndefined();
      expect(invalid.message.shell?.outputComplete).toBeUndefined();
      expect(invalid.message.text).toBe('');
      (malformed.execution.result as { details: unknown }).details = { different: true };
      expect((await malformed.read()).fact.shellResultVerified).toBeUndefined();

      for (const mutate of [
        () => {
          foreground.ref.originStoreId = 'foreign';
        },
        () => {
          foreground.ref.originStoreId = 'store';
          foreground.job.id = 'other-job';
        },
        () => {
          foreground.job.id = foreground.ref.executionId;
          foreground.job.definitionVersion = '9';
        },
        () => {
          foreground.job.definitionVersion = '1';
          foreground.job.result.outcome = 'failed';
        },
      ]) {
        mutate();
        foreground.save();
        const result = await foreground.read();
        expect(result.message.shell?.operation).toBe('execute');
        expect(result.message.shell?.jobStatus).toBeUndefined();
        expect(result.message.text).toBe('');
      }
      foreground.execution.definitionVersion = '9';
      foreground.save();
      expect((await foreground.read()).message.shell).toBeUndefined();
      expect((await foreground.read()).message.toolName).toBeUndefined();
    } finally {
      f.manager.release();
    }
  });
}
