import { expect, test } from 'bun:test';
import type { RuntimeClientEvent } from '@kite-ai/runtime-contract';
import { createInitialState } from '../../src/tui/App';
import { isTuiRunActive } from '../../src/tui/presentation/selectors';
import type { OutputBlock, TuiState } from '../../src/tui/types';
import { eventReducer, runtimeAuthority } from './fixture';

export function registerMessagesTests() {
  test('fails closed when the bounded request assembly set overflows', () => {
    let state = createInitialState();
    for (let index = 0; index < 65; index += 1) {
      state = eventReducer(state, {
        type: 'ACCEPT_PRESENTATION_ENVELOPE',
        event: { type: 'model.requested', requestId: `request-${index}` },
      });
    }
    expect(state.requestAssemblies?.size).toBe(64);
    expect(state.requestAssemblyOverflow).toBe(true);

    const beforeTerminal = state;
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'model.responded',
        requestId: 'request-64',
        messageId: 'message-overflow',
        toolCallCount: 0,
        summary: 'must not seal',
      },
    });
    expect(state).toBe(beforeTerminal);
  });

  test('shows a local prompt immediately and upgrades only its marked durable echo', () => {
    let state = eventReducer(createInitialState(), { type: 'SET_RUNNING' });
    state = eventReducer(state, { type: 'LOCAL_USER_PROMPT', text: 'Same prompt' });
    expect(state.turns.flatMap((turn) => turn.blocks)).toEqual([
      expect.objectContaining({ kind: 'user', content: 'Same prompt', pendingEcho: true }),
    ]);

    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'user.message',
        messageId: 'message-1',
        kind: 'task',
        text: 'Same prompt',
      },
    });
    expect(state.turns.flatMap((turn) => turn.blocks)).toEqual([
      expect.objectContaining({
        kind: 'user',
        content: 'Same prompt',
        messageId: 'message-1',
        pendingEcho: undefined,
      }),
    ]);

    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'user.message',
        messageId: 'message-2',
        kind: 'task',
        text: 'Same prompt',
      },
    });
    expect(state.turns.flatMap((turn) => turn.blocks)).toHaveLength(2);
  });

  test('renders an accepted queued prompt once when the receipt arrives before its message', () => {
    let state: ReturnType<typeof createInitialState> = {
      ...createInitialState(),
      activeSessionId: 'session-1',
    };
    state = eventReducer(state, {
      type: 'QUEUE_LOCAL_PROMPT',
      id: 1,
      sessionId: 'session-1',
      text: 'Queued prompt',
    });
    state = eventReducer(state, {
      type: 'ACCEPT_QUEUED_PROMPT',
      id: 1,
      sessionId: 'session-1',
      text: 'Queued prompt',
      messageId: 'queued-message-1',
    });
    expect(state.queuedPrompts).toEqual([]);
    expect(state.turns.flatMap((turn) => turn.blocks)).toEqual([
      expect.objectContaining({ kind: 'user', content: 'Queued prompt', pendingEcho: true }),
    ]);

    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'user.message',
        messageId: 'queued-message-1',
        kind: 'task',
        text: 'Queued prompt',
      },
    });
    expect(state.turns.flatMap((turn) => turn.blocks)).toEqual([
      expect.objectContaining({
        kind: 'user',
        content: 'Queued prompt',
        messageId: 'queued-message-1',
        pendingEcho: undefined,
      }),
    ]);
  });

  test('renders an accepted queued prompt once when its message arrives before the receipt', () => {
    let state: ReturnType<typeof createInitialState> = {
      ...createInitialState(),
      activeSessionId: 'session-1',
    };
    state = eventReducer(state, {
      type: 'QUEUE_LOCAL_PROMPT',
      id: 1,
      sessionId: 'session-1',
      text: 'Queued prompt',
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'user.message',
        messageId: 'queued-message-1',
        kind: 'task',
        text: 'Queued prompt',
      },
    });
    expect(state.queuedPrompts).toEqual([]);

    state = eventReducer(state, {
      type: 'ACCEPT_QUEUED_PROMPT',
      id: 1,
      sessionId: 'session-1',
      text: 'Queued prompt',
      messageId: 'queued-message-1',
    });
    expect(state.turns.flatMap((turn) => turn.blocks)).toEqual([
      expect.objectContaining({
        kind: 'user',
        content: 'Queued prompt',
        messageId: 'queued-message-1',
      }),
    ]);
    expect(
      state.turns
        .flatMap((turn) => turn.blocks)
        .some((block) => block.kind === 'user' && block.pendingEcho === true),
    ).toBe(false);
    expect(state.runPromptPresented).toBe(true);
  });

  test('does not consume an identical queued successor when acknowledging an earlier local echo', () => {
    let state: ReturnType<typeof createInitialState> = {
      ...createInitialState(),
      activeSessionId: 'session-1',
    };
    state = eventReducer(state, { type: 'LOCAL_USER_PROMPT', text: 'Same prompt' });
    state = eventReducer(state, {
      type: 'QUEUE_LOCAL_PROMPT',
      id: 1,
      sessionId: 'session-1',
      text: 'Same prompt',
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'user.message',
        messageId: 'earlier-message',
        kind: 'task',
        text: 'Same prompt',
      },
    });

    expect(state.queuedPrompts).toEqual([{ id: 1, sessionId: 'session-1', text: 'Same prompt' }]);
    expect(state.turns.flatMap((turn) => turn.blocks)).toEqual([
      expect.objectContaining({
        kind: 'user',
        content: 'Same prompt',
        messageId: 'earlier-message',
      }),
    ]);
  });

  test('queueing a prompt preserves the active Thought projection by identity', () => {
    const initial = createInitialState();
    const turns = [
      {
        blocks: [
          {
            id: 1,
            kind: 'tool_summary' as const,
            tools: [],
            totalElapsedMs: 2_000,
            createdAt: Date.now() - 2_000,
            summaryLine: '',
            active: true,
            hasThought: true,
            hasThinking: true,
          },
        ],
      },
    ];
    const state = {
      ...initial,
      activeSessionId: 'session-1',
      runPromptPresented: false,
      turns,
      currentThoughtSummaryId: 1,
      currentModelRequestId: 'active-request',
    };

    const queued = eventReducer(state, {
      type: 'QUEUE_LOCAL_PROMPT',
      id: 1,
      sessionId: 'session-1',
      text: 'Queued prompt',
    });

    expect(queued.turns).toBe(turns);
    expect(queued.currentThoughtSummaryId).toBe(1);
    expect(queued.currentModelRequestId).toBe('active-request');
  });

  test('removes only an unacknowledged local prompt when submission fails', () => {
    let state = eventReducer(createInitialState(), { type: 'SET_RUNNING' });
    state = eventReducer(state, { type: 'LOCAL_USER_PROMPT', text: 'Not accepted' });
    expect(isTuiRunActive(state)).toBe(true);
    expect(state.runPromptPresented).toBe(true);
    state = eventReducer(state, { type: 'DROP_LOCAL_USER_PROMPT', text: 'Not accepted' });
    expect(state.turns).toEqual([]);
    expect(isTuiRunActive(state)).toBe(false);
    expect(state.runPromptPresented).toBe(false);
  });

  test('removes a rejected steering prompt from its original background session', () => {
    const initial = createInitialState();
    const pendingTurn = eventReducer(
      { ...initial, activeSessionId: 'session-one' },
      { type: 'LOCAL_USER_PROMPT', text: 'Rejected guidance' },
    ).turns;
    const state: TuiState = {
      ...initial,
      activeSessionId: 'session-two',
      sessions: [
        {
          threadId: 'session-one',
          name: 'One',
          workspace: '/one',
          active: false,
          pendingInterrupt: false,
          interrupt: null,
          plan: null,
          status: initial.status,
          turns: pendingTurn,
          runPromptPresented: true,
        },
      ],
    };

    const next = eventReducer(state, {
      type: 'DROP_SESSION_LOCAL_USER_PROMPT',
      sessionId: 'session-one',
      text: 'Rejected guidance',
      failureKind: 'steer',
    });

    expect(next.activeSessionId).toBe('session-two');
    expect(next.sessions[0]?.turns).toEqual([]);
    expect(next.sessions[0]?.runPromptPresented).toBe(true);
  });

  test('a failed start admission drops the original background Session prompt', () => {
    const initial = createInitialState();
    const admitted = eventReducer(
      { ...initial, activeSessionId: 'session-one' },
      {
        type: 'LOCAL_USER_PROMPT',
        text: 'Start this task',
        localPromptId: 'start-one',
      },
    );
    const state: TuiState = {
      ...initial,
      activeSessionId: 'session-two',
      sessions: [
        {
          threadId: 'session-one',
          name: 'One',
          workspace: '/one',
          active: false,
          pendingInterrupt: false,
          interrupt: null,
          plan: null,
          status: initial.status,
          turns: admitted.turns,
          runPromptPresented: true,
        },
      ],
    };

    const next = eventReducer(state, {
      type: 'DROP_SESSION_LOCAL_USER_PROMPT',
      sessionId: 'session-one',
      text: 'Start this task',
      localPromptId: 'start-one',
      failureKind: 'start',
    });

    expect(next.sessions[0]?.turns).toEqual([]);
    expect(next.sessions[0]?.runPromptPresented).toBe(false);
  });

  test('a failed steer removes only its prompt without ending the active Run presentation', () => {
    let state = eventReducer(createInitialState(), { type: 'SET_RUNNING' });
    state = eventReducer(state, {
      type: 'LOCAL_USER_PROMPT',
      text: 'Rejected steer',
      localPromptId: 'steer-one',
    });
    const runStartTime = state.runStartTime;

    state = eventReducer(state, {
      type: 'DROP_LOCAL_USER_PROMPT',
      text: 'Rejected steer',
      localPromptId: 'steer-one',
      failureKind: 'steer',
    });

    expect(state.turns).toEqual([]);
    expect(state.exited).toBe(false);
    expect(state.runStartTime).toBe(runStartTime);
    expect(isTuiRunActive(state)).toBe(true);
  });

  test('settles identical optimistic prompts independently by local identity', () => {
    let state = createInitialState();
    state = eventReducer(state, {
      type: 'LOCAL_USER_PROMPT',
      text: 'continue',
      localPromptId: 'local-one',
    });
    state = eventReducer(state, {
      type: 'LOCAL_USER_PROMPT',
      text: 'continue',
      localPromptId: 'local-two',
    });
    state = eventReducer(state, {
      type: 'ACCEPT_LOCAL_PROMPT',
      text: 'continue',
      localPromptId: 'local-two',
      messageId: 'message-two',
    });
    state = eventReducer(state, {
      type: 'DROP_LOCAL_USER_PROMPT',
      text: 'continue',
      localPromptId: 'local-one',
    });

    const users = state.turns
      .flatMap((turn) => turn.blocks)
      .filter((block) => block.kind === 'user');
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      content: 'continue',
      localPromptId: 'local-two',
      messageId: 'message-two',
    });
  });

  test('renders a durable user prompt once by message identity across replay', () => {
    const first = {
      type: 'user.message' as const,
      messageId: 'message-identity-1',
      kind: 'task' as const,
      text: '你好',
    };
    // Reconnect/replay must never use prompt text as a deduplication key:
    // identical text under another durable identity remains another turn.
    const sameTextNewMessage = { ...first, messageId: 'message-identity-2' };

    let state = eventReducer(createInitialState(), {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: first,
    });
    state = eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event: first });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: sameTextNewMessage,
    });

    const userBlocks = state.turns
      .flatMap((turn) => turn.blocks)
      .filter(
        (
          block,
        ): block is Extract<(typeof state.turns)[number]['blocks'][number], { kind: 'user' }> =>
          block.kind === 'user',
      );
    expect(userBlocks).toHaveLength(2);
    expect(userBlocks.map((block) => block.messageId)).toEqual([
      'message-identity-1',
      'message-identity-2',
    ]);
    expect(userBlocks.map((block) => block.content)).toEqual(['你好', '你好']);
  });

  test('renders safe user/model/tool facts without raw tool arguments or paths', () => {
    let state = createInitialState();
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'user.message',
        messageId: 'message-1',
        kind: 'task',
        text: 'Refactor the client.',
      },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: { type: 'model.requested', requestId: 'request-safe-facts' },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'model.text_delta',
        requestId: 'request-safe-facts',
        text: 'I will inspect the contract.',
      },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'model.responded',
        requestId: 'request-safe-facts',
        messageId: 'message-safe-facts',
        toolCallCount: 1,
        summary: 'I will inspect the contract.',
      },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'tool.queued',
        toolId: 'tool-1',
        toolName: 'other',
        presentation: 'standalone',
        arguments: {},
        summary: 'Inspecting runtime contract.',
      },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: { type: 'tool.started', toolId: 'tool-1', summary: 'Running tool.' },
    });
    const blocks = state.turns.flatMap((turn) => turn.blocks);
    expect(blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'user', content: 'Refactor the client.' }),
        expect.objectContaining({ kind: 'text', content: 'I will inspect the contract.' }),
        expect.objectContaining({ kind: 'tool_card', callId: 'tool-1', args: {} }),
      ]),
    );
  });

  test('renders distinct safe tool cards from the Runtime Client contract', () => {
    const events: readonly RuntimeClientEvent[] = [
      {
        type: 'tool.queued',
        toolId: 'tool-read',
        toolName: 'read_file',
        presentation: 'exploration',
        arguments: { path: '/private/workspace/secret.ts' },
        summary: 'Queued.',
      },
      {
        type: 'tool.finished',
        toolId: 'tool-read',
        toolName: 'read_file',
        presentation: 'exploration',
        result: { ok: true, exitCode: 0, stdout: 'private', stderr: '' },
        summary: 'Completed.',
      },
      {
        type: 'tool.queued',
        toolId: 'tool-search',
        toolName: 'search_content',
        presentation: 'exploration',
        arguments: { query: '[redacted]' },
        summary: 'Queued.',
      },
      {
        type: 'tool.finished',
        toolId: 'tool-search',
        toolName: 'search_content',
        presentation: 'exploration',
        result: { ok: true, exitCode: 0, stdout: 'private', stderr: '' },
        summary: 'Completed.',
      },
    ];
    let state = createInitialState();
    for (const event of events)
      state = eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });

    const toolEntries = state.turns.flatMap((turn) =>
      turn.blocks.flatMap((block) =>
        block.kind === 'tool_card'
          ? [{ callId: block.callId, name: block.name, status: block.status }]
          : block.kind === 'tool_summary'
            ? block.tools.map(({ callId, name, status }) => ({ callId, name, status }))
            : [],
      ),
    );
    expect(toolEntries).toEqual([
      { callId: 'tool-read', name: 'read_file', status: 'done' },
      { callId: 'tool-search', name: 'search_content', status: 'done' },
    ]);
    expect(JSON.stringify(toolEntries)).not.toContain('/private/workspace');
    expect(JSON.stringify(toolEntries)).not.toContain('super-secret');
  });

  test('aggregates a proven read-only Shell command into the owning Thought', () => {
    const events: readonly RuntimeClientEvent[] = [
      { type: 'model.requested', requestId: 'request-explore' },
      {
        type: 'reasoning.activity',
        requestId: 'request-explore',
        state: 'completed',
        segmentId: 'reasoning-explore',
        text: 'Inspecting the project.',
      },
      {
        type: 'model.responded',
        requestId: 'request-explore',
        messageId: 'message-explore',
        durationMs: 1_000,
        toolCallCount: 3,
      },
      ...(['read-a', 'read-b'] as const).flatMap((toolId, index): RuntimeClientEvent[] => [
        {
          type: 'tool.queued',
          toolId,
          toolName: 'read_file',
          presentation: 'exploration',
          presentationGroupId: 'message-explore',
          arguments: { path: `file-${index}.ts` },
          summary: 'Queued.',
        },
        { type: 'tool.started', toolId },
        {
          type: 'tool.finished',
          toolId,
          toolName: 'read_file',
          presentation: 'exploration',
          result: { ok: true, exitCode: 0, stdout: 'content', stderr: '' },
          summary: 'Completed.',
        },
      ]),
      {
        type: 'tool.queued',
        toolId: 'shell-read',
        toolName: 'shell_execute',
        presentation: 'exploration',
        presentationGroupId: 'message-explore',
        arguments: { command: 'ls -1 && echo done' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'shell-read' },
      {
        type: 'tool.finished',
        toolId: 'shell-read',
        toolName: 'shell_execute',
        presentation: 'standalone',
        result: { ok: true, exitCode: 0, stdout: 'src\ndone', stderr: '' },
        summary: 'Completed.',
      },
    ];
    let state = createInitialState();
    for (const event of events)
      state = eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });

    const blocks = state.turns.flatMap((turn) => turn.blocks);
    expect(blocks).toContainEqual(
      expect.objectContaining({
        kind: 'tool_summary',
        hasThought: true,
        hasThinking: true,
        modelMs: 1_000,
        summaryLine: 'read 2 files, ran 1 shell command',
        tools: [
          expect.objectContaining({ callId: 'read-a', status: 'done' }),
          expect.objectContaining({ callId: 'read-b', status: 'done' }),
          expect.objectContaining({ callId: 'shell-read', status: 'done' }),
        ],
      }),
    );
    expect(
      blocks.some((block) => block.kind === 'tool_card' && block.callId === 'shell-read'),
    ).toBe(false);
  });

  test('keeps terminal exploration and the following model reasoning in one Thought', () => {
    const events: readonly RuntimeClientEvent[] = [
      { type: 'model.requested', requestId: 'request-tools' },
      {
        type: 'model.responded',
        requestId: 'request-tools',
        messageId: 'message-tools',
        durationMs: 2_000,
        toolCallCount: 3,
      },
      ...(['read-a', 'read-b'] as const).flatMap((toolId, index): RuntimeClientEvent[] => [
        {
          type: 'tool.queued',
          toolId,
          toolName: 'read_file',
          presentation: 'exploration',
          presentationGroupId: 'message-tools',
          arguments: { path: `file-${index}.ts` },
          summary: 'Queued.',
        },
        { type: 'tool.started', toolId },
        {
          type: 'tool.finished',
          toolId,
          toolName: 'read_file',
          presentation: 'exploration',
          result: { ok: true, exitCode: 0, stdout: 'content', stderr: '' },
          summary: 'Completed.',
        },
      ]),
      {
        type: 'tool.queued',
        toolId: 'shell-read',
        toolName: 'shell_execute',
        presentation: 'exploration',
        presentationGroupId: 'message-tools',
        arguments: { command: 'ls -1' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'shell-read' },
      {
        type: 'tool.finished',
        toolId: 'shell-read',
        toolName: 'shell_execute',
        presentation: 'standalone',
        result: { ok: true, exitCode: 0, stdout: 'src', stderr: '' },
        summary: 'Completed.',
      },
      { type: 'model.requested', requestId: 'request-reasoning' },
      {
        type: 'reasoning.activity',
        requestId: 'request-reasoning',
        state: 'completed',
        segmentId: 'reasoning-after-tools',
        text: 'Summarizing the inspected project.',
      },
      {
        type: 'model.text_delta',
        requestId: 'request-reasoning',
        text: 'Project overview.',
      },
      {
        type: 'model.responded',
        requestId: 'request-reasoning',
        messageId: 'message-reasoning',
        durationMs: 12_000,
        toolCallCount: 0,
        summary: 'Project overview.',
      },
    ];
    const state = events.reduce(
      (current, event) => eventReducer(current, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
      createInitialState(),
    );
    const summaries = state.turns
      .flatMap((turn) => turn.blocks)
      .filter((block) => block.kind === 'tool_summary');

    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toEqual(
      expect.objectContaining({
        active: false,
        hasThinking: true,
        modelMs: 12_000,
        summaryLine: 'read 2 files, ran 1 shell command',
        timeline: expect.arrayContaining([
          expect.objectContaining({
            kind: 'thinking',
            text: 'Summarizing the inspected project.',
          }),
        ]),
      }),
    );
    const answer = state.turns
      .flatMap((turn) => turn.blocks)
      .find((block) => block.kind === 'text' && block.content === 'Project overview.');
    expect(answer).toBeDefined();
    expect(answer?.kind === 'text' ? answer.thoughtContent : undefined).toBeUndefined();
    expect(answer?.kind === 'text' ? answer.thoughtElapsedMs : undefined).toBeUndefined();
  });

  test('merges adjacent terminal file searches while retaining bounded local arguments', () => {
    const events: readonly RuntimeClientEvent[] = [
      {
        type: 'tool.queued',
        toolId: 'search-first',
        toolName: 'search_files',
        presentation: 'exploration',
        arguments: { pattern: 'private-first-pattern', path: '/private/workspace' },
        summary: 'Queued.',
      },
      {
        type: 'tool.finished',
        toolId: 'search-first',
        toolName: 'search_files',
        presentation: 'exploration',
        result: { ok: true, exitCode: 0, stdout: 'private', stderr: '' },
        summary: 'Completed.',
      },
      {
        type: 'tool.queued',
        toolId: 'search-second',
        toolName: 'search_files',
        presentation: 'exploration',
        arguments: { pattern: 'private-second-pattern', path: '/private/workspace' },
        summary: 'Queued.',
      },
      {
        type: 'tool.finished',
        toolId: 'search-second',
        toolName: 'search_files',
        presentation: 'exploration',
        result: { ok: true, exitCode: 0, stdout: 'private', stderr: '' },
        summary: 'Completed.',
      },
    ];
    let state = createInitialState();
    for (const event of events)
      state = eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });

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
        summaryLine: 'searched 2 file patterns',
        tools: [
          expect.objectContaining({
            callId: 'search-first',
            name: 'search_files',
            args: { pattern: 'private-first-pattern', path: '/private/workspace' },
          }),
          expect.objectContaining({
            callId: 'search-second',
            name: 'search_files',
            args: { pattern: 'private-second-pattern', path: '/private/workspace' },
          }),
        ],
      }),
    );
  });

  test('keeps queued exploration hidden, then merges parallel starts and terminal events by call id', () => {
    const queue = (toolCallId: string, name: string, args: Record<string, unknown>) =>
      ({
        type: 'tool.queued',
        toolId: toolCallId,
        toolName: name as Extract<RuntimeClientEvent, { type: 'tool.queued' }>['toolName'],
        presentation: 'exploration',
        arguments: args,
        summary: 'Queued.',
      }) satisfies RuntimeClientEvent;
    const started = (toolCallId: string) =>
      ({ type: 'tool.started', toolId: toolCallId }) satisfies RuntimeClientEvent;
    const finished = (toolCallId: string, name: string) =>
      ({
        type: 'tool.finished',
        toolId: toolCallId,
        toolName: name as Extract<RuntimeClientEvent, { type: 'tool.finished' }>['toolName'],
        presentation: 'exploration',
        result: { ok: true, exitCode: 0, stdout: 'private', stderr: '' },
        summary: 'Completed.',
      }) satisfies RuntimeClientEvent;

    let state = createInitialState();
    for (const [toolCallId, name, args] of [
      ['read-1', 'read_file', { path: '/private/one.ts' }],
      ['find-1', 'search_files', { pattern: 'private-first-pattern' }],
      ['read-2', 'read_file', { path: '/private/two.ts' }],
      ['find-2', 'search_files', { pattern: 'private-second-pattern' }],
      ['read-3', 'read_file', { path: '/private/three.ts' }],
    ] as const) {
      state = eventReducer(state, {
        type: 'ACCEPT_PRESENTATION_ENVELOPE',
        event: queue(toolCallId, name, args),
      });
    }

    expect(state.turns.flatMap((turn) => turn.blocks)).toHaveLength(0);
    expect(Object.keys(state.pendingToolCalls)).toHaveLength(5);

    for (const [toolCallId, name] of [
      ['read-2', 'read_file'],
      ['find-1', 'search_files'],
      ['read-1', 'read_file'],
      ['read-3', 'read_file'],
      ['find-2', 'search_files'],
    ] as const) {
      state = eventReducer(state, {
        type: 'ACCEPT_PRESENTATION_ENVELOPE',
        event: started(toolCallId),
      });
      state = eventReducer(state, {
        type: 'ACCEPT_PRESENTATION_ENVELOPE',
        event: finished(toolCallId, name),
      });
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
        summaryLine: 'read 3 files, searched 2 file patterns',
        tools: expect.arrayContaining([
          expect.objectContaining({
            callId: 'read-1',
            args: { path: '/private/one.ts' },
            status: 'done',
          }),
          expect.objectContaining({
            callId: 'read-2',
            args: { path: '/private/two.ts' },
            status: 'done',
          }),
          expect.objectContaining({
            callId: 'read-3',
            args: { path: '/private/three.ts' },
            status: 'done',
          }),
          expect.objectContaining({
            callId: 'find-1',
            args: { pattern: 'private-first-pattern' },
            status: 'done',
          }),
          expect.objectContaining({
            callId: 'find-2',
            args: { pattern: 'private-second-pattern' },
            status: 'done',
          }),
        ]),
      }),
    );
    expect(summaries[0]?.result).toBeUndefined();
    expect(
      state.turns.flatMap((turn) => turn.blocks).some((block) => block.kind === 'tool_card'),
    ).toBe(false);
  });

  test('keeps task and subagent tool lifecycles out of generic tool presentation', () => {
    let state = createInitialState();
    for (const event of [
      {
        type: 'tool.queued' as const,
        toolId: 'task-parent',
        toolName: 'task' as const,
        presentation: 'hidden' as const,
        arguments: {},
        summary: 'Queued.',
      },
      { type: 'tool.started' as const, toolId: 'task-parent', summary: 'Running tool.' },
      {
        type: 'tool.finished' as const,
        toolId: 'task-parent',
        toolName: 'task' as const,
        presentation: 'hidden' as const,
        result: { ok: true, exitCode: 0, stdout: '', stderr: '' },
        summary: 'Completed.',
      },
      {
        type: 'tool.queued' as const,
        toolId: 'subagent-tool:child-read',
        toolName: 'read_file' as const,
        presentation: 'hidden' as const,
        arguments: {},
        summary: 'Queued.',
      },
      {
        type: 'tool.started' as const,
        toolId: 'subagent-tool:child-read',
        summary: 'Running tool.',
      },
    ]) {
      state = eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    }

    expect(state.turns.flatMap((turn) => turn.blocks)).toEqual([]);
    expect(state.pendingToolCalls).toEqual({});
  });

  test('does not invent a generic card for an unpaired started/cancelled lifecycle', () => {
    let state = eventReducer(createInitialState(), {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: { type: 'tool.started', toolId: 'missing-queued', summary: 'Running tool.' },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'tool.cancelled',
        toolId: 'missing-queued',
        presentation: 'standalone',
        summary: 'Cancelled.',
      },
    });

    expect(state.turns.flatMap((turn) => turn.blocks)).toEqual([]);
  });

  test('deduplicates a late cumulative text delta after its durable model terminal', () => {
    let state = eventReducer(createInitialState(), {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: { type: 'model.requested', requestId: 'request-late-delta' },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'model.responded',
        requestId: 'request-late-delta',
        messageId: 'message-late-delta',
        toolCallCount: 0,
        summary: 'One final answer.',
      },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'model.text_delta',
        requestId: 'request-late-delta',
        text: 'One final answer.',
      },
    });

    expect(
      state.turns
        .flatMap((turn) => turn.blocks)
        .filter((block) => block.kind === 'text' && block.content === 'One final answer.'),
    ).toHaveLength(1);
  });

  test('detaches a pending final caption once when a run terminal wins delivery order', () => {
    let state = eventReducer(
      { ...createInitialState(), runtimeAuthority: runtimeAuthority('run-terminal-race') },
      {
        type: 'ACCEPT_PRESENTATION_ENVELOPE',
        event: { type: 'model.requested', requestId: 'request-terminal-race' },
      },
    );
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'reasoning.activity',
        requestId: 'request-terminal-race',
        state: 'completed',
        segmentId: 'reasoning-terminal-race',
        text: 'Finishing the response.',
      },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'model.text_delta',
        requestId: 'request-terminal-race',
        text: 'One raced final answer.',
      },
    });
    state = eventReducer(state, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'run.terminal',
        runId: 'run-terminal-race',
        status: 'completed',
        summary: 'One raced final answer.',
      },
    });

    expect(
      state.turns
        .flatMap((turn) => turn.blocks)
        .filter((block) => block.kind === 'text' && block.content === 'One raced final answer.'),
    ).toHaveLength(1);
    expect(
      state.turns
        .flatMap((turn) => turn.blocks)
        .some((block) => block.kind === 'tool_summary' && block.pendingCaption !== undefined),
    ).toBe(false);
  });

  test('binds text-first reasoning and model terminal facts to one answer block', () => {
    const requestId = 'request-text-first';
    const answer = '你好！我是 Kite，可以帮你处理编码任务。';
    let state: TuiState = {
      ...createInitialState(),
      runtimeAuthority: runtimeAuthority('run-text-first'),
    };
    for (const event of [
      { type: 'model.requested', requestId },
      { type: 'model.text_delta', requestId, text: answer },
      {
        type: 'reasoning.activity',
        requestId,
        state: 'completed',
        segmentId: 'reasoning-text-first',
        text: 'Preparing the greeting.',
      },
      {
        type: 'model.responded',
        requestId,
        messageId: 'message-text-first',
        durationMs: 2_000,
        toolCallCount: 0,
        summary: answer,
      },
      {
        type: 'run.terminal',
        runId: 'run-text-first',
        status: 'completed',
        summary: answer,
      },
    ] satisfies RuntimeClientEvent[]) {
      state = eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    }

    const blocks = state.turns.flatMap((turn) => turn.blocks);
    expect(blocks.filter((block) => block.kind === 'text' && block.content === answer)).toEqual([
      expect.objectContaining({
        kind: 'text',
        modelRequestId: requestId,
        streaming: false,
        thoughtElapsedMs: 2_000,
        thoughtContent: 'Preparing the greeting.',
      }),
    ]);
    expect(blocks.some((block) => block.kind === 'tool_summary')).toBe(false);
  });

  test('keeps the sealed answer immutable when model and reasoning packets arrive after run terminal', () => {
    const requestId = 'request-terminal-first';
    const answer = 'One terminal-first answer.';
    let state: TuiState = {
      ...createInitialState(),
      runtimeAuthority: runtimeAuthority('run-terminal-first'),
    };
    for (const event of [
      { type: 'model.requested', requestId },
      { type: 'model.text_delta', requestId, text: answer },
      {
        type: 'run.terminal',
        runId: 'run-terminal-first',
        status: 'completed',
        summary: answer,
      },
      {
        type: 'reasoning.activity',
        requestId,
        state: 'completed',
        segmentId: 'reasoning-terminal-first',
        text: 'Late but correlated reasoning.',
      },
      {
        type: 'model.responded',
        requestId,
        messageId: 'message-terminal-first',
        durationMs: 1_400,
        toolCallCount: 0,
        summary: answer,
      },
    ] satisfies RuntimeClientEvent[]) {
      state = eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    }

    const blocks = state.turns.flatMap((turn) => turn.blocks);
    expect(blocks.filter((block) => block.kind === 'text' && block.content === answer)).toEqual([
      expect.objectContaining({
        kind: 'text',
        modelRequestId: requestId,
        presentationState: 'sealed',
      }),
    ]);
    expect(blocks[0]).not.toHaveProperty('thoughtContent');
    expect(blocks.some((block) => block.kind === 'tool_summary')).toBe(false);
  });

  test('keeps a sealed answer unchanged when reasoning arrives after a later notice block', () => {
    const requestId = 'request-reasoning-after-notice';
    const answer = 'The original answer.';
    let state: TuiState = {
      ...createInitialState(),
      runtimeAuthority: runtimeAuthority('run-reasoning-last'),
    };
    for (const event of [
      { type: 'model.requested', requestId },
      { type: 'model.text_delta', requestId, text: answer },
      {
        type: 'model.responded',
        requestId,
        messageId: 'message-reasoning-after-notice',
        durationMs: 800,
        toolCallCount: 0,
        summary: answer,
      },
      {
        type: 'session.notice',
        code: 'reconnected',
        message: 'Runtime reconnected.',
      },
      {
        type: 'reasoning.activity',
        requestId,
        state: 'completed',
        segmentId: 'reasoning-after-notice',
        text: 'Late correlated reasoning.',
      },
    ] satisfies RuntimeClientEvent[]) {
      state = eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    }

    const blocks = state.turns.flatMap((turn) => turn.blocks);
    expect(blocks).toEqual([
      expect.objectContaining({
        kind: 'text',
        content: answer,
        modelRequestId: requestId,
        presentationState: 'sealed',
      }),
      expect.objectContaining({ kind: 'text', content: 'Runtime reconnected.' }),
    ]);
    expect(blocks[0]).not.toHaveProperty('thoughtContent');
    expect(blocks.some((block) => block.kind === 'tool_summary')).toBe(false);
  });

  test('keeps one live pure Thought until an incomplete answer reaches its terminal', () => {
    const requestId = 'request-reasoning-last';
    const answer = 'One reasoning-last answer.';
    const trailingReasoning = 'Inspecting the curl result before answering.';
    let state: TuiState = {
      ...createInitialState(),
      runtimeAuthority: runtimeAuthority('run-reasoning-last'),
    };
    const dispatch = (event: RuntimeClientEvent) => {
      state = eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    };

    for (const event of [
      { type: 'model.requested', requestId },
      {
        type: 'reasoning.activity',
        requestId,
        state: 'streaming',
        segmentId: 'reasoning-last',
        text: 'Inspecting the curl result',
      },
      { type: 'model.text_delta', requestId, text: answer },
    ] satisfies RuntimeClientEvent[]) {
      dispatch(event);
    }

    expect(state.turns.flatMap((turn) => turn.blocks)).toEqual([
      expect.objectContaining({ kind: 'tool_summary', active: true, tools: [] }),
    ]);

    for (const event of [
      {
        type: 'reasoning.activity',
        requestId,
        state: 'streaming',
        segmentId: 'reasoning-last',
        text: trailingReasoning,
      },
      {
        type: 'reasoning.activity',
        requestId,
        state: 'completed',
        segmentId: 'reasoning-last',
        text: trailingReasoning,
      },
    ] satisfies RuntimeClientEvent[]) {
      dispatch(event);
    }

    // The incomplete answer is still hidden, but the single status-only
    // Thought remains live. Its provider reasoning is never message text.
    expect(state.turns.flatMap((turn) => turn.blocks)).toEqual([
      expect.objectContaining({ kind: 'tool_summary', active: true, tools: [] }),
    ]);
    expect(state.turns.flatMap((turn) => turn.blocks)).not.toContainEqual(
      expect.objectContaining({ kind: 'text', content: trailingReasoning }),
    );

    for (const event of [
      {
        type: 'model.responded',
        requestId,
        messageId: 'message-reasoning-last',
        durationMs: 7_323,
        toolCallCount: 0,
        summary: answer,
      },
      {
        type: 'run.terminal',
        runId: 'run-reasoning-last',
        status: 'completed',
        summary: answer,
      },
    ] satisfies RuntimeClientEvent[]) {
      dispatch(event);
    }

    const blocks = state.turns.flatMap((turn) => turn.blocks);
    expect(blocks.filter((block) => block.kind === 'text' && block.content === answer)).toEqual([
      expect.objectContaining({
        kind: 'text',
        thoughtElapsedMs: 7_323,
        thoughtContent: trailingReasoning,
      }),
    ]);
    expect(blocks.some((block) => block.kind === 'tool_summary')).toBe(false);
    expect(
      blocks.filter((block) => block.kind === 'text' && block.content === answer),
    ).toHaveLength(1);
  });

  test('commits cumulative model text as immutable paragraph components', () => {
    const requestId = 'request-component-commit';
    let state = createInitialState();
    const dispatch = (event: RuntimeClientEvent) => {
      state = eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    };

    dispatch({ type: 'model.requested', requestId });
    dispatch({ type: 'model.text_delta', requestId, text: 'First paragraph' });
    expect(state.turns.flatMap((turn) => turn.blocks)).toHaveLength(0);

    dispatch({
      type: 'model.text_delta',
      requestId,
      text: 'First paragraph\n\nS',
    });
    let textBlocks = state.turns
      .flatMap((turn) => turn.blocks)
      .filter((block) => block.kind === 'text');
    expect(textBlocks).toEqual([
      expect.objectContaining({
        content: 'First paragraph\n\n',
        streaming: false,
        modelRequestId: requestId,
      }),
    ]);
    const committedFirst = textBlocks[0];

    dispatch({
      type: 'model.text_delta',
      requestId,
      text: 'First paragraph\n\nSecond paragraph\n\nT',
    });
    textBlocks = state.turns
      .flatMap((turn) => turn.blocks)
      .filter((block) => block.kind === 'text');
    expect(textBlocks).toHaveLength(2);
    expect(textBlocks[0]).toBe(committedFirst);
    expect(textBlocks.map((block) => block.content)).toEqual([
      'First paragraph\n\n',
      'Second paragraph\n\n',
    ]);

    dispatch({
      type: 'model.responded',
      requestId,
      messageId: 'message-component-commit',
      toolCallCount: 0,
      summary: 'First paragraph\n\nSecond paragraph\n\nTail.',
    });
    textBlocks = state.turns
      .flatMap((turn) => turn.blocks)
      .filter((block) => block.kind === 'text');
    expect(textBlocks.map((block) => block.content)).toEqual([
      'First paragraph\n\n',
      'Second paragraph\n\n',
      'Tail.',
    ]);
    expect(textBlocks.every((block) => block.streaming !== true)).toBe(true);
  });

  test('commits a buffered ordinary paragraph when terminal summary is omitted', () => {
    const requestId = 'request-terminal-without-summary';
    let state = createInitialState();
    const dispatch = (event: RuntimeClientEvent) => {
      state = eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    };

    dispatch({ type: 'model.requested', requestId });
    dispatch({ type: 'model.text_delta', requestId, text: 'Queued turn completed.' });
    expect(state.turns.flatMap((turn) => turn.blocks)).toHaveLength(0);

    dispatch({
      type: 'model.responded',
      requestId,
      messageId: 'message-terminal-without-summary',
      toolCallCount: 0,
    });

    expect(state.turns.flatMap((turn) => turn.blocks)).toEqual([
      expect.objectContaining({
        kind: 'text',
        content: 'Queued turn completed.',
        streaming: false,
        modelRequestId: requestId,
      }),
    ]);
    expect(state.currentModelTextSource).toBeUndefined();
  });

  test('keeps one mutable structural component and commits it only when closed', () => {
    const requestId = 'request-structural-commit';
    let state = createInitialState();
    const dispatch = (event: RuntimeClientEvent) => {
      state = eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    };

    dispatch({ type: 'model.requested', requestId });
    dispatch({
      type: 'model.text_delta',
      requestId,
      text: '```ts\nconst complete = true;\nconst unfinished',
    });
    let textBlocks = state.turns
      .flatMap((turn) => turn.blocks)
      .filter((block) => block.kind === 'text');
    expect(textBlocks).toEqual([
      expect.objectContaining({
        content: '```ts\nconst complete = true;\n',
        streaming: true,
        streamingComponent: 'code',
        streamingSource: '```ts\nconst complete = true;\nconst unfinished',
      }),
    ]);

    dispatch({
      type: 'model.text_delta',
      requestId,
      text: '```ts\nconst complete = true;\nconst unfinished = false;\n```',
    });
    textBlocks = state.turns
      .flatMap((turn) => turn.blocks)
      .filter((block) => block.kind === 'text');
    expect(textBlocks).toEqual([
      expect.objectContaining({
        content: '```ts\nconst complete = true;\nconst unfinished = false;\n```',
        streaming: false,
      }),
    ]);
    expect(textBlocks[0]?.streamingComponent).toBeUndefined();
    expect(textBlocks[0]?.streamingSource).toBeUndefined();
  });

  test('keeps a structural answer classification-pending until the model terminal', () => {
    const requestId = 'request-visible-code-freezes-thought';
    let state = createInitialState();
    const dispatch = (event: RuntimeClientEvent) => {
      state = eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event });
    };

    dispatch({ type: 'model.requested', requestId });
    dispatch({
      type: 'reasoning.activity',
      requestId,
      state: 'completed',
      segmentId: 'visible-code-reasoning',
      text: 'Preparing the example.',
    });
    dispatch({
      type: 'model.text_delta',
      requestId,
      text: '```ts\nconst visible = true;\nconst pending',
    });

    const visibleSummary = state.turns
      .flatMap((turn) => turn.blocks)
      .find((block) => block.kind === 'tool_summary');
    expect(visibleSummary).toEqual(
      expect.objectContaining({ active: true, modelRequestId: requestId }),
    );
    expect(
      state.turns
        .flatMap((turn) => turn.blocks)
        .some((block) => block.kind === 'text' && block.modelRequestId === requestId),
    ).toBe(false);

    dispatch({
      type: 'model.responded',
      requestId,
      messageId: 'message-visible-code-freezes-thought',
      durationMs: 8_000,
      toolCallCount: 0,
      summary: '```ts\nconst visible = true;\nconst pending = false;\n```',
    });

    const answer = state.turns
      .flatMap((turn) => turn.blocks)
      .find((block) => block.kind === 'text');
    expect(answer).toEqual(expect.objectContaining({ thoughtElapsedMs: 8_000 }));
    expect(state.turns.flatMap((turn) => turn.blocks)).not.toContainEqual(
      expect.objectContaining({ kind: 'tool_summary' }),
    );
  });

  test('keeps complete final-response components mutable until the model terminal', () => {
    const events = [
      { type: 'model.requested', requestId: 'freeze-tools-request' },
      {
        type: 'model.responded',
        requestId: 'freeze-tools-request',
        messageId: 'freeze-tools-message',
        durationMs: 4_000,
        toolCallCount: 1,
      },
      {
        type: 'tool.queued',
        toolId: 'freeze-read',
        toolName: 'read_file',
        presentation: 'exploration',
        presentationGroupId: 'freeze-tools-message',
        arguments: { path: 'README.md' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'freeze-read' },
      {
        type: 'tool.finished',
        toolId: 'freeze-read',
        toolName: 'read_file',
        presentation: 'exploration',
        result: { ok: true, exitCode: 0, stdout: 'done', stderr: '' },
        summary: 'Completed.',
      },
      { type: 'model.requested', requestId: 'freeze-answer-request' },
      {
        type: 'reasoning.activity',
        requestId: 'freeze-answer-request',
        state: 'completed',
        segmentId: 'freeze-answer-reasoning',
        text: 'Preparing the answer.',
      },
      {
        type: 'model.text_delta',
        requestId: 'freeze-answer-request',
        text: 'Visible answer paragraph.\n\nTail',
      },
    ] satisfies RuntimeClientEvent[];
    const visible = events.reduce<TuiState>(
      (state, event) => eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
      {
        ...createInitialState(),
        runtimeAuthority: runtimeAuthority('freeze-answer-run'),
      },
    );
    const visibleSummary = visible.turns
      .flatMap((turn) => turn.blocks)
      .find((block) => block.kind === 'tool_summary');
    expect(visibleSummary).toEqual(
      expect.objectContaining({
        active: true,
        modelRequestId: 'freeze-answer-request',
      }),
    );
    expect(visibleSummary?.result).toBeUndefined();
    const visibleText = visible.turns
      .flatMap((turn) => turn.blocks)
      .filter((block) => block.kind === 'text');
    expect(visibleText).toEqual([]);
    expect(visible.turns.flatMap((turn) => turn.blocks)).not.toContainEqual(
      expect.objectContaining({ kind: 'text', content: expect.stringContaining('Tail') }),
    );

    const terminal = eventReducer(visible, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'model.responded',
        requestId: 'freeze-answer-request',
        messageId: 'freeze-answer-message',
        durationMs: 15_000,
        toolCallCount: 0,
        summary: 'Visible answer paragraph.\n\nTail complete.',
      },
    });
    const terminalSummary = terminal.turns
      .flatMap((turn) => turn.blocks)
      .find((block) => block.kind === 'tool_summary');
    expect(terminalSummary).toEqual(expect.objectContaining({ result: 'done' }));
    expect(terminalSummary?.pendingCaption).toBeUndefined();
    const terminalText = terminal.turns
      .flatMap((turn) => turn.blocks)
      .filter((block): block is Extract<OutputBlock, { kind: 'text' }> => block.kind === 'text');
    expect(terminalText.map((block) => block.content).join('')).toBe(
      'Visible answer paragraph.\n\nTail complete.',
    );

    const completed = eventReducer(terminal, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'run.terminal',
        runId: 'freeze-answer-run',
        status: 'completed',
        summary: 'Visible answer paragraph.\n\nTail complete.',
        outcome: {
          status: 'completed',
          reasonCode: 'completed',
          safeRetry: false,
          recoveryEntry: 'none',
        },
      },
    });
    const completedText = completed.turns
      .flatMap((turn) => turn.blocks)
      .filter((block): block is Extract<OutputBlock, { kind: 'text' }> => block.kind === 'text');
    expect(completedText.map((block) => block.content).join('')).toBe(
      'Visible answer paragraph.\n\nTail complete.',
    );
  });

  test('removes classification-pending progress and continues one tool-bearing Thought', () => {
    const events = [
      { type: 'model.requested', requestId: 'rollback-tools-request' },
      {
        type: 'model.responded',
        requestId: 'rollback-tools-request',
        messageId: 'rollback-tools-message',
        durationMs: 4_000,
        toolCallCount: 1,
      },
      {
        type: 'tool.queued',
        toolId: 'rollback-read',
        toolName: 'read_file',
        presentation: 'exploration',
        presentationGroupId: 'rollback-tools-message',
        arguments: { path: 'README.md' },
        summary: 'Queued.',
      },
      { type: 'tool.started', toolId: 'rollback-read' },
      {
        type: 'tool.finished',
        toolId: 'rollback-read',
        toolName: 'read_file',
        presentation: 'exploration',
        result: { ok: true, exitCode: 0, stdout: 'done', stderr: '' },
        summary: 'Completed.',
      },
      { type: 'model.requested', requestId: 'rollback-narration-request' },
      {
        type: 'reasoning.activity',
        requestId: 'rollback-narration-request',
        state: 'completed',
        segmentId: 'rollback-narration-reasoning',
        text: 'Choosing another file.',
      },
      {
        type: 'model.text_delta',
        requestId: 'rollback-narration-request',
        text: 'I will inspect one more file.\n\nNext step',
      },
    ] satisfies RuntimeClientEvent[];
    const pending = events.reduce(
      (state, event) => eventReducer(state, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
      createInitialState(),
    );
    const pendingSummary = pending.turns
      .flatMap((turn) => turn.blocks)
      .find((block) => block.kind === 'tool_summary');
    expect(pendingSummary).toEqual(
      expect.objectContaining({
        active: true,
        modelRequestId: 'rollback-narration-request',
      }),
    );
    const pendingText = pending.turns
      .flatMap((turn) => turn.blocks)
      .filter((block) => block.kind === 'text');
    expect(pendingText).toEqual([]);

    let toolBearing = eventReducer(pending, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'model.responded',
        requestId: 'rollback-narration-request',
        messageId: 'rollback-narration-message',
        durationMs: 7_000,
        toolCallCount: 1,
        summary: 'I will inspect one more file.\n\nNext step',
      },
    });
    toolBearing = eventReducer(toolBearing, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: {
        type: 'tool.queued',
        toolId: 'rollback-search',
        toolName: 'search_files',
        presentation: 'exploration',
        presentationGroupId: 'rollback-narration-message',
        arguments: { pattern: 'package.json' },
        summary: 'Queued.',
      },
    });
    toolBearing = eventReducer(toolBearing, {
      type: 'ACCEPT_PRESENTATION_ENVELOPE',
      event: { type: 'tool.started', toolId: 'rollback-search' },
    });
    const blocks = toolBearing.turns.flatMap((turn) => turn.blocks);
    const summaries = blocks.filter((block) => block.kind === 'tool_summary');
    // A new model presentation group can continue the same live exploration
    // Thought after the preceding group's tools have all reached terminal.
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toEqual(
      expect.objectContaining({
        id: pendingSummary?.id,
        active: true,
        presentationGroupId: 'rollback-narration-message',
        tools: [
          expect.objectContaining({ callId: 'rollback-read', status: 'done' }),
          expect.objectContaining({ callId: 'rollback-search', status: 'running' }),
        ],
      }),
    );
    // A tool-bearing response is progress metadata, not a standalone answer.
    expect(blocks.filter((block) => block.kind === 'text')).toEqual([]);
    expect(blocks.map((block) => block.kind)).toEqual(['tool_summary']);
  });
}
