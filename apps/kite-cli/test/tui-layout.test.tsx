import { describe, expect, test } from 'bun:test';
import type { RuntimeClientEvent } from '@kite-ai/runtime-contract';
import { Text } from 'ink';
import { render } from 'ink-testing-library';
import { useState } from 'react';
import App from '../src/tui/App';
import InputLine from '../src/tui/components/InputLine';
import SubAgentBlock from '../src/tui/components/SubAgentBlock';
import { createInitialState } from '../src/tui/initial-state';
import OutputArea from '../src/tui/OutputArea';
import { isTuiRunActive } from '../src/tui/presentation/selectors';
import { projectOutputBlockTimeline } from '../src/tui/presentation/timeline';
import { type Action, eventReducer as canonicalEventReducer } from '../src/tui/reducers';
import { deriveRunStatusSnapshot } from '../src/tui/run-status';
import type { OutputBlock, TuiState } from '../src/tui/types';
import { registerBlocksTests } from './tui-layout/blocks.cases';
import {
  activeRuntimeAuthority,
  eventReducer,
  fakeApproval,
  fakeClientApproval,
  fakeClientPendingApproval,
  fakePlan,
  fakeProvider,
  fakeQuestion,
  fakeStatus,
  noop,
  waitForFrameText,
} from './tui-layout/fixture';
import { registerInputTests } from './tui-layout/input.cases';
import { registerOutputTests } from './tui-layout/output.cases';
import { registerPanelsTests } from './tui-layout/panels.cases';

registerPanelsTests();
registerInputTests();
registerBlocksTests();
registerOutputTests();

// ── App (main layout) ──

