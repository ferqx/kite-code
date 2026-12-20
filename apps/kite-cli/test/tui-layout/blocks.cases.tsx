import { describe, expect, test } from 'bun:test';
import { render } from 'ink-testing-library';
import BlockRenderer, {
  MAX_USER_MESSAGE_LINES,
  visibleUserMessageLines,
} from '../../src/tui/components/BlockRenderer';
import { I18nProvider } from '../../src/tui/i18n';
import { createInitialState } from '../../src/tui/initial-state';
import { isTuiRunActive } from '../../src/tui/presentation/selectors';
import type { OutputBlock, TuiState } from '../../src/tui/types';
import { activeRuntimeAuthority, eventReducer } from './fixture';

export function registerBlocksTests() {
  describe('BlockRenderer', () => {
    test('renders text block', () => {
      const block: OutputBlock = { id: 1, kind: 'text', content: 'Hello world' };
      const { lastFrame } = render(
        <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
      );
      expect(lastFrame()).toContain('Hello world');
    });

    test('renders user block', () => {
      const block: OutputBlock = { id: 1, kind: 'user', content: 'ls -la' };
      const { lastFrame } = render(
        <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
      );
      expect(lastFrame()).toContain('ls -la');
    });

    test('renders a rejected shell approval as one cancelled status line', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'shell-rejected',
        name: 'shell_execute',
        args: { command: 'echo should-not-run' },
        status: 'cancelled',
        summary: 'Tool approval cancelled by user.',
        expanded: true,
      };
      const frame =
        render(
          <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
        ).lastFrame() ?? '';

      expect(frame).toContain('Tool approval cancelled by user.');
      expect(frame).not.toContain('exit:');
      expect(frame.split('Tool approval cancelled by user.')).toHaveLength(2);
    });

    test('does not infer shell cancellation from terminal output text', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'shell-error-containing-cancelled-text',
        name: 'shell_execute',
        args: { command: 'external-command' },
        status: 'error',
        summary: 'Command cancelled by the external program.',
      };
      const frame =
        render(
          <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
        ).lastFrame() ?? '';

      expect(frame).toContain('exit: error');
    });

    test('limits a large user message to thirty content lines while keeping both ends', () => {
      const content = Array.from({ length: 40 }, (_, index) => `line-${index}`).join('\n');
      const block: OutputBlock = { id: 1, kind: 'user', content };
      const { lastFrame } = render(
        <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
      );

      const lines = visibleUserMessageLines(content, 80);
      expect(lines).toHaveLength(MAX_USER_MESSAGE_LINES + 1);
      expect(lines.filter((line) => !line.startsWith('【已省略 '))).toHaveLength(
        MAX_USER_MESSAGE_LINES,
      );
      expect(lines[0]).toContain('line-0');
      expect(lines.at(-1)).toBe('line-39');
      expect(lines).toContain('【已省略 10 行】');
      expect(lines).not.toContain('');
      expect(lastFrame()).toContain('❯ line-0');
      expect(lastFrame()).toContain('【已省略 10 行】');
      expect(lastFrame()).toContain('line-39');
    });

    test('renders reason block as null (hidden)', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'reason',
        content: 'thinking',
        folded: false,
      };
      const { lastFrame } = render(
        <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
      );
      expect(lastFrame()).toBe('');
    });

    test('renders running tool_card', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'c1',
        name: 'read_file',
        args: {},
        status: 'running',
        summary: '',
      };
      const { lastFrame } = render(
        <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
      );
      expect(lastFrame()).toContain('Read');
    });

    test('renders queued tool_card as waiting instead of spinning', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'c1',
        name: 'shell_execute',
        args: { command: 'bun test' },
        status: 'queued',
        summary: '',
        preview: 'bun test',
      };
      const { lastFrame } = render(
        <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
      );

      const frame = lastFrame();
      expect(frame).toContain('Bash');
      expect(frame).toContain('(queued)');
      expect(frame).not.toContain('⠋');
    });

    test('running tool_card renders an activity header', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'c1',
        name: 'shell_execute',
        args: { command: 'sleep 1' },
        status: 'running',
        summary: '',
        startedAt: Date.now(),
      };
      const { lastFrame } = render(
        <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
      );

      expect(lastFrame()).toMatch(/(?:● | {2})(?:Bash|Code)/);
    });

    test('running shell tool_card renders liveOutput', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'c1',
        name: 'shell_execute',
        args: { command: 'echo hello' },
        status: 'running',
        summary: '',
        startedAt: Date.now(),
        liveOutput: 'hello world',
      };
      const { lastFrame } = render(
        <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
      );

      const frame = lastFrame();
      expect(frame).toContain('Bash');
      expect(frame).toContain('└─ hello world');
    });

    test('uses one shell detail branch and aligns later output lines', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'c1',
        name: 'shell_execute',
        args: { command: 'echo hello && echo world' },
        status: 'running',
        summary: '',
        startedAt: Date.now(),
        liveOutput: 'hello world\nsecond line',
      };
      const frame =
        render(
          <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
        ).lastFrame() ?? '';

      expect(frame).toContain('└─ hello world');
      expect(frame).toContain('second line');
      expect(frame.match(/└─/g)).toHaveLength(1);
    });

    test('keeps successful shell output visible after the running progress settles', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'c1',
        name: 'shell_execute',
        args: { command: 'ls packages apps' },
        status: 'done',
        summary: 'agent-kernel\nbuiltin-runtime\nkite-cli\nkite-service',
        liveOutput: 'kite-cli\nkite-service',
      };
      const frame =
        render(
          <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
        ).lastFrame() ?? '';

      expect(frame).toContain('agent-kernel');
      expect(frame).toContain('builtin-runtime');
      expect(frame).toContain('kite-cli');
      expect(frame).toContain('kite-service');
      expect(frame).toContain('exit: 0');
    });

    test('renders all structured answers for a completed five-question ask_user card', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'ask-1',
        name: 'ask_user',
        args: {
          questions: [
            { id: 'scope', question: 'Scope?' },
            { id: 'priority', question: 'Priority?' },
            { id: 'timeline', question: 'Timeline?' },
            { id: 'owner', question: 'Owner?' },
            { id: 'rollout', question: 'Rollout?' },
          ],
        },
        status: 'done',
        summary: '',
        expanded: true,
        userInput: {
          answer: 'Small scope',
          answers: {
            scope: 'Small scope',
            priority: 'Reliability',
            timeline: 'This week',
            owner: 'Platform team',
            rollout: 'Staged rollout',
          },
        },
      };

      const { lastFrame } = render(
        <BlockRenderer columns={120} block={block} isFocused={false} index={0} />,
      );
      const frame = lastFrame() ?? '';

      for (const label of [
        'Small scope',
        'Reliability',
        'This week',
        'Platform team',
        'Staged rollout',
      ]) {
        expect(frame).toContain(label);
      }
      expect(frame).not.toContain('(no answer)');
      expect(frame).not.toContain('Step1');
      expect(frame).not.toContain('Step2');
      expect(frame).toContain('Ask user · answered 5 questions');
      expect(frame).not.toContain('User:');
      expect(frame.match(/└─/g)).toHaveLength(1);
    });

    test('uses question indexes for structured ask_user answers without explicit IDs', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'ask-2',
        name: 'ask_user',
        args: {
          questions: [{ question: 'First?' }, { question: 'Second?' }],
        },
        status: 'done',
        summary: '',
        expanded: true,
        userInput: {
          answer: 'First answer',
          answers: { '0': 'First answer', '1': 'Second answer' },
        },
      };

      const { lastFrame } = render(
        <BlockRenderer columns={120} block={block} isFocused={false} index={0} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('First answer');
      expect(frame).toContain('Second answer');
      expect(frame).not.toContain('(no answer)');
      expect(frame).not.toContain('Step1');
      expect(frame).not.toContain('Step2');
    });

    test('localizes cancelled multi-question ask_user cards without translating questions', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'ask-cancelled',
        name: 'ask_user',
        args: {
          questions: [
            { question: '登录页面应该以什么形态呈现？' },
            { question: '采用哪种认证机制？' },
            { question: '方案交付范围到哪里？' },
          ],
        },
        status: 'cancelled',
        summary: 'Cancelled',
        expanded: true,
      };

      const frame =
        render(
          <I18nProvider language="zh-CN">
            <BlockRenderer columns={120} block={block} isFocused={false} index={0} />
          </I18nProvider>,
        ).lastFrame() ?? '';

      expect(frame).toContain('询问用户 · 3 项');
      expect(frame).toContain('登录页面应该以什么形态呈现？ 已取消');
      expect(frame).toContain('采用哪种认证机制？ 已取消');
      expect(frame).toContain('方案交付范围到哪里？ 已取消');
      expect(frame).not.toContain('Cancelled');
    });

    test('does not infer ask_user cancellation from a missing answer payload', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'ask-missing-answer',
        name: 'ask_user',
        args: { questions: [{ id: 'scope', question: 'Scope?' }] },
        status: 'done',
        summary: '',
        expanded: true,
      };

      const frame =
        render(
          <BlockRenderer columns={120} block={block} isFocused={false} index={0} />,
        ).lastFrame() ?? '';

      expect(frame).toContain('User:');
      expect(frame).not.toContain('Cancelled');
    });

    test('renders a single structured ask_user answer without a step prefix', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'ask-single',
        name: 'ask_user',
        args: { questions: [{ id: 'scope', question: 'Scope?' }] },
        status: 'done',
        summary: '',
        expanded: true,
        userInput: { answer: 'Small scope', answers: { scope: 'Small scope' } },
      };

      const { lastFrame } = render(
        <BlockRenderer columns={120} block={block} isFocused={false} index={0} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('Scope?');
      expect(frame).toContain('Small scope');
      expect(frame).toContain('Ask user');
      expect(frame.match(/Scope\?/g)).toHaveLength(1);
      expect(frame).not.toContain('Step1');
    });

    test('hides the generated q1 key from a structured single ask_user answer', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'ask-single-q1',
        name: 'ask_user',
        args: { questions: [{ id: 'scope', question: '这次「优化方案」主要想覆盖哪个方向？' }] },
        status: 'done',
        summary: '',
        expanded: true,
        userInput: { answer: 'q1: 测试/CI 验证提速' },
      };

      const frame =
        render(
          <BlockRenderer columns={120} block={block} isFocused={false} index={0} />,
        ).lastFrame() ?? '';

      expect(frame).toContain('User: 测试/CI 验证提速');
      expect(frame).not.toContain('User: q1:');
    });

    test('retains plain-text summary fallback for ask_user answers', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'ask-legacy',
        name: 'ask_user',
        args: {
          questions: [
            { id: 'first', question: 'First?' },
            { id: 'second', question: 'Second?' },
          ],
        },
        status: 'done',
        summary: 'first: Legacy first\nsecond: Legacy second',
        expanded: true,
      };

      const { lastFrame } = render(
        <BlockRenderer columns={120} block={block} isFocused={false} index={0} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('Legacy first');
      expect(frame).toContain('Legacy second');
      expect(frame).not.toContain('(no answer)');
    });

    test('hides a legacy q1 key from a single ask_user answer without question metadata', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'ask-legacy-single',
        name: 'ask_user',
        args: {},
        status: 'done',
        summary: 'q1: 下次启动生效（推荐）',
        expanded: true,
      };

      const frame =
        render(
          <BlockRenderer columns={120} block={block} isFocused={false} index={0} />,
        ).lastFrame() ?? '';

      expect(frame).toContain('User: 下次启动生效');
      expect(frame).not.toContain('User: q1:');
      expect(frame).not.toContain('（推荐）');
    });

    test('renders ask_user schema failures as errors instead of user answers', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'ask-invalid',
        name: 'ask_user',
        args: {
          questions: [{ question: 'Choose a scope?' }],
        },
        status: 'error',
        summary: 'questions.0.options: Too big: expected array to have <=3 items',
        expanded: true,
      };

      const { lastFrame } = render(
        <BlockRenderer columns={120} block={block} isFocused={false} index={0} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('questions.0.options: Too big');
      expect(frame).not.toContain('User:');
      expect(frame).not.toContain('(no answer)');
    });

    test('timed out shell tool_card does not render as exit error', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'c1',
        name: 'shell_execute',
        args: { command: 'npm run tui' },
        status: 'timeout',
        summary: Array.from({ length: 12 }, (_, i) => `startup line ${i + 1}`).join('\n'),
        elapsedMs: 10_000,
        timeoutMs: 5000,
        expanded: true,
      };
      const { lastFrame } = render(
        <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
      );

      const frame = lastFrame();
      expect(frame).toContain('startup line 1');
      expect(frame).toContain('startup line 12');
      expect(frame).toContain('… +2 lines');
      expect(frame).toContain('timed out after 5000ms');
      expect(frame).not.toContain('exit: error');
    });

    test('rejected shell tool_card states that execution never started', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'shell-rejected',
        name: 'shell_execute',
        args: { command: 'custom-project-script' },
        status: 'rejected',
        summary: 'The shell command requires exact user approval.',
        detail: 'Run: custom-project-script',
      };
      const { lastFrame } = render(
        <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
      );

      const frame = lastFrame() ?? '';
      expect(frame).toContain('custom-project-script');
      expect(frame).toContain('The shell command requires exact user approval.');
      expect(frame).toContain('rejected before execution');
      expect(frame).not.toContain('(No output)');
      expect(frame).not.toContain('exit: error');
    });

    test('cancelled shell tool_card keeps its command and renders only a cancelled footer', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'c1',
        name: 'shell_execute',
        args: { command: 'bun test' },
        status: 'cancelled',
        summary: 'Cancelled',
        detail: 'Ran: bun test',
        expanded: true,
      };
      const { lastFrame } = render(
        <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
      );

      const frame = lastFrame() ?? '';
      expect(frame).toContain('Ran: bun test');
      expect(frame).toContain('cancelled');
      expect(frame).not.toContain('exit: 0');
      expect(frame.match(/Cancelled/g) ?? []).toHaveLength(0);
    });

    test('collapsed cancelled shell keeps its terminal footer visible without expanding output', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'c1',
        name: 'shell_execute',
        args: { command: 'curl https://example.test' },
        status: 'cancelled',
        summary: 'Cancelled',
        detail: 'Ran: curl https://example.test',
        liveOutput: 'partial response body',
        expanded: false,
      };
      const { lastFrame } = render(
        <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
      );

      const frame = lastFrame() ?? '';
      expect(frame).toContain('Ran: curl https://example.test');
      expect(frame).toContain('cancelled');
      expect(frame).not.toContain('partial response body');
    });

    test('expanded cancelled shell retains live output above its terminal footer', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'c1',
        name: 'shell_execute',
        args: { command: 'curl https://example.test' },
        status: 'cancelled',
        summary: 'Cancelled',
        detail: 'Ran: curl https://example.test',
        liveOutput: 'partial response body',
        expanded: true,
      };
      const { lastFrame } = render(
        <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
      );

      const frame = lastFrame() ?? '';
      expect(frame).toContain('partial response body');
      expect(frame).toContain('cancelled');
    });

    test('cancel request waits for durable facts and then matches replay rendering', () => {
      const activeCard: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'shell-1',
        name: 'shell_execute',
        args: { command: 'curl https://example.test' },
        status: 'running',
        summary: '',
        detail: 'Ran: curl https://example.test',
        liveOutput: 'partial response body',
        expanded: false,
      };
      const initial: TuiState = {
        ...createInitialState(),
        runtimeAuthority: activeRuntimeAuthority(),
        turns: [{ blocks: [activeCard] }],
        nextBlockId: 2,
      };

      let live = eventReducer(initial, { type: 'ESCAPE' });
      expect(isTuiRunActive(live)).toBe(true);
      expect(live.turns[0]!.blocks[0]).toEqual(
        expect.objectContaining({ status: 'running', summary: '' }),
      );
      live = eventReducer(live, {
        type: 'ACCEPT_PRESENTATION_ENVELOPE',
        event: {
          type: 'tool.cancelled',
          toolCallId: 'shell-1',
          reason: 'Cancelled by user.',
        },
      });
      live = eventReducer(live, {
        type: 'ACCEPT_PRESENTATION_ENVELOPE',
        event: {
          type: 'turn.aborted',
          turnId: 'turn-1',
          reason: 'Cancelled by user.',
          cause: 'user',
        },
      });
      let replay = eventReducer(initial, {
        type: 'ACCEPT_PRESENTATION_ENVELOPE',
        event: {
          type: 'tool.cancelled',
          toolCallId: 'shell-1',
          reason: 'Cancelled by user.',
        },
      });
      replay = eventReducer(replay, {
        type: 'ACCEPT_PRESENTATION_ENVELOPE',
        event: {
          type: 'turn.aborted',
          turnId: 'turn-1',
          reason: 'Cancelled by user.',
          cause: 'user',
        },
      });

      const liveCard = live.turns[0]!.blocks[0]!;
      const replayCard = replay.turns[0]!.blocks[0]!;
      expect(replayCard).toEqual(
        expect.objectContaining({ status: 'cancelled', summary: 'Cancelled', expanded: true }),
      );
      expect(liveCard).toEqual(
        expect.objectContaining({ status: 'cancelled', summary: 'Cancelled', expanded: true }),
      );
      const liveRender = render(
        <BlockRenderer columns={80} block={liveCard} isFocused={false} index={0} />,
      );
      const replayRender = render(
        <BlockRenderer columns={80} block={replayCard} isFocused={false} index={0} />,
      );

      expect(replayRender.lastFrame()).toContain('cancelled');
      expect(liveRender.lastFrame()).toContain('cancelled');
    });
    test('file_change block is rendered by tool_card, not BlockRenderer', () => {
      // sandbox 合并后 file_change 由 tool_card 渲染，BlockRenderer 返回 null
      const block: OutputBlock = {
        id: 1,
        kind: 'file_change',
        changes: [{ path: 'src/a.ts', kind: 'add', linesAdded: 5 }],
      };
      const { lastFrame } = render(
        <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
      );
      // BlockRenderer 返回 null，输出为空
      expect(lastFrame()).toBe('');
    });

    test('question block is rendered by tool_card, not BlockRenderer', () => {
      // sandbox 合并后 question 由 tool_card 渲染，BlockRenderer 返回 null
      const block: OutputBlock = {
        id: 1,
        kind: 'question',
        question: { question: 'hello', options: [], allow_free_text: true },
        resolved: 'yes',
      };
      const { lastFrame } = render(
        <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
      );
      // BlockRenderer 返回 null，输出为空
      expect(lastFrame()).toBe('');
    });

    test('renders subagent block', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'subagent',
        subagentId: 's1',
        role: 'explore',
        task: 'find files',
        status: 'done',
        summary: 'Found 3 files',
        toolCallCount: 2,
        durationMs: 500,
        steps: [],
      };
      const { lastFrame } = render(
        <BlockRenderer columns={80} block={block} isFocused={false} index={0} />,
      );
      expect(lastFrame()).toContain('find files');
    });

    test('updates a running Thinking duration without Runtime events', async () => {
      const block: Extract<OutputBlock, { kind: 'tool_summary' }> = {
        id: 1,
        kind: 'tool_summary',
        createdAt: Date.now() - 900,
        liveModelStartedAt: Date.now() - 900,
        totalElapsedMs: 0,
        summaryLine: '',
        active: true,
        hasThought: true,
        hasThinking: true,
        tools: [],
      };
      const view = render(<BlockRenderer columns={80} block={block} isFocused={false} index={0} />);
      const initialFrame = view.lastFrame();
      const initialWriteCount = view.frames.length;
      expect(initialFrame).toContain('Thinking 1s');

      await new Promise((resolve) => setTimeout(resolve, 1_200));

      expect(view.frames.length).toBeGreaterThan(initialWriteCount);
      view.unmount();
    });

    test('animates a tool-waiting Thought without adding tool time to model duration', async () => {
      const block: Extract<OutputBlock, { kind: 'tool_summary' }> = {
        id: 1,
        kind: 'tool_summary',
        createdAt: Date.now() - 3_000,
        totalElapsedMs: 3_000,
        modelMs: 3_000,
        active: true,
        hasThought: true,
        hasThinking: true,
        summaryLine: 'read 1 file',
        latestActivity: { kind: 'tool', callId: 'read' },
        tools: [
          {
            callId: 'read',
            name: 'read_file',
            args: { path: 'fixture.txt' },
            status: 'running',
            ok: false,
            summary: '',
          },
        ],
      };
      const view = render(<BlockRenderer columns={80} block={block} isFocused={false} index={0} />);
      const frames = view.frames.length;
      await Bun.sleep(1_250);
      expect(view.lastFrame()).toContain('Thinking 3s');
      expect(view.frames.length).toBeGreaterThan(frames);
      expect(block.totalElapsedMs).toBe(3_000);
      view.unmount();
    });

    test('collapses settled tool_summary errors to the summary line', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_summary',
        createdAt: Date.now() - 1000,
        totalElapsedMs: 1000,
        summaryLine: 'searched 1 file pattern',
        active: false,
        hasThought: false,
        tools: [
          {
            callId: 'c1',
            name: 'search_files',
            args: { pattern: 'package.json' },
            ok: false,
            summary: 'search command failed',
            status: 'error',
          },
        ],
      };
      const { lastFrame } = render(
        <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
      );

      expect(lastFrame()).toContain('searched 1 file pattern');
      expect(lastFrame()).not.toContain('Find package.json');
      expect(lastFrame()).not.toContain('search command failed');
    });

    test('includes proven read-only Shell commands in the Thinking summary', () => {
      const block: OutputBlock = {
        id: 1,
        kind: 'tool_summary',
        createdAt: Date.now() - 1_000,
        totalElapsedMs: 1_000,
        modelMs: 1_000,
        summaryLine: 'read 2 files, ran 1 shell command',
        active: false,
        hasThought: true,
        hasThinking: true,
        tools: [
          {
            callId: 'read-a',
            name: 'read_file',
            args: { path: 'README.md' },
            ok: true,
            summary: 'ok',
            status: 'done',
          },
          {
            callId: 'read-b',
            name: 'read_file',
            args: { path: 'package.json' },
            ok: true,
            summary: 'ok',
            status: 'done',
          },
          {
            callId: 'shell-read',
            name: 'shell_execute',
            args: { command: 'ls -1' },
            ok: true,
            summary: 'src',
            status: 'done',
          },
        ],
      };
      const { lastFrame } = render(
        <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
      );

      expect(lastFrame()).toContain('Thinking 1s · read 2 files, ran 1 shell command');
    });

    test('phase block does not render accumulated tool-bearing narration', () => {
      const block = {
        id: 1,
        kind: 'tool_summary',
        active: true,
        createdAt: Date.now() - 13000,
        totalElapsedMs: 13000,
        modelMs: 13000,
        summaryLine: 'read 2 files',
        hasThought: true,
        hasThinking: true,
        captions: ['让我系统地阅读 TUI 模块的核心文件。', '继续检查运行时边界。'],
        pendingCaption: 'Now the remaining pieces.',
        tools: [
          {
            callId: 'c1',
            name: 'read_file',
            args: { path: 'apps/kite-cli/src/tui/App.tsx' },
            ok: true,
            summary: 'ok',
            status: 'done',
          },
          {
            callId: 'c2',
            name: 'read_file',
            args: { path: 'apps/kite-cli/src/tui/types.ts' },
            ok: false,
            summary: '',
            status: 'running',
          },
        ],
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;
      const { lastFrame } = render(
        <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
      );
      const frame = lastFrame() ?? '';

      // 工具响应中的普通 text 只参与归属判断，不成为永久活动历史。
      expect(frame).toContain('Thinking 13s · read 2 files');
      expect(frame).not.toContain('让我系统地阅读 TUI 模块的核心文件。');
      expect(frame).not.toContain('继续检查运行时边界。');
      expect(frame).not.toContain('Now the remaining pieces.');
      expect(frame).toContain('└─ Read App.tsx');
      expect(frame).toContain('Read types.ts');
    });

    test('settled phase keeps stored narration out of the archived summary', () => {
      const block = {
        id: 1,
        kind: 'tool_summary',
        active: false,
        createdAt: Date.now() - 1_000,
        totalElapsedMs: 1_000,
        summaryLine: 'read 1 file',
        hasThought: true,
        hasThinking: true,
        result: 'done',
        captions: ['first caption\n', '\nsecond paragraph one\n\nsecond paragraph two\n'],
        tools: [
          {
            callId: 'caption-read',
            name: 'read_file',
            args: { path: 'README.md' },
            ok: true,
            summary: 'ok',
            status: 'done',
          },
        ],
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;
      const { lastFrame } = render(
        <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('Thinking 1s · read 1 file');
      expect(frame).not.toContain('first caption');
      expect(frame).not.toContain('second paragraph one');
      expect(frame).not.toContain('second paragraph two');
      expect(frame).not.toContain('Read README.md');
    });

    test('Thinking phase renders the latest completed reasoning in its activity window', () => {
      const block = {
        id: 1,
        kind: 'tool_summary',
        active: true,
        latestActivity: {
          kind: 'thinking',
          text: 'checking current Thought boundaries',
        },
        createdAt: Date.now() - 1000,
        totalElapsedMs: 1000,
        summaryLine: 'thinking',
        hasThought: true,
        tools: [],
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;
      const { lastFrame } = render(
        <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
      );

      const frame = lastFrame() ?? '';
      expect(frame).toContain('Thinking 1s');
      expect(frame).toContain('└─ checking current Thought boundaries');
      expect(frame).not.toContain('├─ Read');
    });

    test('one Thought alternates reasoning and tool activity before archiving its summary', () => {
      const tool = {
        callId: 'sequence-read',
        name: 'read_file',
        args: { path: 'README.md' },
        ok: false,
        summary: '',
        status: 'running' as const,
      };
      const base = {
        id: 1,
        kind: 'tool_summary' as const,
        active: true,
        createdAt: Date.now() - 13_000,
        totalElapsedMs: 13_000,
        summaryLine: 'read 1 file',
        hasThought: true,
        hasThinking: true,
        tools: [tool],
      };
      const { lastFrame, rerender } = render(
        <BlockRenderer
          columns={100}
          block={{
            ...base,
            latestActivity: { kind: 'thinking', text: 'first reasoning' },
          }}
          isFocused={false}
          index={0}
        />,
      );
      expect(lastFrame()).toContain('└─ first reasoning');
      expect(lastFrame()).not.toContain('Read README.md');

      rerender(
        <BlockRenderer
          columns={100}
          block={{ ...base, latestActivity: { kind: 'tool', callId: tool.callId } }}
          isFocused={false}
          index={0}
        />,
      );
      expect(lastFrame()).not.toContain('first reasoning');
      expect(lastFrame()).toContain('└─ Read README.md');

      rerender(
        <BlockRenderer
          columns={100}
          block={{
            ...base,
            latestActivity: { kind: 'thinking', text: 'second reasoning' },
          }}
          isFocused={false}
          index={0}
        />,
      );
      expect(lastFrame()).toContain('└─ second reasoning');
      expect(lastFrame()).not.toContain('first reasoning');
      expect(lastFrame()).not.toContain('Read README.md');

      rerender(
        <BlockRenderer
          columns={100}
          block={{ ...base, active: false, result: 'done' }}
          isFocused={false}
          index={0}
        />,
      );
      expect(lastFrame()).toContain('Thinking 13s · read 1 file');
      expect(lastFrame()).not.toContain('second reasoning');
      expect(lastFrame()).not.toContain('Read README.md');
    });

    test('awaiting-terminal Thought collapses details as soon as answer text starts', () => {
      const block = {
        id: 1,
        kind: 'tool_summary',
        active: false,
        latestActivity: {
          kind: 'thinking',
          text: 'the complete reasoning stream appears atomically',
        },
        createdAt: Date.now() - 1000,
        totalElapsedMs: 1000,
        summaryLine: 'thinking',
        hasThought: true,
        hasThinking: true,
        tools: [
          {
            callId: 'read-1',
            name: 'read_file',
            args: { path: 'apps/kite-cli/src/tui/App.tsx' },
            status: 'done',
            ok: true,
            summary: 'Read App.tsx',
          },
        ],
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;
      const { lastFrame } = render(
        <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
      );

      const frame = lastFrame() ?? '';
      expect(frame).toContain('Thinking 1s');
      expect(frame).not.toContain('the complete reasoning stream appears atomically');
      expect(frame).not.toContain('Read App.tsx');
      expect(frame).not.toContain('●');
    });

    test('Thinking phase renders multiline reasoning in a bounded activity window', () => {
      const block = {
        id: 1,
        kind: 'tool_summary',
        active: true,
        latestActivity: {
          kind: 'thinking',
          text: [
            'The user asked to understand the current project.',
            'This is an informational/exploration request.',
            'I gathered README.md and CLAUDE.md.',
          ].join('\n'),
        },
        createdAt: Date.now() - 1000,
        totalElapsedMs: 1000,
        summaryLine: 'thinking',
        hasThought: true,
        hasThinking: true,
        tools: [],
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;
      const frame =
        render(
          <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
        ).lastFrame() ?? '';

      expect(frame).toContain('Thinking 1s');
      expect(frame).toContain('The user asked');
      expect(frame).toContain('informational/exploration');
      expect(frame).toContain('README.md and CLAUDE.md');
    });

    test('latest tool activity replaces the reasoning window', () => {
      const block = {
        id: 1,
        kind: 'tool_summary',
        active: true,
        latestActivity: { kind: 'tool', callId: 'c1' },
        createdAt: Date.now() - 1000,
        totalElapsedMs: 1000,
        summaryLine: 'read 1 file',
        hasThought: true,
        hasThinking: true,
        tools: [
          {
            callId: 'c1',
            name: 'read_file',
            args: { path: 'README.md' },
            ok: false,
            summary: '',
            status: 'running',
          },
        ],
        timeline: [{ seq: 1, kind: 'thinking', text: 'reasoning must be hidden' }],
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;
      const frame =
        render(
          <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
        ).lastFrame() ?? '';

      expect(frame).toContain('└─ Read README.md');
      expect(frame).not.toContain('reasoning must be hidden');
    });

    test('latest reasoning replaces prior tool detail under the running Thought header', () => {
      const block = {
        id: 1,
        kind: 'tool_summary',
        active: true,
        latestActivity: {
          kind: 'thinking',
          text: 'reviewing the project conventions',
        },
        createdAt: Date.now() - 1000,
        totalElapsedMs: 1000,
        summaryLine: 'read 3 files',
        hasThought: true,
        hasThinking: true,
        tools: [
          {
            callId: 'c1',
            name: 'read_file',
            args: { path: 'package.json' },
            ok: true,
            summary: 'ok',
            status: 'done',
          },
          {
            callId: 'c2',
            name: 'read_file',
            args: { path: 'CLAUDE.md' },
            ok: true,
            summary: 'ok',
            status: 'done',
          },
          {
            callId: 'c3',
            name: 'read_file',
            args: { path: 'README.md' },
            ok: false,
            summary: '',
            status: 'running',
          },
        ],
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;
      const { lastFrame } = render(
        <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('└─ reviewing the project conventions');
      expect(frame).not.toContain('Read README.md');
      // 思考块标题 = "Thinking Xs · <工具统计>"（· 分隔，规则 22）
      expect(frame).toContain('Thinking 1s · read 3 files');
    });

    test('thinking block header appends tool stats and truncates them to fit narrow terminals', () => {
      const tools = ['README.md', 'package.json', 'CLAUDE.md'].map((path, i) => ({
        callId: `c${i + 1}`,
        name: 'read_file',
        args: { path },
        ok: true,
        summary: 'ok',
        status: 'done' as const,
      }));
      const wide = {
        id: 1,
        kind: 'tool_summary',
        active: false,
        createdAt: Date.now() - 2000,
        totalElapsedMs: 2000,
        summaryLine: 'read 3 files, searched for 2 patterns',
        hasThought: true,
        hasThinking: true,
        result: 'done' as const,
        tools,
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;

      // 宽终端：完整后缀 "Thinking Xs · <统计>"
      const wideFrame =
        render(
          <BlockRenderer columns={100} block={wide} isFocused={false} index={0} />,
        ).lastFrame() ?? '';
      expect(wideFrame).toContain('  Thinking 2s · read 3 files, searched for 2 patterns');
      expect(wideFrame).not.toContain('●');

      // 窄终端：前缀完整保留，统计后缀按宽度截断（… 省略号）
      const narrowFrame =
        render(
          <BlockRenderer columns={40} block={wide} isFocused={false} index={0} />,
        ).lastFrame() ?? '';
      expect(narrowFrame).toContain('Thinking 2s · read 3 files, searched …');
      expect(narrowFrame).not.toContain('searched for 2 patterns');

      // 极窄终端：后缀整体省略，不留孤悬分隔符
      const tinyFrame =
        render(
          <BlockRenderer columns={18} block={wide} isFocused={false} index={0} />,
        ).lastFrame() ?? '';
      expect(tinyFrame).toContain('Thinking 2s');
      expect(tinyFrame).not.toContain('●');
    });

    test('renders running tool_summary tree without duplicating latest tool preview', () => {
      const block = {
        id: 1,
        kind: 'tool_summary',
        active: true,
        latestActivity: { kind: 'tool', callId: 'c1' },
        createdAt: Date.now() - 1000,
        totalElapsedMs: 1000,
        summaryLine: 'read 1 file',
        hasThought: false,
        tools: [
          {
            callId: 'c1',
            name: 'read_file',
            args: { path: 'CLAUDE.md', start: 1, end: 126, totalLines: 126 },
            ok: true,
            summary: 'ok',
            status: 'done',
            totalLines: 126,
          },
        ],
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;
      const { lastFrame } = render(
        <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('└─ Read CLAUDE.md [lines 1-126 / 126]');
      expect(frame).not.toContain('└─ 运行中');
      expect(frame).not.toContain('\n   Read CLAUDE.md');
    });

    test('uses one entry branch for a Thought tool list', () => {
      const block = {
        id: 1,
        kind: 'tool_summary',
        active: true,
        createdAt: Date.now() - 1000,
        totalElapsedMs: 1000,
        summaryLine: 'read 3 files',
        hasThought: false,
        tools: ['App.tsx', 'types.ts', 'OutputArea.tsx'].map((path, index) => ({
          callId: `c${index + 1}`,
          name: 'read_file',
          args: { path },
          ok: true,
          summary: 'ok',
          status: 'done' as const,
        })),
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;
      const frame =
        render(
          <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
        ).lastFrame() ?? '';

      expect(frame).toContain('└─ Read App.tsx');
      expect(frame).toContain('Read types.ts');
      expect(frame).toContain('Read OutputArea.tsx');
      expect(frame.match(/└─/g)).toHaveLength(1);
      expect(frame).not.toContain('├─');
    });

    test('latest reasoning activity is bounded and hides prior tool steps', () => {
      const longThought =
        'this is a very long thinking preview that should not spill across the entire terminal width';
      const block = {
        id: 1,
        kind: 'tool_summary',
        active: true,
        latestActivity: { kind: 'thinking', text: longThought },
        createdAt: Date.now() - 1000,
        totalElapsedMs: 1000,
        summaryLine: 'read 1 file',
        hasThought: true,
        hasThinking: true,
        tools: [
          {
            callId: 'c1',
            name: 'read_file',
            args: { path: 'apps/kite-cli/src/tui/App.tsx' },
            ok: false,
            summary: '',
            status: 'running',
          },
        ],
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;
      const { lastFrame } = render(
        <BlockRenderer columns={50} block={block} isFocused={false} index={0} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('Thinking 1s');
      expect(frame).toContain('this is a very long thinking');
      expect(frame).not.toContain('运行中');
      expect(frame).not.toContain('Read App.tsx');
    });

    test('shows the latest reasoning while the exploration cycle continues', () => {
      const block = {
        id: 1,
        kind: 'tool_summary',
        active: true,
        latestActivity: {
          kind: 'thinking',
          text: 'still thinking after tools done',
        },
        createdAt: Date.now() - 1000,
        totalElapsedMs: 1000,
        summaryLine: 'read 1 file',
        hasThought: true,
        hasThinking: true,
        tools: [
          {
            callId: 'c1',
            name: 'read_file',
            args: { path: 'apps/kite-cli/src/tui/App.tsx' },
            ok: true,
            summary: 'ok',
            status: 'done',
          },
        ],
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;
      const { lastFrame } = render(
        <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('Thinking 1s · read 1 file');
      expect(frame).toContain('still thinking after tools done');
      expect(frame).not.toContain('Read App.tsx');
    });

    test('keeps only the Thought summary after a tool_summary settles', () => {
      const block = {
        id: 1,
        kind: 'tool_summary',
        active: false,
        latestActivity: { kind: 'thinking', text: 'hidden after settle' },
        createdAt: Date.now() - 1000,
        totalElapsedMs: 1000,
        summaryLine: 'read 1 file',
        hasThought: true,
        hasThinking: true,
        tools: [
          {
            callId: 'c1',
            name: 'read_file',
            args: { path: 'apps/kite-cli/src/tui/App.tsx' },
            ok: true,
            summary: 'ok',
            status: 'done',
          },
        ],
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;
      const { lastFrame } = render(
        <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
      );

      const frame = lastFrame() ?? '';
      expect(frame).toContain('  Thinking 1s · read 1 file');
      expect(frame).not.toContain('●');
      expect(frame).not.toContain('hidden after settle');
      expect(frame).not.toContain('Read App.tsx');
      expect(frame).not.toContain('└─ 完成');
    });

    test('settled non-thinking tool summary removes its activity dot', () => {
      const block = {
        id: 1,
        kind: 'tool_summary',
        active: false,
        createdAt: Date.now() - 1000,
        totalElapsedMs: 1000,
        summaryLine: 'read 1 file',
        hasThought: false,
        hasThinking: false,
        result: 'done' as const,
        tools: [
          {
            callId: 'c1',
            name: 'read_file',
            args: { path: 'apps/kite-cli/src/tui/App.tsx' },
            ok: true,
            summary: 'ok',
            status: 'done',
          },
        ],
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;
      const { lastFrame } = render(
        <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
      );

      expect(lastFrame()).toContain('  read 1 file');
      expect(lastFrame()).not.toContain('●');
    });

    test('settled pure-thinking Thought hides reasoning and has no status dot', () => {
      const block = {
        id: 1,
        kind: 'tool_summary',
        active: false,
        createdAt: Date.now() - 3000,
        totalElapsedMs: 3000,
        summaryLine: 'thinking',
        hasThought: true,
        hasThinking: true,
        result: 'done' as const,
        tools: [],
        timeline: [{ seq: 1, kind: 'thinking' as const, text: 'hidden after settle' }],
        nextTimelineSeq: 2,
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;
      const { lastFrame } = render(
        <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
      );
      const frame = lastFrame() ?? '';

      // 单行形态：只有 "Thinking 3s"，无圆点、无步骤树、无 footer
      expect(frame).toContain('Thinking 3s');
      expect(frame).not.toContain('●');
      expect(frame).not.toContain('hidden after settle');
      expect(frame).not.toContain('完成');
      // ● 保留给有状态的行；纯思考 settle 后无状态，不渲染圆点，
      // 但保留两个空格列位，文字起始列与工具块名字列对齐
      expect(frame).toContain('  Thinking 3s');
      expect(frame.split('\n').filter((l) => l.trim())).toHaveLength(1);
    });

    test('text block with thoughtElapsedMs renders merged Thought header above content', () => {
      const block = {
        id: 1,
        kind: 'text',
        content: '── TUI 模块全面解析 ──',
        thoughtElapsedMs: 24_000,
        thoughtContent: 'internal reasoning must stay hidden',
      } as Extract<OutputBlock, { kind: 'text' }>;
      const { lastFrame } = render(
        <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
      );
      const frame = lastFrame() ?? '';

      // 题头 + 正文同一块：无圆点，但保留一个空白视觉行
      expect(frame).toContain('Thinking 24s');
      expect(frame).toContain('── TUI 模块全面解析 ──');
      expect(frame).not.toContain('●');
      expect(frame).not.toContain('internal reasoning must stay hidden');
      const lines = frame.split('\n');
      const headerIndex = lines.findIndex((line) => line.includes('Thinking 24s'));
      const contentIndex = lines.findIndex((line) => line.includes('TUI 模块全面解析'));
      expect(contentIndex - headerIndex).toBe(2);
      expect(lines[headerIndex + 1]?.trim()).toBe('');
      // 题头两空格缩进，文字起始列与工具块名字列对齐
      expect(frame).toContain('  Thinking 24s');
    });

    test('text block without thoughtElapsedMs renders no Thought header', () => {
      const block = {
        id: 1,
        kind: 'text',
        content: 'plain answer',
      } as Extract<OutputBlock, { kind: 'text' }>;
      const { lastFrame } = render(
        <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
      );
      expect(lastFrame() ?? '').not.toContain('Thinking');
    });

    test('running pure-thinking Thought starts with the activity dot and no running footer', () => {
      const block = {
        id: 1,
        kind: 'tool_summary',
        active: true,
        latestActivity: { kind: 'thinking', text: 'reviewing the layout rules' },
        createdAt: Date.now() - 1000,
        totalElapsedMs: 1000,
        summaryLine: 'thinking',
        hasThought: true,
        hasThinking: true,
        tools: [],
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;
      const { lastFrame } = render(
        <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
      );

      // 进行中首帧显示实心 ●（颜色为主题暗 dt.dim，ink-testing-library
      // 剥离 ANSI 颜色码），与 settle 白点同位置同宽度，无列位移
      expect(lastFrame()).toMatch(/(?:● | {2})Thinking 1s/);
      expect(lastFrame()).toContain('└─ reviewing the layout rules');
      expect(lastFrame()).not.toContain('├─ Thinking');
      expect(lastFrame()).not.toContain('运行中');
    });

    test('stops showing running Thought state after a boundary even if a tool is still pending', () => {
      const block = {
        id: 1,
        kind: 'tool_summary',
        active: false,
        latestActivity: { kind: 'tool', callId: 'c1' },
        createdAt: Date.now() - 10_000,
        totalElapsedMs: 1200,
        summaryLine: 'read 1 file',
        hasThought: false,
        tools: [
          {
            callId: 'c1',
            name: 'read_file',
            args: { path: 'apps/kite-cli/src/tui/App.tsx' },
            ok: false,
            summary: '',
            status: 'running',
          },
        ],
      } as Extract<OutputBlock, { kind: 'tool_summary' }>;
      const { lastFrame } = render(
        <BlockRenderer columns={100} block={block} isFocused={false} index={0} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('read 1 file');
      expect(frame).not.toContain('等待工具结果');
      expect(frame).not.toContain('运行中');
      expect(frame).not.toContain('10s');
    });
  });
}
