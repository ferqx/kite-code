import { describe, expect, spyOn, test } from 'bun:test';
import type { RuntimeClientEvent } from '@kite-ai/runtime-contract';
import { createInitialState } from '../src/tui/App';
import { isTuiRunActive } from '../src/tui/presentation/selectors';
import { sessionDataToUI } from '../src/tui/replay-blocks';
import type { OutputBlock, TuiState } from '../src/tui/types';
import { acceptedEnvelope } from './helpers/accepted-envelope';
import { eventReducer, runtimeAuthority } from './tui-client-reducer/fixture';
import { registerMessagesTests } from './tui-client-reducer/messages.cases';

describe('closed RuntimeClientEvent reducer', () => {
  registerMessagesTests();

  test('commits streaming lists one complete item at a time', () => {
    const requestId = 'request-list-items';
    let state = createInitialState();
    const dispatch = (event: RuntimeClientEvent) => {
      state = eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    };
    dispatch({ type: 'model.requested', requestId });
    dispatch({ type: 'model.text_delta', requestId, text: '- first item\n- second' });
    dispatch({
      type: 'model.text_delta',
      requestId,
      text: '- first item\n- second item\n- third',
    });
    dispatch({
      type: 'model.responded',
      requestId,
      messageId: 'message-list-items',
      toolCallCount: 0,
      summary: '- first item\n- second item\n- third item',
    });

    const textBlocks = state.turns
      .flatMap((turn) => turn.blocks)
      .filter((block) => block.kind === 'text');
    expect(textBlocks.map((block) => block.content)).toEqual([
      '- first item\n',
      '- second item\n',
      '- third item',
    ]);
  });

  test('keeps streamed narration separate when the tool lacks presentation identity', () => {
    const requestId = 'request-content-before-tool-terminal';
    const caption = 'Checking the matching files now.';
    let state = createInitialState();
    for (const event of [
      { type: 'model.requested', requestId },
      {
        type: 'reasoning.activity',
        requestId,
        state: 'completed',
        segmentId: 'reasoning-before-tool-terminal',
        text: 'Selecting the next search.',
      },
      { type: 'model.text_delta', requestId, text: 'Checking the matching ' },
      { type: 'model.text_delta', requestId, text: caption },
      {
        type: 'model.responded',
        requestId,
        messageId: 'message-content-before-tool-terminal',
        durationMs: 1_200,
        toolCallCount: 1,
        summary: caption,
      },
      {
        type: 'tool.queued',
        toolId: 'content-before-tool-terminal-search',
        toolName: 'search_files',
        presentation: 'exploration',
        arguments: { pattern: 'README' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'content-before-tool-terminal-search' },
    ] satisfies RuntimeClientEvent[]) {
      state = eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    }

    const blocks = state.turns.flatMap((turn) => turn.blocks);
    expect(blocks).toEqual([
      expect.objectContaining({
        kind: 'text',
        content: caption,
        modelRequestId: requestId,
        thoughtContent: 'Selecting the next search.',
        thoughtElapsedMs: 1_200,
      }),
      expect.objectContaining({
        kind: 'tool_summary',
        active: true,
        hasThought: false,
        summaryLine: 'searched 1 file pattern',
        tools: [expect.objectContaining({ callId: 'content-before-tool-terminal-search' })],
      }),
    ]);
  });

  test('keeps standalone tools hidden until started, then closes the active Thought before its named card', () => {
    let state = eventReducer(createInitialState(), {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'reasoning.activity',
        requestId: 'request-write-reason',
        state: 'streaming',
        segmentId: 'write-reason',
        text: 'Writing.',
      },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'tool.queued',
        toolId: 'write-1',
        toolName: 'write_file',
        presentation: 'standalone',
        arguments: { path: 'notes.md', content: 'updated' },
        summary: 'Queued.',
      },
    });
    expect(state.turns.flatMap((turn) => turn.blocks)).toEqual([
      expect.objectContaining({ kind: 'tool_summary', active: true, tools: [] }),
    ]);

    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: { type: 'tool.started', toolId: 'write-1', summary: 'Running tool.' },
    });
    const blocks = state.turns.flatMap((turn) => turn.blocks);
    expect(blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'tool_summary', active: false }),
        expect.objectContaining({
          kind: 'tool_card',
          callId: 'write-1',
          name: 'write_file',
          args: { path: 'notes.md', content: 'updated' },
          preview: 'notes.md',
        }),
      ]),
    );
    expect(state.pendingToolCalls).toEqual({});
  });

  test('drops an unstarted standalone cancellation without creating a card', () => {
    let state = eventReducer(createInitialState(), {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'tool.queued',
        toolId: 'write-cancelled',
        toolName: 'write_file',
        presentation: 'standalone',
        arguments: { path: 'notes.md', content: 'x' },
        summary: 'Queued.',
      },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: { type: 'tool.cancelled', toolId: 'write-cancelled', presentation: 'standalone' },
    });
    expect(state.turns.flatMap((turn) => turn.blocks)).toEqual([]);
    expect(state.pendingToolCalls).toEqual({});
  });

  test('retains an unstarted rejection as a terminal diagnostic without claiming execution', () => {
    let state = eventReducer(createInitialState(), {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'tool.queued',
        toolId: 'write-rejected',
        toolName: 'write_file',
        presentation: 'standalone',
        arguments: { path: 'notes.md', content: 'x' },
        summary: 'Queued.',
      },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'tool.rejected',
        toolId: 'write-rejected',
        presentation: 'standalone',
        summary: 'Tool execution rejected.',
      },
    });
    expect(state.turns.flatMap((turn) => turn.blocks)).toContainEqual(
      expect.objectContaining({
        kind: 'tool_card',
        callId: 'write-rejected',
        name: 'write_file',
        status: 'rejected',
        summary: 'Tool execution rejected.',
      }),
    );
    expect(state.pendingToolCalls).toEqual({});

    const gapState = eventReducer(createInitialState(), {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'tool.rejected',
        toolId: 'write-rejected-after-gap',
        presentation: 'standalone',
        summary: 'Tool execution rejected.',
      },
    });
    expect(gapState.turns.flatMap((turn) => turn.blocks)).toEqual([]);
  });

  test('projects a user-cancelled turn identically for live delivery and replay', () => {
    const events = [
      {
        type: 'tool.queued' as const,
        toolId: 'read-running',
        toolName: 'read_file' as const,
        presentation: 'exploration' as const,
        arguments: { path: 'src/running.ts' },
        summary: 'Queued.',
      },
      { type: 'tool.started' as const, toolId: 'read-running' },
      {
        type: 'tool.queued' as const,
        toolId: 'write-running',
        toolName: 'write_file' as const,
        presentation: 'standalone' as const,
        arguments: { path: 'src/write.ts', content: 'x' },
        summary: 'Queued.',
      },
      { type: 'tool.started' as const, toolId: 'write-running' },
      {
        type: 'tool.queued' as const,
        toolId: 'read-never-started',
        toolName: 'read_file' as const,
        presentation: 'exploration' as const,
        arguments: { path: 'src/future.ts' },
        summary: 'Queued.',
      },
      {
        type: 'tool.cancelled' as const,
        toolId: 'write-running',
        presentation: 'standalone' as const,
      },
      {
        type: 'turn.terminal' as const,
        turnId: 'turn-user-cancelled',
        status: 'cancelled' as const,
        cause: 'user' as const,
      },
      {
        type: 'run.terminal' as const,
        runId: 'run-user-cancelled',
        status: 'cancelled' as const,
      },
    ];
    const reduce = () =>
      events.reduce<TuiState>(
        (state, event) => eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
        {
          ...createInitialState(),
          runtimeAuthority: runtimeAuthority('run-user-cancelled', 'turn-user-cancelled'),
        },
      );
    const live = reduce();
    const replay = reduce();
    const visible = (state: typeof live) =>
      state.turns.flatMap((turn) =>
        turn.blocks.map((block) =>
          block.kind === 'tool_card'
            ? {
                kind: block.kind,
                callId: block.callId,
                status: block.status,
                expanded: block.expanded,
              }
            : block.kind === 'tool_summary'
              ? { kind: block.kind, tools: block.tools.map((tool) => [tool.callId, tool.status]) }
              : { kind: block.kind },
        ),
      );

    expect(visible(live)).toEqual(visible(replay));
    expect(live.pendingToolCalls).toEqual({});
    expect(isTuiRunActive(live)).toBe(false);
    expect(visible(live)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'tool_card',
          callId: 'write-running',
          status: 'cancelled',
          expanded: true,
        }),
        expect.objectContaining({ kind: 'tool_summary', tools: [['read-running', 'cancelled']] }),
      ]),
    );
    expect(JSON.stringify(visible(live))).not.toContain('read-never-started');
  });

  test('updates subagent steps in their owning block without emitting a text fragment', () => {
    let state = eventReducer(createInitialState(), {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'subagent.started',
        subagentId: 'child-1',
        role: 'explore',
        name: 'Inspect files',
      },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'subagent.step',
        subagentId: 'child-1',
        stepId: 'child-1-step-1',
        toolCallId: 'child-1-tool-1',
        toolName: 'read_file',
        status: 'started',
        arguments: { path: 'src/child.ts' },
        durationMs: 4,
      },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'subagent.step',
        subagentId: 'child-1',
        stepId: 'child-1-step-1',
        toolCallId: 'child-1-tool-1',
        toolName: 'read_file',
        status: 'completed',
        totalLines: 42,
        durationMs: 18,
        summary: 'Read complete.',
      },
    });
    const blocks = state.turns.flatMap((turn) => turn.blocks);
    expect(blocks.filter((block) => block.kind === 'text')).toHaveLength(0);
    expect(blocks).toContainEqual(
      expect.objectContaining({
        kind: 'subagent',
        toolCallCount: 1,
        steps: [
          expect.objectContaining({
            toolName: 'read_file',
            toolArgs: { path: 'src/child.ts' },
            status: 'success',
            ok: true,
            totalLines: 42,
            durationMs: 18,
            summary: 'Read complete.',
          }),
        ],
      }),
    );
  });

  test('projects child review phases and authoritative interruption without reopening terminal state', () => {
    const dispatch = (state: TuiState, event: RuntimeClientEvent) =>
      eventReducer(state, {
        type: 'ACCEPT_PRESENTATION_ENVELOPE',
        event,
      });
    let state = dispatch(createInitialState(), {
      type: 'subagent.started',
      subagentId: 'child-lifecycle',
      role: 'review',
      name: 'Review',
      status: 'creating',
    });
    const child = (current: TuiState) =>
      current.turns
        .flatMap((turn) => turn.blocks)
        .find((block) => block.kind === 'subagent' && block.subagentId === 'child-lifecycle');
    expect(child(state)).toMatchObject({ status: 'creating' });
    state = dispatch(state, {
      type: 'subagent.started',
      subagentId: 'child-lifecycle',
      role: 'review',
      name: 'Review',
      status: 'running',
      concurrencyGroupId: 'review-batch',
    });
    expect(child(state)).toMatchObject({ status: 'running', concurrencyGroupId: 'review-batch' });
    state = dispatch(state, {
      type: 'subagent.review',
      subagentId: 'child-lifecycle',
      parentToolCallId: 'parent',
      reviewId: 'review',
      toolCallId: 'tool',
      status: 'queued',
    });
    expect(child(state)).toMatchObject({
      status: 'suspended',
      approvalState: 'queued_auto_review',
    });
    state = dispatch(state, {
      type: 'subagent.review',
      subagentId: 'child-lifecycle',
      parentToolCallId: 'parent',
      reviewId: 'review',
      toolCallId: 'tool',
      status: 'reviewing',
    });
    expect(child(state)).toMatchObject({ status: 'suspended', approvalState: 'auto_reviewing' });
    state = dispatch(state, {
      type: 'subagent.review',
      subagentId: 'child-lifecycle',
      parentToolCallId: 'parent',
      reviewId: 'review',
      toolCallId: 'tool',
      status: 'approved',
    });
    expect(child(state)).toMatchObject({ status: 'suspended', approvalState: 'authorized_queued' });
    state = dispatch(state, {
      type: 'subagent.failed',
      subagentId: 'child-lifecycle',
      status: 'interrupted',
      summary: 'Process exited',
      toolCallCount: 0,
      durationMs: 10,
    });
    expect(child(state)).toMatchObject({ status: 'interrupted' });
    state = dispatch(state, {
      type: 'subagent.started',
      subagentId: 'child-lifecycle',
      role: 'review',
      name: 'Review',
      status: 'running',
    });
    expect(child(state)).toMatchObject({ status: 'interrupted' });
  });

  test('retains authoritative subagent duration, count, and bounded failure diagnostics', () => {
    let completed = eventReducer(createInitialState(), {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'subagent.started',
        subagentId: 'completed-child',
        role: 'explore',
        name: 'Inspect runtime',
      },
    });
    const started = completed.turns[0]?.blocks[0];
    expect(typeof (started?.kind === 'subagent' ? started.startedAt : undefined)).toBe('number');
    completed = eventReducer(completed, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'subagent.completed',
        subagentId: 'completed-child',
        summary: 'Inspection complete.',
        toolCallCount: 3,
        durationMs: 12_345,
      },
    });
    expect(completed.turns[0]?.blocks[0]).toEqual(
      expect.objectContaining({
        kind: 'subagent',
        status: 'done',
        toolCallCount: 3,
        durationMs: 12_345,
      }),
    );

    let failed = eventReducer(createInitialState(), {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'subagent.started',
        subagentId: 'failed-child',
        role: 'review',
        name: 'Review runtime',
      },
    });
    failed = eventReducer(failed, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'subagent.failed',
        subagentId: 'failed-child',
        summary: 'Model step failed.',
        toolCallCount: 2,
        durationMs: 9_000,
        diagnostic: { code: 'model_step_failed', stage: 'model_step' },
      },
    });
    expect(failed.turns[0]?.blocks[0]).toEqual(
      expect.objectContaining({
        kind: 'subagent',
        status: 'error',
        toolCallCount: 2,
        durationMs: 9_000,
        failureDiagnostic: { code: 'model_step_failed', stage: 'model_step' },
      }),
    );
  });

  test('keeps boundary text and concurrent subagents on unique block ids', () => {
    const dispatch = (state: ReturnType<typeof createInitialState>, event: RuntimeClientEvent) =>
      eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    let state = dispatch(createInitialState(), {
      type: 'model.requested',
      requestId: 'delegate-request',
    });
    state = dispatch(state, {
      type: 'reasoning.activity',
      requestId: 'delegate-request',
      state: 'completed',
      segmentId: 'delegate-reasoning',
      text: 'Choosing independent areas.',
    });
    state = dispatch(state, {
      type: 'model.responded',
      requestId: 'delegate-request',
      messageId: 'delegate-message',
      toolCallCount: 2,
      summary: 'I will delegate two independent inspections.',
    });
    for (const [subagentId, name] of [
      ['delegate-child-1', 'Inspect the runtime'],
      ['delegate-child-2', 'Inspect the tests'],
    ] as const) {
      state = dispatch(state, {
        type: 'subagent.started',
        subagentId,
        role: 'explore',
        name,
        concurrencyGroupId: 'delegate-batch',
      });
    }

    const blocks = state.turns.flatMap((turn) => turn.blocks);
    expect(new Set(blocks.map((block) => block.id)).size).toBe(blocks.length);
    expect(blocks.filter((block) => block.kind === 'text')).toEqual([
      expect.objectContaining({ content: 'I will delegate two independent inspections.' }),
    ]);
    expect(blocks.filter((block) => block.kind === 'subagent')).toEqual([
      expect.objectContaining({
        subagentId: 'delegate-child-1',
        concurrencyGroupId: 'delegate-batch',
      }),
      expect.objectContaining({
        subagentId: 'delegate-child-2',
        concurrencyGroupId: 'delegate-batch',
      }),
    ]);
  });

  test('keeps incomplete tool-bearing narration inside the active Thought', () => {
    const dispatch = (state: ReturnType<typeof createInitialState>, event: RuntimeClientEvent) =>
      eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    let state = dispatch(createInitialState(), {
      type: 'model.requested',
      requestId: 'request-1',
    });
    state = dispatch(state, {
      type: 'reasoning.activity',
      requestId: 'request-1',
      state: 'streaming',
      segmentId: 'reasoning-1',
      text: 'Inspecting',
    });
    const summary = state.turns
      .flatMap((turn) => turn.blocks)
      .find((block) => block.kind === 'tool_summary');
    expect(summary).toEqual(
      expect.objectContaining({
        kind: 'tool_summary',
        active: true,
        hasThinking: true,
      }),
    );
    expect(summary?.latestActivity).toBeUndefined();

    state = dispatch(state, {
      type: 'reasoning.activity',
      requestId: 'request-1',
      state: 'completed',
      segmentId: 'reasoning-1',
      text: 'Inspecting the relevant files.',
    });
    const completedReasoningSummary = state.turns
      .flatMap((turn) => turn.blocks)
      .find((block) => block.kind === 'tool_summary');
    expect(completedReasoningSummary?.latestActivity).toEqual({
      kind: 'thinking',
      text: 'Inspecting the relevant files.',
    });
    state = dispatch(state, {
      type: 'model.text_delta',
      requestId: 'request-1',
      text: 'I found the first part; checking one more file.',
    });
    state = dispatch(state, {
      type: 'model.responded',
      requestId: 'request-1',
      messageId: 'message-1',
      durationMs: 73,
      toolCallCount: 1,
      summary: 'I found the first part; checking one more file.',
    });
    let blocks = state.turns.flatMap((turn) => turn.blocks);
    expect(blocks).toEqual([
      expect.objectContaining({
        kind: 'tool_summary',
        active: true,
        modelRequestId: 'request-1',
        pendingCaption: 'I found the first part; checking one more file.',
        tools: [],
      }),
    ]);

    state = dispatch(state, {
      type: 'tool.queued',
      toolId: 'read-1',
      presentationGroupId: 'message-1',
      toolName: 'read_file',
      presentation: 'exploration',
      arguments: { path: 'src/one.ts' },
      summary: 'Queued.',
    });
    state = dispatch(state, { type: 'tool.started', toolId: 'read-1' });
    blocks = state.turns.flatMap((turn) => turn.blocks);
    expect(blocks).toEqual([
      expect.objectContaining({
        kind: 'tool_summary',
        active: true,
        captions: ['I found the first part; checking one more file.'],
        tools: [expect.objectContaining({ callId: 'read-1' })],
      }),
    ]);
  });

  test('publishes the aggregate result when the last tool settles after a soft close', () => {
    const dispatch = (state: ReturnType<typeof createInitialState>, event: RuntimeClientEvent) =>
      eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    let state = dispatch(createInitialState(), {
      type: 'model.requested',
      requestId: 'soft-close-request',
    });
    state = dispatch(state, {
      type: 'model.responded',
      requestId: 'soft-close-request',
      messageId: 'soft-close-message',
      toolCallCount: 1,
    });
    state = dispatch(state, {
      type: 'tool.queued',
      toolId: 'soft-close-read',
      presentationGroupId: 'soft-close-message',
      toolName: 'read_file',
      presentation: 'exploration',
      arguments: { path: 'README.md' },
      summary: 'Queued.',
    });
    state = dispatch(state, { type: 'tool.started', toolId: 'soft-close-read' });
    state = dispatch(state, {
      type: 'tool.queued',
      toolId: 'soft-close-write',
      toolName: 'write_file',
      presentation: 'standalone',
      arguments: { path: 'notes.md', content: 'done' },
      summary: 'Queued.',
    });
    state = dispatch(state, { type: 'tool.started', toolId: 'soft-close-write' });

    let summary = state.turns
      .flatMap((turn) => turn.blocks)
      .find(
        (block): block is Extract<OutputBlock, { kind: 'tool_summary' }> =>
          block.kind === 'tool_summary',
      );
    expect(summary).toEqual(expect.objectContaining({ active: false, tools: [expect.anything()] }));
    expect(summary?.result).toBeUndefined();

    state = dispatch(state, {
      type: 'tool.finished',
      toolId: 'soft-close-read',
      toolName: 'read_file',
      presentation: 'exploration',
      result: { ok: true, exitCode: 0, stdout: '# README', stderr: '' },
      summary: 'Read complete.',
    });
    summary = state.turns
      .flatMap((turn) => turn.blocks)
      .find(
        (block): block is Extract<OutputBlock, { kind: 'tool_summary' }> =>
          block.kind === 'tool_summary',
      );
    expect(summary).toEqual(
      expect.objectContaining({ active: false, result: 'done', tools: [expect.anything()] }),
    );
  });

  test('continues terminal exploration into the following model reasoning', () => {
    const dispatch = (state: ReturnType<typeof createInitialState>, event: RuntimeClientEvent) =>
      eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    let state = createInitialState();
    const events = [
      {
        type: 'tool.queued',
        toolId: 'bash-1',
        toolName: 'shell_execute',
        presentation: 'standalone',
        arguments: { command: 'git status --short && git log --oneline -3' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'bash-1' },
      {
        type: 'tool.finished',
        toolId: 'bash-1',
        toolName: 'shell_execute',
        presentation: 'standalone',
        result: { ok: false, exitCode: 1, stdout: '', stderr: 'xcrun cache unavailable' },
        summary: 'Failed.',
      },
      { type: 'model.requested', requestId: 'request-search' },
      {
        type: 'model.responded',
        requestId: 'request-search',
        messageId: 'message-search',
        durationMs: 4_000,
        toolCallCount: 2,
      },
      {
        type: 'tool.queued',
        toolId: 'search-1',
        toolName: 'search_files',
        presentation: 'exploration',
        arguments: { pattern: 'README' },
        summary: 'Queued.',
      },
      {
        type: 'tool.queued',
        toolId: 'search-2',
        toolName: 'search_files',
        presentation: 'exploration',
        arguments: { pattern: 'AGENTS' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'search-1' },
      { type: 'tool.started', toolId: 'search-2' },
      {
        type: 'tool.finished',
        toolId: 'search-2',
        toolName: 'search_files',
        presentation: 'exploration',
        result: { ok: true, exitCode: 0, stdout: 'AGENTS.md', stderr: '' },
        summary: 'Completed.',
      },
      {
        type: 'tool.finished',
        toolId: 'search-1',
        toolName: 'search_files',
        presentation: 'exploration',
        result: { ok: true, exitCode: 0, stdout: 'README.md', stderr: '' },
        summary: 'Completed.',
      },
      { type: 'model.requested', requestId: 'request-final' },
      {
        type: 'reasoning.activity',
        requestId: 'request-final',
        state: 'streaming',
        segmentId: 'reasoning-final',
        text: 'Summarizing',
      },
      {
        type: 'reasoning.activity',
        requestId: 'request-final',
        state: 'completed',
        segmentId: 'reasoning-final',
        text: 'Summarizing the project.',
      },
      {
        type: 'model.responded',
        requestId: 'request-final',
        messageId: 'message-final',
        durationMs: 10_000,
        toolCallCount: 0,
        summary: 'Project overview.',
      },
    ] satisfies RuntimeClientEvent[];
    for (const event of events) {
      state = dispatch(state, event);
    }

    const blocks = state.turns.flatMap((turn) => turn.blocks);
    const summaries = blocks.filter(
      (block): block is Extract<(typeof blocks)[number], { kind: 'tool_summary' }> =>
        block.kind === 'tool_summary',
    );
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toEqual(
      expect.objectContaining({
        active: false,
        summaryLine: 'searched 2 file patterns',
        tools: expect.arrayContaining([
          expect.objectContaining({ callId: 'search-1' }),
          expect.objectContaining({ callId: 'search-2' }),
        ]),
      }),
    );
    expect(summaries[0]?.hasThinking).toBe(true);
    expect(summaries[0]?.timeline).toContainEqual(
      expect.objectContaining({ kind: 'thinking', text: 'Summarizing the project.' }),
    );
    expect(blocks).toContainEqual(
      expect.objectContaining({
        kind: 'text',
        content: 'Project overview.',
      }),
    );
  });

  test('keeps one exploration phase across adjacent model presentation identities', () => {
    const reduce = (state: ReturnType<typeof createInitialState>, event: RuntimeClientEvent) =>
      eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    let state = createInitialState();
    for (const event of [
      { type: 'model.requested', requestId: 'group-request-1' },
      {
        type: 'model.responded',
        requestId: 'group-request-1',
        messageId: 'group-message-1',
        toolCallCount: 1,
      },
      {
        type: 'tool.queued',
        toolId: 'group-read-1',
        presentationGroupId: 'group-message-1',
        toolName: 'read_file',
        presentation: 'exploration',
        arguments: { path: 'README.md' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'group-read-1' },
    ] satisfies RuntimeClientEvent[]) {
      state = reduce(state, event);
    }
    const first = state.turns
      .flatMap((turn) => turn.blocks)
      .find((block) => block.kind === 'tool_summary');
    expect(first).toEqual(
      expect.objectContaining({ modelRequestId: 'group-request-1', summaryLine: 'read 1 file' }),
    );

    state = reduce(state, { type: 'model.requested', requestId: 'group-request-2' });
    state = reduce(state, {
      type: 'reasoning.activity',
      requestId: 'group-request-2',
      state: 'completed',
      segmentId: 'group-reasoning-2',
      text: 'A distinct step.',
    });
    const summaries = state.turns
      .flatMap((turn) => turn.blocks)
      .filter((block) => block.kind === 'tool_summary');
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toEqual(
      expect.objectContaining({
        modelRequestId: 'group-request-2',
        summaryLine: 'read 1 file',
        tools: [expect.objectContaining({ callId: 'group-read-1', status: 'running' })],
        timeline: expect.arrayContaining([
          expect.objectContaining({ kind: 'thinking', text: 'A distinct step.' }),
        ]),
      }),
    );
  });

  test('keeps later exploration groups in the same continuous Thought', () => {
    const reduce = (state: ReturnType<typeof createInitialState>, event: RuntimeClientEvent) =>
      eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    let state = createInitialState();
    const events = [
      { type: 'model.requested', requestId: 'request-group-a' },
      {
        type: 'reasoning.activity',
        requestId: 'request-group-a',
        state: 'completed',
        segmentId: 'reasoning-group-a',
        text: 'Inspect the entry points.',
      },
      {
        type: 'model.responded',
        requestId: 'request-group-a',
        messageId: 'message-group-a',
        toolCallCount: 1,
      },
      {
        type: 'tool.queued',
        toolId: 'read-group-a',
        presentationGroupId: 'message-group-a',
        toolName: 'read_file',
        presentation: 'exploration',
        arguments: { path: 'README.md' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'read-group-a' },
      {
        type: 'tool.finished',
        toolId: 'read-group-a',
        toolName: 'read_file',
        presentation: 'exploration',
        result: { ok: true, exitCode: 0, stdout: 'README', stderr: '' },
        summary: 'Completed.',
      },
      { type: 'model.requested', requestId: 'request-group-b' },
      {
        type: 'reasoning.activity',
        requestId: 'request-group-b',
        state: 'completed',
        segmentId: 'reasoning-group-b',
        text: 'Inspect the implementation.',
      },
      {
        type: 'model.responded',
        requestId: 'request-group-b',
        messageId: 'message-group-b',
        toolCallCount: 1,
      },
      {
        type: 'tool.queued',
        toolId: 'search-group-b',
        presentationGroupId: 'message-group-b',
        toolName: 'search_files',
        presentation: 'exploration',
        arguments: { pattern: '*.ts' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'search-group-b' },
    ] satisfies RuntimeClientEvent[];
    for (const event of events) state = reduce(state, event);

    const summaries = state.turns
      .flatMap((turn) => turn.blocks)
      .filter(
        (block): block is Extract<OutputBlock, { kind: 'tool_summary' }> =>
          block.kind === 'tool_summary',
      );
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toEqual(
      expect.objectContaining({
        active: true,
        presentationGroupId: 'message-group-b',
        modelRequestId: 'request-group-b',
        summaryLine: 'read 1 file, searched 1 file pattern',
        tools: [
          expect.objectContaining({ callId: 'read-group-a', status: 'done' }),
          expect.objectContaining({ callId: 'search-group-b', status: 'running' }),
        ],
      }),
    );
    expect(state.presentationGroupSummaryIds).toMatchObject({
      'message-group-a': summaries[0]!.id,
      'message-group-b': summaries[0]!.id,
    });
  });

  test('keeps terminal exploration when next reasoning overtakes model.requested', () => {
    const reduce = (state: ReturnType<typeof createInitialState>, event: RuntimeClientEvent) =>
      eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    let state = createInitialState();
    for (const event of [
      { type: 'model.requested', requestId: 'race-request-1' },
      {
        type: 'reasoning.activity',
        requestId: 'race-request-1',
        state: 'completed',
        segmentId: 'race-reasoning-1',
        text: 'Inspect the project entry points.',
      },
      {
        type: 'model.responded',
        requestId: 'race-request-1',
        messageId: 'race-message-1',
        durationMs: 2_000,
        toolCallCount: 1,
        summary: '先查看项目入口。',
      },
      {
        type: 'tool.queued',
        toolId: 'race-read-1',
        presentationGroupId: 'race-message-1',
        toolName: 'read_file',
        presentation: 'exploration',
        arguments: { path: 'README.md' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'race-read-1' },
      {
        type: 'tool.finished',
        toolId: 'race-read-1',
        toolName: 'read_file',
        presentation: 'exploration',
        result: { ok: true, exitCode: 0, stdout: '# Project', stderr: '' },
        summary: 'Completed.',
      },
    ] satisfies RuntimeClientEvent[]) {
      state = reduce(state, event);
    }

    const original = state.turns
      .flatMap((turn) => turn.blocks)
      .find(
        (block): block is Extract<OutputBlock, { kind: 'tool_summary' }> =>
          block.kind === 'tool_summary',
      );
    expect(original).toEqual(expect.objectContaining({ active: true, summaryLine: 'read 1 file' }));

    // The ephemeral lane can overtake the durable requested notification.
    state = reduce(state, {
      type: 'reasoning.activity',
      requestId: 'race-request-2',
      state: 'completed',
      segmentId: 'race-reasoning-2',
      text: 'Continue with the package structure.',
    });
    state = reduce(state, { type: 'model.requested', requestId: 'race-request-2' });

    const summaries = state.turns
      .flatMap((turn) => turn.blocks)
      .filter(
        (block): block is Extract<OutputBlock, { kind: 'tool_summary' }> =>
          block.kind === 'tool_summary',
      );
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toEqual(
      expect.objectContaining({
        id: original?.id,
        active: true,
        modelRequestId: 'race-request-2',
        summaryLine: 'read 1 file',
        latestActivity: {
          kind: 'thinking',
          text: 'Continue with the package structure.',
        },
      }),
    );
  });

  test('keeps missing and mismatched tool identities outside the active Thought', () => {
    const reduce = (state: ReturnType<typeof createInitialState>, event: RuntimeClientEvent) =>
      eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    let state = createInitialState();
    for (const event of [
      { type: 'model.requested', requestId: 'identity-request-1' },
      {
        type: 'model.responded',
        requestId: 'identity-request-1',
        messageId: 'identity-message-1',
        toolCallCount: 1,
      },
      { type: 'model.requested', requestId: 'identity-request-2' },
      {
        type: 'reasoning.activity',
        requestId: 'identity-request-2',
        state: 'completed',
        segmentId: 'identity-reasoning-2',
        text: 'New reasoning.',
      },
      {
        type: 'tool.queued',
        toolId: 'identity-missing',
        toolName: 'read_file',
        presentation: 'exploration',
        arguments: { path: 'README.md' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'identity-missing' },
      {
        type: 'tool.queued',
        toolId: 'identity-mismatch',
        presentationGroupId: 'identity-message-1',
        toolName: 'search_files',
        presentation: 'exploration',
        arguments: { pattern: 'README' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'identity-mismatch' },
    ] satisfies RuntimeClientEvent[]) {
      state = reduce(state, event);
    }

    const summaries = state.turns
      .flatMap((turn) => turn.blocks)
      .filter((block) => block.kind === 'tool_summary');
    const activeThought = summaries.find((block) => block.modelRequestId === 'identity-request-2');
    expect(activeThought).toEqual(
      expect.objectContaining({ active: false, hasThinking: true, tools: [] }),
    );
    expect(
      summaries
        .filter((block) => block.modelRequestId === undefined)
        .flatMap((block) => block.tools.map((tool) => tool.callId)),
    ).toEqual(['identity-missing', 'identity-mismatch']);
    expect(summaries.filter((block) => block.active)).toHaveLength(1);
  });

  test('keeps adjacent final reasoning with the preceding terminal exploration step', () => {
    const events = [
      {
        type: 'user.message',
        messageId: 'post-bash-resume-user',
        kind: 'task',
        text: 'Give me a project overview.',
      },
      {
        type: 'model.requested',
        requestId: 'post-bash-resume-searches',
      },
      {
        type: 'model.responded',
        requestId: 'post-bash-resume-searches',
        messageId: 'post-bash-resume-searches-message',
        durationMs: 2_000,
        toolCallCount: 3,
      },
      {
        type: 'tool.queued',
        toolId: 'post-bash-resume-bash',
        toolName: 'shell_execute',
        presentation: 'standalone',
        arguments: { command: 'git status --short' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'post-bash-resume-bash' },
      ...(['CLAUDE.md', 'package.json'] as const).flatMap(
        (pattern, index): RuntimeClientEvent[] => {
          const toolId = `post-bash-resume-search-${index}`;
          return [
            {
              type: 'tool.queued' as const,
              toolId,
              toolName: 'search_files',
              presentation: 'exploration' as const,
              arguments: { pattern },
              summary: 'Queued.',
            },
            { type: 'tool.started' as const, toolId },
            {
              type: 'tool.finished' as const,
              toolId,
              toolName: 'search_files',
              presentation: 'exploration' as const,
              result: { ok: true as const, exitCode: 0, stdout: pattern, stderr: '' },
              summary: 'Completed.',
            },
          ];
        },
      ),
      // The independent Bash terminal arrives after both searches. It owns
      // the earlier standalone card and must not close their aggregate.
      {
        type: 'tool.finished',
        toolId: 'post-bash-resume-bash',
        toolName: 'shell_execute',
        presentation: 'standalone',
        result: { ok: true, exitCode: 0, stdout: '', stderr: '' },
        summary: 'Completed.',
      },
      { type: 'model.requested', requestId: 'post-bash-resume-final' },
      {
        type: 'reasoning.activity',
        requestId: 'post-bash-resume-final',
        state: 'completed',
        segmentId: 'post-bash-resume-final-reasoning',
        text: 'Synthesizing the search results.',
      },
      {
        type: 'model.responded',
        requestId: 'post-bash-resume-final',
        messageId: 'post-bash-resume-final-message',
        durationMs: 14_000,
        toolCallCount: 0,
        summary: 'POST_BASH_RESUME_DONE',
      },
      {
        type: 'run.terminal',
        runId: 'post-bash-resume-run',
        status: 'completed',
        summary: 'POST_BASH_RESUME_DONE',
      },
    ] satisfies RuntimeClientEvent[];
    const reduce = (
      runtimeEvents: readonly RuntimeClientEvent[],
      initial: TuiState = {
        ...createInitialState(),
        runtimeAuthority: runtimeAuthority('post-bash-resume-run'),
      },
    ) =>
      runtimeEvents.reduce<TuiState>(
        (state, event) => eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
        initial,
      );
    const assertProjection = (
      blocks: ReturnType<typeof reduce>['turns'][number]['blocks'],
      expectThinking = true,
    ) => {
      const summaries = blocks.filter(
        (block): block is Extract<(typeof blocks)[number], { kind: 'tool_summary' }> =>
          block.kind === 'tool_summary',
      );
      expect(summaries).toHaveLength(1);
      expect(summaries[0]).toEqual(
        expect.objectContaining({
          summaryLine: 'searched 2 file patterns',
        }),
      );
      if (expectThinking) {
        expect(summaries[0]?.hasThinking).toBe(true);
        expect(summaries[0]?.timeline ?? []).toContainEqual(
          expect.objectContaining({ kind: 'thinking', text: 'Synthesizing the search results.' }),
        );
      } else {
        expect(summaries[0]?.hasThinking).toBeUndefined();
        expect(summaries[0]?.timeline ?? []).not.toContainEqual(
          expect.objectContaining({ kind: 'thinking', text: 'Synthesizing the search results.' }),
        );
      }
      expect(blocks).toContainEqual(
        expect.objectContaining({
          kind: 'text',
          content: 'POST_BASH_RESUME_DONE',
        }),
      );
    };

    const bashTerminalIndex = events.findIndex(
      (event) => event.type === 'tool.finished' && event.toolId === 'post-bash-resume-bash',
    );
    const afterBashTerminal = reduce(events.slice(0, bashTerminalIndex + 1));
    const activeSearchSummary = afterBashTerminal.turns
      .flatMap((turn) => turn.blocks)
      .find((block) => block.kind === 'tool_summary');
    expect(activeSearchSummary).toEqual(
      expect.objectContaining({ active: true, summaryLine: 'searched 2 file patterns' }),
    );
    expect(afterBashTerminal.currentThoughtSummaryId).toBe(activeSearchSummary?.id);

    assertProjection(reduce(events).turns.flatMap((turn) => turn.blocks));

    const replay = sessionDataToUI({
      threadId: 'post-bash-resume-session',
      messages: [],
      runtimeEvents: events.map((event) => acceptedEnvelope(event)),
      interrupt: null,
      modelProvider: 'test',
      modelName: 'test',
      thinkingLevel: null,
      plan: null,
      interactionMode: 'accept_edits',
      recovery: 'normal',
    });
    assertProjection(replay.blocks);

    // Durable terminal delivery may still overtake completed reasoning during
    // replay. It must enrich the answer owned by that request, never the prior
    // request's tool summary.
    const reasoningIndex = events.findIndex((event) => event.type === 'reasoning.activity');
    const modelRespondedIndex = events.findIndex(
      (event) => event.type === 'model.responded' && event.requestId === 'post-bash-resume-final',
    );
    const terminalBeforeReasoning = [
      ...events.slice(0, reasoningIndex),
      events[modelRespondedIndex]!,
      events[reasoningIndex]!,
      ...events.slice(modelRespondedIndex + 1),
    ];
    assertProjection(
      reduce(terminalBeforeReasoning).turns.flatMap((turn) => turn.blocks),
      false,
    );
  });

  test('keeps late narration as text before the following tool-bearing summary', () => {
    const dispatch = (state: ReturnType<typeof createInitialState>, event: RuntimeClientEvent) =>
      eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    const caption = 'I found the first result; checking the remaining files.';
    let state = createInitialState();
    const events = [
      { type: 'model.requested', requestId: 'request-late-caption' },
      {
        type: 'reasoning.activity',
        requestId: 'request-late-caption',
        state: 'completed',
        segmentId: 'reasoning-late-caption',
        text: 'Inspecting the project.',
      },
      {
        type: 'model.responded',
        requestId: 'request-late-caption',
        messageId: 'message-late-caption',
        durationMs: 14_000,
        toolCallCount: 2,
        summary: caption,
      },
      // The durable response has already declared exploration tools, but
      // their started facts have not reached the Client pump yet. This late
      // narration still belongs to the same active tool-bearing Thought.
      { type: 'model.text_delta', requestId: 'request-late-caption', text: caption },
      {
        type: 'tool.queued',
        toolId: 'late-search-1',
        toolName: 'search_files',
        presentation: 'exploration',
        arguments: { pattern: 'README' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'late-search-1' },
      {
        type: 'tool.queued',
        toolId: 'late-search-2',
        toolName: 'search_files',
        presentation: 'exploration',
        arguments: { pattern: 'AGENTS' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'late-search-2' },
    ] satisfies RuntimeClientEvent[];
    for (const event of events) {
      state = dispatch(state, event);
    }

    const summaries = state.turns
      .flatMap((turn) => turn.blocks)
      .filter(
        (
          block,
        ): block is Extract<
          (typeof state.turns)[number]['blocks'][number],
          { kind: 'tool_summary' }
        > => block.kind === 'tool_summary',
      );
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toEqual(
      expect.objectContaining({
        active: true,
        hasThought: false,
        summaryLine: 'searched 2 file patterns',
      }),
    );
    expect(summaries[0]!.tools).toHaveLength(2);
    expect(
      state.turns
        .flatMap((turn) => turn.blocks)
        .filter((block) => block.kind === 'text' && block.content === caption),
    ).toHaveLength(1);
  });

  test('settles an active Thought at an approval boundary and falls back from a missing terminal queue', () => {
    let state = eventReducer(createInitialState(), {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'reasoning.activity',
        requestId: 'request-approval-reason',
        state: 'streaming',
        segmentId: 'approval-reason',
        text: 'Checking.',
      },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'approval.queued',
        queueSequence: 0,
        interaction: {
          kind: 'approval',
          interactionId: 'approval-boundary',
          sessionRevision: 1,
          generation: 0,
          grants: ['approve_once'],
          owner: { kind: 'root_tool', toolCallId: 'approval-boundary-tool' },
        },
      },
    });
    expect(state.currentThoughtSummaryId).toBeUndefined();
    expect(state.turns.flatMap((turn) => turn.blocks).at(-1)).toEqual(
      expect.objectContaining({ kind: 'tool_summary', active: false }),
    );

    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'tool.finished',
        toolId: 'missing-queue',
        toolName: 'write_file',
        presentation: 'standalone',
        result: { ok: true, exitCode: 0, stdout: 'Wrote notes.md', stderr: '' },
        summary: 'Completed.',
      },
    });
    expect(state.turns.flatMap((turn) => turn.blocks)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'tool_card',
          callId: 'missing-queue',
          name: 'write_file',
          summary: 'Wrote notes.md',
        }),
      ]),
    );
  });

  test('keeps ask_user outside the Thinking tool aggregate', () => {
    const events = [
      { type: 'model.requested', requestId: 'ask-request' },
      {
        type: 'reasoning.activity',
        requestId: 'ask-request',
        state: 'completed',
        segmentId: 'ask-reasoning',
        text: 'I need the user to choose.',
      },
      {
        type: 'model.responded',
        requestId: 'ask-request',
        messageId: 'ask-message',
        durationMs: 4_000,
        toolCallCount: 1,
      },
      {
        type: 'tool.queued',
        toolId: 'ask-tool',
        presentationGroupId: 'ask-message',
        toolName: 'ask_user',
        presentation: 'standalone',
        arguments: { question: 'Continue?' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'ask-tool' },
      {
        type: 'input.requested',
        interaction: {
          kind: 'input',
          interactionId: 'ask-interaction',
          sessionRevision: 5,
          question: 'Continue?',
          allowFreeText: true,
          options: [],
        },
      },
    ] satisfies RuntimeClientEvent[];
    const state = events.reduce(
      (current, event) => eventReducer(current, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
      createInitialState(),
    );
    const blocks = state.turns.flatMap((turn) => turn.blocks);
    const summaries = blocks.filter(
      (block): block is Extract<OutputBlock, { kind: 'tool_summary' }> =>
        block.kind === 'tool_summary',
    );

    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toEqual(
      expect.objectContaining({ active: false, tools: [], summaryLine: '' }),
    );
    expect(blocks).toContainEqual(
      expect.objectContaining({ kind: 'tool_card', callId: 'ask-tool', name: 'ask_user' }),
    );
    expect(blocks).toContainEqual(
      expect.objectContaining({ kind: 'question', interactionId: 'ask-interaction' }),
    );
  });

  test('consumes reasoning once across repeated approval and standalone-tool boundaries', () => {
    const approval = (interactionId: string, sessionRevision: number) =>
      ({
        type: 'approval.queued',
        queueSequence: sessionRevision,
        interaction: {
          kind: 'approval',
          interactionId,
          sessionRevision,
          generation: 0,
          grants: ['approve_once'],
          owner: { kind: 'root_tool', toolCallId: interactionId },
        },
      }) satisfies RuntimeClientEvent;
    const events = [
      { type: 'model.requested', requestId: 'approval-batch-request' },
      {
        type: 'reasoning.activity',
        requestId: 'approval-batch-request',
        state: 'completed',
        segmentId: 'approval-batch-reasoning',
        text: 'Inspecting two independent commands.',
      },
      {
        type: 'model.text_delta',
        requestId: 'approval-batch-request',
        text: 'I checked the repository; next I will run two commands.',
      },
      {
        type: 'model.responded',
        requestId: 'approval-batch-request',
        messageId: 'approval-batch-message',
        durationMs: 4_012,
        toolCallCount: 2,
        summary: 'I checked the repository; next I will run two commands.',
      },
      ...(['approval-shell-1', 'approval-shell-2'] as const).map(
        (toolId) =>
          ({
            type: 'tool.queued',
            toolId,
            presentationGroupId: 'approval-batch-message',
            toolName: 'shell_execute',
            presentation: 'standalone',
            arguments: { command: 'git status --short' },
            summary: 'Queued.',
          }) satisfies RuntimeClientEvent,
      ),
      approval('approval-boundary-1', 1),
      {
        type: 'approval.granted',
        interactionId: 'approval-boundary-1',
        generation: 0,
        owner: { kind: 'root_tool', toolCallId: 'approval-boundary-1' },
      },
      { type: 'tool.started', toolId: 'approval-shell-1' },
      approval('approval-boundary-2', 2),
    ] satisfies RuntimeClientEvent[];

    const state = events.reduce(
      (current, event) => eventReducer(current, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
      createInitialState(),
    );
    const blocks = state.turns.flatMap((turn) => turn.blocks);
    expect(blocks.filter((block) => block.kind === 'tool_summary')).toEqual([]);
    expect(blocks.filter((block) => block.kind === 'text')).toEqual([
      expect.objectContaining({
        content: 'I checked the repository; next I will run two commands.',
        thoughtContent: 'Inspecting two independent commands.',
        thoughtElapsedMs: 4_012,
      }),
    ]);
    expect(blocks.filter((block) => block.kind === 'tool_card')).toEqual([
      expect.objectContaining({ callId: 'approval-shell-1', status: 'running' }),
    ]);
    expect(state.currentModelReasoningRequestId).toBeUndefined();
    expect(state.currentModelReasoningText).toBeUndefined();
  });

  test('projects a live Thinking owner without exposing its reasoning as message text', () => {
    const state = eventReducer(createInitialState(), {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'reasoning.activity',
        requestId: 'request-cached-reason',
        state: 'streaming',
        segmentId: 'cached-reason',
        text: 'Not committed yet.',
      },
    });
    expect(state.turns.flatMap((turn) => turn.blocks)).toEqual([
      expect.objectContaining({
        kind: 'tool_summary',
        active: true,
        hasThinking: true,
        tools: [],
      }),
    ]);
    expect(state.currentModelReasoningText).toBe('Not committed yet.');
    expect(state.currentModelReasoningStreamed).toBe(true);
  });

  test('turns closed provider and verification facts into actionable safe interactions', () => {
    let state = eventReducer(createInitialState(), {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'provider.action',
        status: 'required',
        interaction: {
          kind: 'provider_action',
          interactionId: 'provider-1',
          sessionRevision: 3,
          provider: { providerId: 'oauth' },
          action: 'approve',
          title: 'Provider admission required',
        },
      },
    });
    expect(state.interrupt).toEqual(
      expect.objectContaining({ kind: 'input', interactionId: 'provider-1' }),
    );
    expect(state.turns.flatMap((turn) => turn.blocks).at(-1)).toEqual(
      expect.objectContaining({
        kind: 'question',
        question: expect.objectContaining({
          question: "Required MCP provider 'oauth' requires a decision.",
          options: expect.arrayContaining([expect.objectContaining({ label: 'Session Waive' })]),
        }),
      }),
    );

    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'interaction.settled',
        interactionId: 'provider-1',
        sessionRevision: 4,
        outcome: 'completed',
      },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'verification.status',
        status: 'pending',
        interaction: {
          kind: 'verification',
          interactionId: 'verification-1',
          sessionRevision: 5,
          verification: { verificationId: 'verification-1', revision: 'revision-1' },
        },
      },
    });
    expect(state.interrupt).toEqual(
      expect.objectContaining({ kind: 'input', interactionId: 'verification-1' }),
    );
  });

  test('preserves approval generation and interaction identity without a raw approval payload', () => {
    const state = eventReducer(createInitialState(), {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'approval.queued',
        queueSequence: 4,
        interaction: {
          kind: 'approval',
          interactionId: 'approval-1',
          sessionRevision: 8,
          generation: 3,
          grants: ['approve_once'],
          owner: { kind: 'root_tool', toolCallId: 'approval-1' },
        },
      },
    });
    expect(state.interrupt).toEqual(
      expect.objectContaining({ kind: 'approval', interactionId: 'approval-1' }),
    );
    expect(state.pendingApprovals?.get('approval-1')).toEqual(
      expect.objectContaining({ generation: 3, sequence: 4 }),
    );
  });
});