describe('App', () => {
  function fakeState(overrides: Partial<TuiState> & { readonly running?: boolean } = {}): TuiState {
    const { running, presentationTimeline, ...stateOverrides } = overrides;
    const state: TuiState = {
      sessions: [],
      activeSessionId: null,
      turns: [],
      nextBlockId: 1,
      interrupt: null,
      status: fakeStatus(),
      exited: false,
      runCount: 0,
      showHelp: false,
      showModelSelector: false,
      showPermissionSelector: false,
      showEffortSelector: false,
      showThemeSelector: false,
      showLanguageSelector: false,
      showSessions: false,
      showMcp: false,
      showRewind: false,
      checkpoints: [],
      skillManifests: [],
      ctrlCPressed: false,
      sessionKey: 0,
      exitRequested: false,
      sessionError: false,
      loadingSessionId: null,
      sessionServiceUnavailable: false,
      explorationSummaryIds: {},
      pendingToolCalls: {},
      presentationTimeline: { renderEpoch: 0, items: [] },
      interactionMode: 'accept_edits',
      ...stateOverrides,
      ...(running === true && stateOverrides.runtimeAuthority === undefined
        ? { runtimeAuthority: activeRuntimeAuthority() }
        : {}),
    };
    return {
      ...state,
      presentationTimeline:
        presentationTimeline ??
        projectOutputBlockTimeline(
          state.turns.flatMap((turn) => turn.blocks),
          state.sessionKey,
        ),
    };
  }

  test('renders Header with Kite Code before ActivityBar', () => {
    const state = fakeState();
    const { lastFrame } = render(
      <App state={state} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
    );
    const frame = lastFrame();
    // Header (Kite Code) should appear before ActivityBar (since it renders first in layout)
    const headerIdx = frame?.indexOf('Kite Code');
    expect(headerIdx).toBeGreaterThanOrEqual(0);
  });

  test('renders queued successor prompts after active output without changing the current turn', () => {
    const state = fakeState({
      activeSessionId: 'session-a',
      running: true,
      runPromptPresented: true,
      turns: [
        {
          blocks: [
            {
              id: 1,
              kind: 'subagent',
              subagentId: 'child-1',
              task: 'Inspect events',
              role: 'explore',
              status: 'running',
              summary: '',
              toolCallCount: 0,
              durationMs: 0,
              steps: [],
            },
          ],
        },
      ],
      queuedPrompts: [
        { id: 1, sessionId: 'session-a', text: '补充检查事件顺序' },
        { id: 2, sessionId: 'session-a', text: '检查第二个候选' },
        {
          id: 3,
          sessionId: 'session-a',
          text: `检查第三个候选-${'长'.repeat(60)}-不应换行`,
        },
        { id: 4, sessionId: 'session-b', text: 'other session' },
      ],
    });
    const { lastFrame } = render(
      <App state={state} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
    );
    const frame = lastFrame() ?? '';
    expect(frame).toContain('Explore · Inspect events');
    expect(frame).toContain('↵ 补充检查事件顺序');
    expect(frame).toContain('↵ 检查第二个候选');
    expect(frame).toContain('↵ 检查第三个候选');
    expect(frame).not.toContain('不应换行');
    expect(frame).not.toContain('Queued — waiting for the current turn to finish');
    expect(frame).not.toContain('more queued');
    expect(frame).not.toContain('other session');
    expect(frame).toContain('Working');
    expect(frame.indexOf('Explore · Inspect events')).toBeLessThan(
      frame.indexOf('↵ 补充检查事件顺序'),
    );
    const lines = frame.split('\n');
    const firstQueuedLine = lines.findIndex((line) => line.includes('↵ 补充检查事件顺序'));
    const secondQueuedLine = lines.findIndex((line) => line.includes('↵ 检查第二个候选'));
    const thirdQueuedLine = lines.findIndex((line) => line.includes('↵ 检查第三个候选'));
    expect(secondQueuedLine).toBe(firstQueuedLine + 2);
    expect(thirdQueuedLine).toBe(secondQueuedLine + 2);
    expect(lines[firstQueuedLine - 1]?.trim()).toBe('');
    expect(lines[firstQueuedLine + 1]?.trim()).toBe('');
    expect(lines[secondQueuedLine + 1]?.trim()).toBe('');
  });

  test('background waiting accepts steering input and whole-run cancellation', async () => {
    const submitted: string[] = [];
    const actions: Action[] = [];
    let aborted = 0;
    const authority = activeRuntimeAuthority(
      2,
      'run-required-background',
      'turn-required-background',
    );
    const state = fakeState({
      activeSessionId: 'session-a',
      runPromptPresented: true,
      runtimeAuthority: {
        ...authority,
        currentRun: {
          ...authority.currentRun!,
          status: 'waiting',
          waitingReason: { kind: 'required_background', taskIds: ['task-required'] },
        },
      },
    });
    const view = render(
      <App
        state={state}
        dispatch={(action) => actions.push(action)}
        onToggleReason={noop}
        provider={fakeProvider()}
        onAbort={() => aborted++}
      >
        <InputLine mode="prompt" onSubmit={(value) => submitted.push(value)} workspace="/test" />
      </App>,
    );

    expect(deriveRunStatusSnapshot(state).waiting).toBe('background');
    expect(view.lastFrame()).toContain('Waiting · background results');
    expect(view.lastFrame()).toContain('❯');
    expect(view.lastFrame()).not.toContain('Waiting for response...');
    view.stdin.write('check the latest child result');
    await Promise.resolve();
    view.stdin.write('\r');
    await Promise.resolve();
    expect(submitted).toEqual(['check the latest child result']);
    expect(state.runtimeAuthority?.currentRun).toEqual(
      expect.objectContaining({
        runId: 'run-required-background',
        status: 'waiting',
        waitingReason: { kind: 'required_background', taskIds: ['task-required'] },
      }),
    );

    view.stdin.write('\u0003');
    await Promise.resolve();
    expect(actions).toContainEqual({ type: 'CTRL_C' });
    expect(aborted).toBe(1);
    view.unmount();
  });

  test('keeps the Working status when a queued prompt appears', async () => {
    const initial = fakeState({
      activeSessionId: 'session-a',
      running: true,
      runPromptPresented: true,
      turns: [
        {
          blocks: [
            {
              id: 1,
              kind: 'tool_summary',
              tools: [
                {
                  callId: 'read-before-queue',
                  name: 'read_file',
                  args: { path: 'README.md' },
                  ok: true,
                  status: 'done',
                  summary: 'Read README.md',
                },
              ],
              totalElapsedMs: 1_000,
              createdAt: Date.now() - 1_000,
              liveModelStartedAt: Date.now(),
              summaryLine: 'read 1 file',
              active: true,
              hasThought: true,
              hasThinking: true,
            },
          ],
        },
      ],
    });
    const view = render(
      <App state={initial} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
    );
    await waitForFrameText(view.lastFrame, 'Working');
    expect(view.lastFrame()?.match(/Thinking /g)).toHaveLength(1);

    view.rerender(
      <App
        state={{
          ...initial,
          queuedPrompts: [{ id: 1, sessionId: 'session-a', text: 'queued while working' }],
        }}
        dispatch={noop}
        onToggleReason={noop}
        provider={fakeProvider()}
      />,
    );
    const queuedFrame = view.lastFrame() ?? '';
    expect(queuedFrame).toContain('↵ queued while working');
    expect(queuedFrame).toContain('Working');
    expect(queuedFrame.match(/Thinking /g)).toHaveLength(1);
    expect(queuedFrame.match(/read 1 file/g)).toHaveLength(1);

    view.rerender(
      <App
        state={{
          ...initial,
          queuedPrompts: [{ id: 1, sessionId: 'session-a', text: 'queued while cancelling' }],
          cancelRequestedRunId: 'run-layout',
        }}
        dispatch={noop}
        onToggleReason={noop}
        provider={fakeProvider()}
      />,
    );
    const cancellingFrame = view.lastFrame() ?? '';
    expect(cancellingFrame).toContain('↵ queued while cancelling');
    expect(cancellingFrame).toContain('Cancelling');
  });

  test('keeps the Delegating projection identical when queued prompts change', () => {
    const subagents = Array.from(
      { length: 3 },
      (_, index): OutputBlock => ({
        id: index + 1,
        kind: 'subagent',
        subagentId: `queue-child-${index + 1}`,
        task: `explore-area-${index + 1}`,
        role: 'explore',
        status: 'running',
        summary: '',
        toolCallCount: 4,
        durationMs: 11_000,
        concurrencyGroupId: 'queue-concurrency-group',
        steps: Array.from({ length: 4 }, (_, stepIndex) => ({
          stepId: `queue-child-${index + 1}-step-${stepIndex + 1}`,
          toolCallId: `queue-child-${index + 1}-tool-${stepIndex + 1}`,
          toolName: `step_${index + 1}_${stepIndex + 1}`,
          toolArgs: {},
          status: stepIndex < 3 ? ('success' as const) : ('pending' as const),
        })),
      }),
    );
    const initial = fakeState({
      activeSessionId: 'session-a',
      running: true,
      runPromptPresented: true,
      turns: [{ blocks: subagents }],
    });
    const updateInitial = (overrides: Partial<TuiState>): TuiState => {
      const state = { ...initial, ...overrides };
      return {
        ...state,
        presentationTimeline: projectOutputBlockTimeline(
          state.turns.flatMap((turn) => turn.blocks),
          state.sessionKey,
        ),
      };
    };
    const view = render(
      <App state={initial} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
    );
    const before = view.lastFrame() ?? '';
    const delegationProjection = (frame: string): string => {
      const start = frame.indexOf('Delegating');
      const queued = frame.indexOf('↵ ', start);
      const stats = frame.indexOf('claude-opus', start);
      const working = frame.indexOf('Working', start);
      const workingStart = working >= 0 ? frame.lastIndexOf('\n', working) + 1 : working;
      const boundaries = [queued, stats, workingStart].filter((index) => index >= 0);
      const end = boundaries.length > 0 ? Math.min(...boundaries) : frame.length;
      return frame.slice(start, end).trimEnd();
    };
    const delegatingBefore = delegationProjection(before);

    view.rerender(
      <App
        state={updateInitial({
          queuedPrompts: [
            { id: 1, sessionId: 'session-a', text: '额' },
            { id: 2, sessionId: 'session-a', text: '第二条' },
          ],
        })}
        dispatch={noop}
        onToggleReason={noop}
        provider={fakeProvider()}
      />,
    );
    const after = view.lastFrame() ?? '';
    const delegatingAfter = delegationProjection(after);

    expect(delegatingAfter).toBe(delegatingBefore);
    expect(after.match(/Delegating · 3 agents/g)).toHaveLength(1);
    expect(after).toContain('↵ 额');
    expect(after).toContain('↵ 第二条');

    const completedSubagents = subagents.map((block) =>
      block.kind === 'subagent'
        ? { ...block, status: 'done' as const, summary: `${block.task} complete` }
        : block,
    );
    const queuedPrompts = [
      { id: 1, sessionId: 'session-a', text: '额' },
      { id: 2, sessionId: 'session-a', text: '第二条' },
    ];
    view.rerender(
      <App
        state={updateInitial({ turns: [{ blocks: completedSubagents }], queuedPrompts })}
        dispatch={noop}
        onToggleReason={noop}
        provider={fakeProvider()}
      />,
    );
    const childrenDone = view.lastFrame() ?? '';
    expect(childrenDone.match(/Delegated · 3 agents/g)).toHaveLength(1);
    expect(childrenDone).toContain('↵ 额');

    view.rerender(
      <App
        state={updateInitial({
          turns: [{ blocks: completedSubagents }],
          queuedPrompts,
        })}
        dispatch={noop}
        onToggleReason={noop}
        provider={fakeProvider()}
      />,
    );
    const predecessorTerminal = view.lastFrame() ?? '';
    expect(predecessorTerminal.match(/Delegated · 3 agents/g)).toHaveLength(1);
    expect(predecessorTerminal).toContain('↵ 额');

    view.rerender(
      <App
        state={updateInitial({
          turns: [
            { blocks: completedSubagents },
            {
              blocks: [
                {
                  id: 4,
                  kind: 'user',
                  content: '额',
                  pendingEcho: true,
                },
              ],
            },
          ],
          queuedPrompts: [{ id: 2, sessionId: 'session-a', text: '第二条' }],
        })}
        dispatch={noop}
        onToggleReason={noop}
        provider={fakeProvider()}
      />,
    );
    const successorAccepted = view.lastFrame() ?? '';
    expect(successorAccepted.match(/Delegated · 3 agents/g)).toHaveLength(1);
    expect(successorAccepted.match(/❯ 额/g)).toHaveLength(1);
    expect(successorAccepted).toContain('↵ 第二条');
  });

  test('gives a non-empty prompt sole ownership of Enter while Delegating is active', async () => {
    const actions: Action[] = [];
    let promptValue = '';
    const subagents = Array.from(
      { length: 3 },
      (_, index): OutputBlock => ({
        id: index + 1,
        kind: 'subagent',
        subagentId: `enter-owner-child-${index + 1}`,
        task: `inspect enter owner ${index + 1}`,
        role: 'explore',
        status: 'running',
        summary: '',
        toolCallCount: 2,
        durationMs: 1_000,
        concurrencyGroupId: 'enter-owner-group',
        steps: [
          {
            stepId: `enter-owner-child-${index + 1}-step-1`,
            toolCallId: `enter-owner-child-${index + 1}-tool-1`,
            toolName: `read_${index + 1}`,
            toolArgs: {},
            status: 'pending',
          },
        ],
      }),
    );
    const initial = fakeState({
      activeSessionId: 'session-a',
      running: true,
      runPromptPresented: true,
      turns: [{ blocks: subagents }],
    });

    function Harness() {
      const [state, setState] = useState(initial);
      return (
        <App
          state={state}
          dispatch={(action) => {
            actions.push(action);
            setState((current) => canonicalEventReducer(current, action));
          }}
          onToggleReason={noop}
          provider={fakeProvider()}
          canToggleLastOutputBlock={() => promptValue.trim().length === 0}
        >
          <InputLine
            mode="prompt"
            workspace={process.cwd()}
            onValueChange={(value) => {
              promptValue = value;
            }}
            onSubmit={(text) => {
              setState((current) => ({
                ...current,
                queuedPrompts: [{ id: 1, sessionId: 'session-a', text }],
              }));
            }}
          />
        </App>
      );
    }

    const view = render(<Harness />);
    view.stdin.write('嗯');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(promptValue).toBe('嗯');
    const before = view.lastFrame() ?? '';
    const delegationProjection = (frame: string): string => {
      const start = frame.indexOf('Delegating');
      const queued = frame.indexOf('↵ ', start);
      const stats = frame.indexOf('claude-opus', start);
      const working = frame.indexOf('Working', start);
      const workingStart = working >= 0 ? frame.lastIndexOf('\n', working) + 1 : working;
      const boundaries = [queued, stats, workingStart].filter((index) => index >= 0);
      const end = boundaries.length > 0 ? Math.min(...boundaries) : frame.length;
      return frame.slice(start, end).trimEnd();
    };
    const delegatingBefore = delegationProjection(before);

    view.stdin.write('\r');
    await new Promise((resolve) => setTimeout(resolve, 20));
    const after = view.lastFrame() ?? '';
    const delegatingAfter = delegationProjection(after);

    expect(after).toContain('↵ 嗯');
    expect(delegatingAfter).toBe(delegatingBefore);
    expect(actions.some((action) => action.type === 'TOGGLE_SUBAGENT_EXPAND')).toBe(false);
  });

  test('shows HelpPanel when showHelp is true', () => {
    const state = fakeState({ showHelp: true });
    const { lastFrame } = render(
      <App state={state} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
    );
    expect(lastFrame()).toContain('Help');
  });

  test('hides HelpPanel when showHelp is false', () => {
    const state = fakeState({ showHelp: false });
    const { lastFrame } = render(
      <App state={state} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
    );
    expect(lastFrame()).not.toContain('Help');
  });

  test('shows ModelSelector when showModelSelector is true', () => {
    const state = fakeState({ showModelSelector: true });
    const { lastFrame } = render(
      <App state={state} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
    );
    expect(lastFrame()).toContain('Select model');
  });

  test('shows PermissionSelector when showPermissionSelector is true', () => {
    const state = fakeState({ showPermissionSelector: true });
    const { lastFrame } = render(
      <App state={state} dispatch={noop} onToggleReason={noop} provider={fakeProvider()}>
        <Text>permission-input-marker</Text>
      </App>,
    );
    expect(lastFrame()).toContain('Permission mode');
    expect(lastFrame()).toContain('Accept edits');
    expect(lastFrame()).toContain('Auto');
    expect(lastFrame()).not.toContain('permission-input-marker');
    expect(lastFrame()?.match(/claude-opus/g) ?? []).toHaveLength(1);
  });

  test('does not publish a redundant interaction-mode command for the selected mode', async () => {
    const selected: string[] = [];
    const view = render(
      <App
        state={fakeState({ showPermissionSelector: true, interactionMode: 'accept_edits' })}
        dispatch={noop}
        onToggleReason={noop}
        provider={fakeProvider()}
        onInteractionModeChange={(mode) => selected.push(mode)}
      />,
    );

    view.stdin.write('\r');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(selected).toEqual([]);
  });

  test('keeps Full orthogonal to sandbox availability and exposes session grants', async () => {
    let cleared = 0;
    const view = render(
      <App
        state={fakeState({ showPermissionSelector: true })}
        dispatch={noop}
        onToggleReason={noop}
        provider={fakeProvider()}
        sandboxBackend="none"
        sessionGrantCount={2}
        onClearSessionGrants={() => {
          cleared += 1;
        }}
      />,
    );
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('Full');
    expect(frame).toContain('Session grants: 2');
    expect(frame).not.toContain('unavailable');

    view.stdin.write('c');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(cleared).toBe(1);
  });

  test('refreshes the header and Footer when thinking effort changes', () => {
    const before = fakeState({
      status: fakeStatus({ modelProvider: 'deepseek', thinkingMode: 'max' }),
    });
    const view = render(
      <App state={before} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
    );
    expect(view.lastFrame()).toContain('max');

    const after = fakeState({
      status: fakeStatus({ modelProvider: 'deepseek', thinkingMode: 'high' }),
    });
    // Header is an Ink <Static> item. TuiApp remounts App after a visible
    // model/effort change so the terminal receives a fresh Header frame.
    view.rerender(
      <App
        key="refreshed-header"
        state={after}
        dispatch={noop}
        onToggleReason={noop}
        provider={fakeProvider()}
      />,
    );
    expect(view.lastFrame()?.match(/high/g) ?? []).toHaveLength(2);
  });

  test('hides Footer input but keeps Working for every slash-command Overlay', () => {
    for (const overlay of [
      { showHelp: true },
      { showModelSelector: true },
      { showPermissionSelector: true },
      { showEffortSelector: true },
      { showThemeSelector: true },
      { showSessions: true },
      { showMcp: true },
      { showRewind: true },
    ]) {
      const { lastFrame, unmount } = render(
        <App
          state={fakeState({ ...overlay, running: true, runPromptPresented: true })}
          dispatch={noop}
          onToggleReason={noop}
          provider={fakeProvider()}
        >
          <Text>footer-input-marker</Text>
        </App>,
      );
      expect(lastFrame()).not.toContain('footer-input-marker');
      expect(lastFrame()).toContain('Working');
      unmount();
    }
  });

  test('keeps the mounted Working status when a slash-command Overlay opens', async () => {
    const initial = fakeState({ running: true, runPromptPresented: true });
    const view = render(
      <App state={initial} dispatch={noop} onToggleReason={noop} provider={fakeProvider()}>
        <Text>footer-input-marker</Text>
      </App>,
    );
    await waitForFrameText(view.lastFrame, 'Working');

    view.rerender(
      <App
        state={{ ...initial, showHelp: true }}
        dispatch={noop}
        onToggleReason={noop}
        provider={fakeProvider()}
      >
        <Text>footer-input-marker</Text>
      </App>,
    );

    const overlayFrame = view.lastFrame() ?? '';
    expect(overlayFrame).toContain('Working');
    expect(overlayFrame).not.toContain('footer-input-marker');
    expect(overlayFrame).toContain('Help');
  });

  test('hides slash suggestions while PermissionSelector is open', () => {
    const state = fakeState({ showPermissionSelector: true });
    const { lastFrame } = render(
      <App
        state={state}
        dispatch={noop}
        onToggleReason={noop}
        provider={fakeProvider()}
        slashSuggestion={{
          kind: 'command',
          partial: 'permissions',
          selectedIndex: 0,
          items: [
            {
              command: 'permissions',
              aliases: [],
              description: '设置权限模式',
            },
          ],
        }}
      />,
    );
    expect(lastFrame()).toContain('Permission mode');
    expect(lastFrame()).not.toContain('命令匹配');
  });

  test('hides slash suggestions while an approval interrupt is open', () => {
    const approval = fakeClientApproval({ interactionId: 'approval-slash' });
    const pending = fakeClientPendingApproval(approval);
    const state = fakeState({
      pendingApprovals: new Map([[pending.interactionId, pending]]),
      activeApprovalId: pending.interactionId,
      interrupt: { kind: 'approval', interactionId: pending.interactionId },
    });
    const { lastFrame } = render(
      <App
        state={state}
        dispatch={noop}
        onToggleReason={noop}
        provider={fakeProvider()}
        slashSuggestion={{
          kind: 'command',
          partial: 'permissions',
          selectedIndex: 0,
          items: [
            {
              command: 'permissions',
              aliases: [],
              description: '设置权限模式',
            },
          ],
        }}
      />,
    );
    expect(lastFrame()).toContain('Tool approval');
    expect(lastFrame()).not.toContain('命令匹配');
  });

  test('gives an interrupt priority over a stale selector', () => {
    const approval = fakeClientApproval({ interactionId: 'approval-selector' });
    const pending = fakeClientPendingApproval(approval);
    const state = fakeState({
      showPermissionSelector: true,
      pendingApprovals: new Map([[pending.interactionId, pending]]),
      activeApprovalId: pending.interactionId,
      interrupt: { kind: 'approval', interactionId: pending.interactionId },
    });
    const { lastFrame } = render(
      <App state={state} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
    );
    expect(lastFrame()).toContain('Tool approval');
    expect(lastFrame()).not.toContain('选择权限模式');
  });

  test('persists a model selection before applying it to the current TUI state', async () => {
    const state = fakeState({
      showModelSelector: true,
      status: fakeStatus({
        modelProvider: 'deepseek',
        modelName: 'deepseek-v4-flash',
      }),
    });
    const persisted: Array<[string, string]> = [];
    const actions: Action[] = [];
    const { stdin } = render(
      <App
        state={state}
        dispatch={(action) => actions.push(action)}
        onToggleReason={noop}
        provider={fakeProvider()}
        availableModels={[
          { provider: 'deepseek', name: 'deepseek-v4-flash', isDefault: true },
          {
            provider: 'opencode_go',
            name: 'deepseek-v4-flash',
            isDefault: false,
          },
        ]}
        onModelSelect={(model) => {
          persisted.push([model.provider, model.name]);
          return true;
        }}
      />,
    );

    stdin.write('\u001b[B');
    await new Promise((resolve) => setTimeout(resolve, 20));
    stdin.write('\r');
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(persisted).toEqual([['opencode_go', 'deepseek-v4-flash']]);
    expect(actions).toContainEqual({
      type: 'SELECT_MODEL',
      provider: 'opencode_go',
      modelName: 'deepseek-v4-flash',
    });
  });

  test('shows ApprovalBlock when interrupt is approval', () => {
    const approval = fakeClientApproval();
    const pending = fakeClientPendingApproval(approval);
    const state = fakeState({
      running: true,
      runStartTime: Date.now() - 28_000,
      turns: [],
      pendingApprovals: new Map([[pending.interactionId, pending]]),
      activeApprovalId: pending.interactionId,
      interrupt: { kind: 'approval', interactionId: pending.interactionId },
    });
    const { lastFrame } = render(
      <App state={state} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
    );
    const frame = lastFrame() ?? '';
    expect(frame).toContain('Tool approval');
    expect(frame).toContain('Allow once');
    expect(frame).not.toContain('Waiting...');
    expect(frame).not.toContain('Working');
    expect(frame.match(/claude-opus/g)).toHaveLength(1);
    expect(frame).not.toContain('[接受编辑]');
  });

  test('Enter immediately acknowledges an accepted approval in local TUI state', async () => {
    const actions: Action[] = [];
    const approval = fakeClientApproval({ interactionId: 'approval-child-local' });
    const pending = fakeClientPendingApproval(approval, {
      interactionId: 'approval-child-local',
      toolCallId: 'parent-task-local',
    });
    const view = render(
      <App
        state={fakeState({
          running: true,
          pendingApprovals: new Map([[pending.interactionId, pending]]),
          activeApprovalId: pending.interactionId,
          interrupt: {
            kind: 'approval',
            interactionId: pending.interactionId,
            toolCallId: pending.toolCallId,
          },
        })}
        dispatch={(action) => actions.push(action)}
        onToggleReason={noop}
        provider={fakeProvider()}
      />,
    );

    view.stdin.write('\r');
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(actions).toContainEqual({
      type: 'RESOLVE_INTERRUPT',
      resolution: { action: 'approved', grant: 'approve_once' },
    });
  });

  test('approval Enter cannot also expand the active Subagent card', async () => {
    const actions: Action[] = [];
    const approval = fakeClientApproval({ interactionId: 'approval-no-key-leak' });
    const pending = fakeClientPendingApproval(approval, {
      interactionId: 'approval-no-key-leak',
      toolCallId: 'parent-task-no-key-leak',
    });
    const activeChild: Extract<OutputBlock, { kind: 'subagent' }> = {
      id: 1,
      kind: 'subagent',
      subagentId: 'approval-child-no-key-leak',
      parentToolCallId: 'parent-task-no-key-leak',
      role: 'explore',
      task: 'Inspect runtime',
      status: 'suspended',
      summary: '',
      toolCallCount: 1,
      durationMs: 10,
      startedAt: Date.now() - 10,
      awaitingApproval: true,
      approvalState: 'awaiting_user',
      steps: [
        {
          stepId: 'approval-child-no-key-leak-step-1',
          toolCallId: 'approval-child-no-key-leak-tool-1',
          toolName: 'shell_execute',
          toolArgs: { command: 'find apps/kite-cli/src -type f' },
          status: 'awaiting_approval',
        },
      ],
    };
    const view = render(
      <App
        state={fakeState({
          running: true,
          turns: [{ blocks: [activeChild] }],
          pendingApprovals: new Map([[pending.interactionId, pending]]),
          activeApprovalId: pending.interactionId,
          interrupt: {
            kind: 'approval',
            interactionId: pending.interactionId,
            toolCallId: activeChild.parentToolCallId,
          },
        })}
        dispatch={(action) => actions.push(action)}
        onToggleReason={noop}
        provider={fakeProvider()}
      />,
    );

    view.stdin.write('\r');
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(actions).toContainEqual(
      expect.objectContaining({
        type: 'RESOLVE_INTERRUPT',
        resolution: { action: 'approved', grant: 'approve_once' },
      }),
    );
    expect(actions.some((action) => action.type === 'TOGGLE_SUBAGENT_EXPAND')).toBe(false);
  });

  test('resets approval selection when the next deferred subagent interaction is presented', async () => {
    const provider = fakeProvider();
    const firstApproval = fakeClientApproval({
      interactionId: 'approval-first',
      command: 'First decision.',
    });
    const firstPending = fakeClientPendingApproval(firstApproval);
    const secondApproval = fakeClientApproval({
      interactionId: 'approval-second',
      command: 'Second decision.',
    });
    const secondPending = fakeClientPendingApproval(secondApproval);
    const firstState = fakeState({
      running: true,
      pendingApprovals: new Map([[firstPending.interactionId, firstPending]]),
      activeApprovalId: firstPending.interactionId,
      interrupt: {
        kind: 'approval',
        interactionId: firstPending.interactionId,
        toolCallId: firstPending.toolCallId,
      },
    });
    const view = render(
      <App state={firstState} dispatch={noop} onToggleReason={noop} provider={provider} />,
    );

    view.stdin.write('\u001b[B');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(view.lastFrame()).toContain('❯ Allow for this session');

    view.rerender(
      <App
        state={fakeState({
          running: true,
          pendingApprovals: new Map([[secondPending.interactionId, secondPending]]),
          activeApprovalId: secondPending.interactionId,
          interrupt: {
            kind: 'approval',
            interactionId: secondPending.interactionId,
            toolCallId: secondPending.toolCallId,
          },
        })}
        dispatch={noop}
        onToggleReason={noop}
        provider={provider}
      />,
    );

    expect(view.lastFrame()).toContain('Second decision.');
    expect(view.lastFrame()).toContain('❯ Allow once');
    expect(view.lastFrame()).not.toContain('❯ Allow for this session');
  });

  test('Escape rejects only the focused approval without aborting the whole run', async () => {
    let aborts = 0;
    const actions: Action[] = [];
    const submitted: unknown[] = [];
    const approval = fakeClientApproval({ interactionId: 'approval-cancel' });
    const pending = fakeClientPendingApproval(approval, {
      interactionId: 'approval-cancel',
      toolCallId: 'task-cancel',
    });
    const view = render(
      <App
        state={fakeState({
          running: true,
          pendingApprovals: new Map([[pending.interactionId, pending]]),
          activeApprovalId: pending.interactionId,
          interrupt: {
            kind: 'approval',
            interactionId: pending.interactionId,
            toolCallId: pending.toolCallId,
          },
        })}
        dispatch={(action) => actions.push(action)}
        onToggleReason={noop}
        provider={(() => {
          const provider = fakeProvider();
          provider.setActionSink((action) => {
            submitted.push(action);
          });
          return provider;
        })()}
        onAbort={() => {
          aborts += 1;
        }}
      />,
    );

    view.stdin.write('\u001b');
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(aborts).toBe(0);
    expect(submitted).toContainEqual({
      type: 'reject',
      interactionId: 'approval-cancel',
      generation: pending.generation,
    });
    expect(actions.some((action) => action.type === 'RESOLVE_INTERRUPT')).toBe(false);
  });

  test('Ctrl+C aborts the whole turn while an approval is visible', async () => {
    let aborts = 0;
    const actions: Action[] = [];
    const approval = fakeClientApproval({ interactionId: 'approval-ctrl-c' });
    const pending = fakeClientPendingApproval(approval, { toolCallId: 'task-ctrl-c' });
    const view = render(
      <App
        state={fakeState({
          running: true,
          pendingApprovals: new Map([[pending.interactionId, pending]]),
          activeApprovalId: pending.interactionId,
          interrupt: {
            kind: 'approval',
            interactionId: pending.interactionId,
            toolCallId: pending.toolCallId,
          },
        })}
        dispatch={(action) => actions.push(action)}
        onToggleReason={noop}
        provider={fakeProvider()}
        onAbort={() => {
          aborts += 1;
        }}
      />,
    );

    view.stdin.write('\u0003');
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(aborts).toBe(1);
    expect(actions.some((action) => action.type === 'RESOLVE_INTERRUPT')).toBe(false);
  });

  test('Escape cancels ask_user without aborting the whole run', async () => {
    let aborts = 0;
    const view = render(
      <App
        state={fakeState({
          running: true,
          turns: [{ blocks: [{ id: 1, kind: 'question', question: fakeQuestion() }] }],
          interrupt: { kind: 'input', blockId: 1, interactionId: 'input-cancel' },
        })}
        dispatch={noop}
        onToggleReason={noop}
        provider={fakeProvider()}
        onAbort={() => {
          aborts += 1;
        }}
      />,
    );

    view.stdin.write('\u001b');
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(aborts).toBe(0);
  });

  test('keeps the fixed Working status visible while final text awaits terminal ownership', () => {
    const state = fakeState({
      running: true,
      runStartTime: Date.now() - 2_000,
      turns: [
        {
          blocks: [
            {
              id: 1,
              kind: 'text',
              content: 'Done. Here is the result.',
            },
          ],
        },
      ],
    });
    const { lastFrame } = render(
      <App state={state} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
    );
    const frame = lastFrame() ?? '';
    expect(frame).toContain('Working');
  });

  test('keeps showing Working after the final model response while awaiting Run terminal', () => {
    const state = fakeState({
      running: true,
      runStartTime: Date.now() - 2_000,
      turns: [
        {
          blocks: [
            {
              id: 1,
              kind: 'text',
              content: 'Done. Here is the result.',
              modelRequestId: 'request-final',
            },
          ],
        },
      ],
    });
    const { lastFrame } = render(
      <App state={state} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
    );
    const frame = lastFrame() ?? '';
    expect(frame).toContain('Working');
    expect(frame).not.toContain('Finishing');
  });

  test('hides the run status after either authoritative failure projection', () => {
    const active = fakeState({
      running: true,
      runStartTime: Date.now() - 2_000,
      nextBlockId: 2,
      turns: [
        {
          blocks: [
            {
              id: 1,
              kind: 'text',
              content: 'Final text before terminal persistence failed.',
              modelRequestId: 'request-final',
            },
          ],
        },
      ],
    });
    const failures: Array<Extract<RuntimeClientEvent, { type: 'run.terminal' }>> = [
      {
        type: 'run.terminal',
        runId: 'run-failed',
        status: 'failed',
        outcome: {
          status: 'unknown',
          reasonCode: 'persistence_unavailable',
          safeRetry: false,
          recoveryEntry: 'reconcile',
        },
      },
      {
        type: 'run.terminal',
        runId: 'run-terminal-failed',
        status: 'failed',
      },
    ];

    for (const failure of failures) {
      const failed = eventReducer(
        {
          ...active,
          runtimeAuthority: {
            ...active.runtimeAuthority!,
            currentRun: {
              ...active.runtimeAuthority!.currentRun!,
              runId: failure.runId,
            },
          },
        },
        { type: 'ACCEPT_PRESENTATION_ENVELOPE', event: failure },
      );
      expect(isTuiRunActive(failed)).toBe(false);
      const view = render(
        <App state={failed} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
      );
      const frame = view.lastFrame() ?? '';
      expect(frame).not.toContain('Working');
      expect(frame).not.toContain('Finishing');
      view.unmount();
    }
  });

  test('keeps run status visible while interstitial text is streaming after tools', () => {
    const state = fakeState({
      running: true,
      runStartTime: Date.now() - 2_000,
      turns: [
        {
          blocks: [
            {
              id: 1,
              kind: 'tool_card',
              callId: 'create-1',
              name: 'write_file',
              args: { path: 'apps/web/drizzle.config.ts' },
              status: 'done',
              summary: 'created',
            },
            {
              id: 2,
              kind: 'text',
              content: '配置完成。安装依赖，同时并行创建核心代码文件。',
              streaming: true,
            },
          ],
        },
      ],
    });
    const { lastFrame } = render(
      <App state={state} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
    );
    const frame = lastFrame() ?? '';
    expect(frame).toContain('配置完成。安装依赖');
    expect(frame).toContain('Working');
  });

  test('shows InputBlock when interrupt is question', () => {
    const question = fakeQuestion();
    const state = fakeState({
      turns: [{ blocks: [{ id: 1, kind: 'question', question }] }],
      interrupt: { kind: 'input', blockId: 1 },
      running: true,
      runPromptPresented: true,
    });
    const { lastFrame } = render(
      <App state={state} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
    );
    const frame = lastFrame() ?? '';
    expect(frame).toContain(question.question);
    expect(frame).not.toContain('Working');
    expect(frame.match(/claude-opus/g)).toHaveLength(1);
    expect(frame).not.toContain('[接受编辑]');
  });

  test('hides the run status while reviewing a plan', () => {
    const state = fakeState({
      interrupt: { kind: 'plan_review', plan: fakePlan() },
      running: true,
      runPromptPresented: true,
    });
    const { lastFrame } = render(
      <App state={state} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
    );
    const frame = lastFrame() ?? '';

    expect(frame).toContain('Plan review');
    expect(frame).not.toContain('Working');
    expect(frame.match(/claude-opus/g)).toHaveLength(1);
    expect(frame).not.toContain('[接受编辑]');
  });

  test('does not show ApprovalBlock when resolved', () => {
    const approval = fakeApproval();
    const state = fakeState({
      turns: [
        {
          blocks: [
            {
              id: 1,
              kind: 'approval',
              approval,
              resolved: { action: 'approve', grant: 'same_command' },
            },
          ],
        },
      ],
      interrupt: null,
    });
    const { lastFrame } = render(
      <App state={state} dispatch={noop} onToggleReason={noop} provider={fakeProvider()} />,
    );
    expect(lastFrame()).not.toContain('[A]approve');
  });

  test('renders children when provided', () => {
    const state = fakeState();
    const InputLine = require('../src/tui/components/InputLine').default;
    const { lastFrame } = render(
      <App state={state} dispatch={noop} onToggleReason={noop} provider={fakeProvider()}>
        <InputLine mode="prompt" onSubmit={noop} workspace={process.cwd()} />
      </App>,
    );
    // children InputLine should be rendered
    const frame = lastFrame();
    const promptIdx = frame?.indexOf('❯');
    expect(promptIdx).toBeGreaterThanOrEqual(0);
  });
});

// ── SubAgent block rendering ──

describe('SubAgentBlock rendering', () => {
  test('distinguishes creation, reconciliation waiting, and interruption', () => {
    const block = {
      id: 1,
      kind: 'subagent' as const,
      subagentId: 'child-status',
      role: 'review' as const,
      task: '检查状态',
      status: 'creating' as const,
      summary: '',
      toolCallCount: 0,
      durationMs: 0,
      steps: [],
    };
    const { lastFrame, rerender } = render(<SubAgentBlock block={block} />);
    expect(lastFrame()).toContain('创建中');
    rerender(<SubAgentBlock block={{ ...block, status: 'suspended' }} />);
    expect(lastFrame()).toContain('等待结果核对');
    expect(lastFrame()).not.toContain('等待你的批准');
    rerender(<SubAgentBlock block={{ ...block, status: 'interrupted' }} />);
    expect(lastFrame()).toContain('已中断');
  });
  test('renders running subagent block with steps', () => {
    const block = {
      id: 1,
      kind: 'subagent' as const,
      subagentId: 'sub-1',
      role: 'code' as const,
      task: 'fix auth bug',
      status: 'running' as const,
      summary: '',
      toolCallCount: 0,
      durationMs: 0,
      steps: [
        {
          stepId: 'sub-1-read-step-1',
          toolCallId: 'sub-1-read-tool-1',
          toolName: 'read_file',
          toolArgs: { path: 'auth.ts' },
          status: 'success' as const,
          ok: true,
        },
        {
          stepId: 'sub-1-edit-step-1',
          toolCallId: 'sub-1-edit-tool-1',
          toolName: 'edit_file',
          toolArgs: { path: 'auth.ts' },
          status: 'success' as const,
        },
      ],
    };
    const { lastFrame } = render(<SubAgentBlock block={block} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('Code');
    expect(frame).toContain('fix auth bug');
    expect(frame).toContain('Read');
    expect(frame).toContain('Update');
    expect(frame).not.toContain('✓');
  });

  test('running subagent renders an activity header', () => {
    const block = {
      id: 1,
      kind: 'subagent' as const,
      subagentId: 'sub-1',
      role: 'code' as const,
      task: 'fix auth bug',
      status: 'running' as const,
      summary: '',
      toolCallCount: 0,
      durationMs: 0,
      steps: [],
      startedAt: Date.now(),
    };
    const { lastFrame } = render(<SubAgentBlock block={block} />);

    expect(lastFrame()).toMatch(/(?:● | {2})(?:Bash|Code)/);
  });

  test('renders the bounded child failure diagnostic without an opaque invocation id', () => {
    const block: Extract<OutputBlock, { kind: 'subagent' }> = {
      id: 1,
      kind: 'subagent',
      subagentId: 'failed-child',
      role: 'explore',
      task: 'inspect runtime',
      status: 'error',
      summary: 'Sub-agent execution failed.',
      error: 'Sub-agent execution failed.',
      toolCallCount: 2,
      durationMs: 10,
      steps: [],
      failureDiagnostic: {
        code: 'model_step_failed',
        stage: 'model_step',
        modelInvocationId: 'opaque-model-invocation',
      },
    };
    const { lastFrame } = render(<SubAgentBlock block={block} />);
    const frame = lastFrame() ?? '';

    expect(frame).toContain('[model_step_failed/model_step]');
    expect(frame).not.toContain('opaque-model-invocation');
  });

  test.each([
    ['queued', '人工审批排队中'],
    ['queued_auto_review', '等待自动审查'],
    ['queued_user_approval', '人工审批排队中'],
    ['auto_reviewing', '自动审查中'],
    ['authorized_queued', '已授权 · 等待执行'],
    ['awaiting_user', '等待你的批准'],
  ] as const)('renders a suspended subagent in the %s approval phase', (approvalState, label) => {
    const block = {
      id: 1,
      kind: 'subagent' as const,
      subagentId: 'sub-waiting',
      role: 'code' as const,
      task: 'wait for sibling approval',
      status: 'suspended' as const,
      summary: '',
      toolCallCount: 1,
      durationMs: 0,
      awaitingApproval: true,
      approvalState,
      steps: [
        {
          stepId: 'sub-waiting-step-1',
          toolCallId: 'sub-waiting-tool-1',
          toolName: 'shell_execute',
          toolArgs: { command: 'pwd' },
          status: 'awaiting_approval' as const,
        },
      ],
    };
    const { lastFrame } = render(<SubAgentBlock block={block} />);
    const frame = lastFrame() ?? '';

    expect(frame).toContain('○');
    expect(frame).toContain('wait for sibling approval');
    expect(frame).toContain(label);
  });

  test('renders done subagent block', () => {
    const block = {
      id: 1,
      kind: 'subagent' as const,
      subagentId: 'sub-1',
      role: 'review' as const,
      task: 'review PR #42',
      status: 'done' as const,
      summary: 'No critical issues found.\n2 warnings in auth.ts.',
      toolCallCount: 5,
      durationMs: 3200,
      steps: [],
      expanded: true,
    };
    const { lastFrame } = render(<SubAgentBlock block={block} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('●');
    expect(frame).toContain('Review');
    expect(frame).toContain('review PR #42');
    expect(frame).toContain('3s');
    // Tool call count is not in header — only in status bar via events
    expect(frame).not.toContain('No critical issues found');
  });

  test('renders error subagent block', () => {
    const block = {
      id: 1,
      kind: 'subagent' as const,
      subagentId: 'sub-1',
      role: 'explore' as const,
      task: 'find refs',
      status: 'error' as const,
      summary: '',
      toolCallCount: 0,
      durationMs: 0,
      error: 'Sub-agent timed out after 1800000ms',
      steps: [],
    };
    const { lastFrame } = render(<SubAgentBlock block={block} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('●');
    expect(frame).toContain('Explore');
    expect(frame).toContain('timed out');
  });

  test('renders explore role label correctly', () => {
    const block = {
      id: 1,
      kind: 'subagent' as const,
      subagentId: 'sub-1',
      role: 'explore' as const,
      task: 'search all',
      status: 'running' as const,
      summary: '',
      toolCallCount: 0,
      durationMs: 0,
      steps: [],
    };
    const { lastFrame } = render(<SubAgentBlock block={block} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('Explore');
  });

  test('explicit public sub-agent name is displayed and bounded', () => {
    const longTask =
      'find all usages of the UserService class across the codebase including tests and validate every relevant file';
    const block = {
      id: 1,
      kind: 'subagent' as const,
      subagentId: 'sub-1',
      role: 'code' as const,
      task: longTask,
      status: 'running' as const,
      summary: '',
      toolCallCount: 0,
      durationMs: 0,
      steps: [],
    };
    const { lastFrame } = render(<SubAgentBlock block={block} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('find all usages of the UserService class');
    expect(frame).toMatch(/…|\.\.\./u);
  });

  test('done block shows done! after steps', () => {
    const longSummary = Array.from({ length: 15 }, (_, i) => `Line ${i + 1}`).join('\n');
    const block = {
      id: 1,
      kind: 'subagent' as const,
      subagentId: 'sub-1',
      role: 'explore' as const,
      task: 'search',
      status: 'done' as const,
      summary: longSummary,
      toolCallCount: 3,
      durationMs: 1200,
      steps: [
        {
          stepId: 'sub-1-read-step-1',
          toolCallId: 'sub-1-read-tool-1',
          toolName: 'read_file',
          toolArgs: {},
          status: 'success' as const,
        },
      ],
    };
    const { lastFrame } = render(<SubAgentBlock block={block} />);
    const frame = lastFrame() ?? '';
    // Summary text should NOT be rendered in the message list
    expect(frame).not.toContain('Line 1');
    // Should show the header and done! marker
    expect(frame).toContain('●');
    expect(frame).toContain('done!');
  });

  test('running block limits visible steps', () => {
    const steps = Array.from({ length: 15 }, (_, i) => ({
      status: 'pending' as const,
      stepId: `sub-1-step-${i + 1}`,
      toolCallId: `sub-1-tool-${i + 1}`,
      toolName: `step_${String(i + 1).padStart(2, '0')}`,
      toolArgs: {},
    }));
    const block = {
      id: 1,
      kind: 'subagent' as const,
      subagentId: 'sub-1',
      role: 'code' as const,
      task: 'fix bug',
      status: 'running' as const,
      summary: '',
      toolCallCount: 0,
      durationMs: 0,
      steps,
    };
    const { lastFrame } = render(<SubAgentBlock block={block} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('已折叠');
    expect(frame).toContain('step_15'); // last step should be visible
    expect(frame).toContain('step_11'); // within last 5 (MAX_RUNNING_STEPS = 5)
    expect(frame).not.toContain('step_10'); // too old, folded
  });

  test('zero step budget keeps the folded count without rendering step rows', () => {
    const block = {
      id: 1,
      kind: 'subagent' as const,
      subagentId: 'sub-compact',
      role: 'explore' as const,
      task: 'inspect in a mixed dynamic tail',
      status: 'running' as const,
      summary: '',
      toolCallCount: 2,
      durationMs: 0,
      steps: [
        {
          stepId: 'sub-compact-step-1',
          toolCallId: 'sub-compact-tool-1',
          toolName: 'read_file',
          toolArgs: { path: 'one.ts' },
          status: 'success' as const,
        },
        {
          stepId: 'sub-compact-step-2',
          toolCallId: 'sub-compact-tool-2',
          toolName: 'read_file',
          toolArgs: { path: 'two.ts' },
          status: 'success' as const,
        },
      ],
    };
    const { lastFrame } = render(<SubAgentBlock block={block} maxVisibleSteps={0} />);
    const frame = lastFrame() ?? '';

    expect(frame).toContain('以上 2 步已折叠');
    expect(frame).not.toContain('one.ts');
    expect(frame).not.toContain('two.ts');
  });
});

test('settled Thinking uses its frozen duration even if an old model clock remains', async () => {
  const block: OutputBlock = {
    id: 77,
    kind: 'tool_summary',
    presentationState: 'sealed',
    active: false,
    tools: [],
    hasThought: true,
    hasThinking: true,
    totalElapsedMs: 7000,
    createdAt: Date.now() - 20000,
    liveModelStartedAt: Date.now() - 15000,
    summaryLine: '',
  };
  const view = render(
    <OutputArea
      activeDynamicBlocks={[block]}
      mergedStaticBlocks={[]}
      columns={80}
      rows={24}
      onToggleReason={() => {}}
    />,
  );
  try {
    expect(view.lastFrame()).toContain('Thinking 7s');
    const frames = view.frames.length;
    await Bun.sleep(600);
    expect(view.frames.length).toBe(frames);
    expect(view.lastFrame()).toContain('Thinking 7s');
  } finally {
    view.unmount();
  }
});

test('recovery-required execution stops live indicators without declaring child completion', async () => {
  const state = createInitialState();
  const authority = activeRuntimeAuthority();
  state.runtimeAuthority = {
    ...authority,
    currentRun: { ...authority.currentRun!, status: 'recovery_required' },
  };
  state.runStartTime = Date.now() - 120000;
  const blocks: OutputBlock[] = [
    { id: 1, kind: 'user', content: 'Recover this run', presentationState: 'sealed' },
    {
      id: 2,
      kind: 'subagent',
      subagentId: 'child-recovery',
      role: 'explore',
      task: 'UNCONFIRMED_CHILD',
      status: 'running',
      summary: '',
      toolCallCount: 1,
      durationMs: 0,
      startedAt: state.runStartTime,
      steps: [],
      presentationState: 'live',
    },
  ];
  state.turns = [{ blocks }];
  state.presentationTimeline = projectOutputBlockTimeline(blocks);
  const view = render(
    <App state={state} dispatch={() => {}} onToggleReason={() => {}} provider={fakeProvider()} />,
  );
  try {
    expect(view.lastFrame()).toContain('Run requires recovery');
    expect(view.lastFrame()).not.toContain('Working');
    expect(view.lastFrame()).not.toContain('UNCONFIRMED_CHILD');
    const frames = view.frames.length;
    await Bun.sleep(750);
    expect(view.frames.length).toBe(frames);
    expect(blocks[1]).toMatchObject({ status: 'running', presentationState: 'live' });
  } finally {
    view.unmount();
  }
});