test('completed reasoning does not count the active model interval twice', () => {
  const clock = spyOn(Date, 'now').mockReturnValue(1000);
  try {
    let state = createInitialState();
    const dispatch = (event: RuntimeClientEvent) => {
      state = eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    };
    dispatch({ type: 'model.requested', requestId: 'clock-request' });
    dispatch({
      type: 'reasoning.activity',
      requestId: 'clock-request',
      segmentId: 'segment',
      state: 'streaming',
      text: 'Plan',
    });
    clock.mockReturnValue(8000);
    dispatch({
      type: 'reasoning.activity',
      requestId: 'clock-request',
      segmentId: 'segment',
      state: 'completed',
      text: 'Plan',
    });
    const summary = state.turns
      .flatMap((turn) => turn.blocks)
      .find((block) => block.kind === 'tool_summary');
    expect(summary?.kind).toBe('tool_summary');
    if (summary?.kind !== 'tool_summary') return;
    expect(summary.totalElapsedMs + (8000 - summary.liveModelStartedAt!)).toBe(7000);
    dispatch({
      type: 'model.responded',
      requestId: 'clock-request',
      messageId: 'clock-message',
      toolCallCount: 0,
      summary: 'Answer',
      durationMs: 7500,
    });
    expect(state.turns.flatMap((turn) => turn.blocks)).toContainEqual(
      expect.objectContaining({ kind: 'text', thoughtElapsedMs: 7500 }),
    );
  } finally {
    clock.mockRestore();
  }
});
