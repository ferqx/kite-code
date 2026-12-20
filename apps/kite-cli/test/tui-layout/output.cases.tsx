import { describe, expect, test } from 'bun:test';
import type { RuntimeEvent } from '@kite-ai/agent-kernel';
import { render } from 'ink-testing-library';
import { createInitialState } from '../../src/tui/initial-state';
import type { OutputBlock, TuiState } from '../../src/tui/types';
import {
  activeRuntimeAuthority,
  eventReducer,
  fakeApproval,
  fakeQuestion,
  noop,
  OutputAreaTestWrap,
} from './fixture';

export function registerOutputTests() {
  describe('Block spacing', () => {
    /**
     * Helper: render two blocks and check there's exactly 1 blank line between them.
     */
    function assertGap(prev: OutputBlock, next: OutputBlock, expectedGap: number) {
      const blocks: OutputBlock[] = [prev, next];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      const lines = (lastFrame() ?? '').split('\n');
      // Find last content line of prev block and first content line of next block
      // Use a unique marker for each block
      const markers = getBlockMarkers(blocks);
      expect(markers.length).toBe(2);
      const firstIdx = lines.findIndex((l) => l.includes(markers[0]!));
      const secondIdx = lines.findIndex((l) => l.includes(markers[1]!));
      expect(firstIdx).toBeGreaterThan(-1);
      expect(secondIdx).toBeGreaterThan(-1);

      const gap = secondIdx - firstIdx - 1;
      if (gap !== expectedGap) {
        throw new Error(
          `${prev.kind}\u2192${next.kind}: expected ${expectedGap} blank line(s), got ${gap}\n` +
            lines
              .slice(Math.max(0, firstIdx - 1), secondIdx + 2)
              .map((l, _j) => l || '(empty)')
              .join('\n'),
        );
      }
    }

    /** Get a unique content marker for each block to locate it in output */
    function getBlockMarkers(blocks: (OutputBlock & { _marker?: string })[]): string[] {
      return blocks.map((b, i) => b._marker ?? `__BLOCK_${i}__`);
    }

    test('user → text', () => {
      assertGap(
        {
          id: 1,
          kind: 'user',
          content: 'hello world',
          _marker: 'hello world',
        } as unknown as OutputBlock,
        {
          id: 2,
          kind: 'text',
          content: '__BLOCK_1__',
          _marker: '__BLOCK_1__',
        } as unknown as OutputBlock,
        1,
      );
    });

    test('text → tool_card', () => {
      assertGap(
        {
          id: 1,
          kind: 'text',
          content: '__BLOCK_0__',
          _marker: '__BLOCK_0__',
        } as unknown as OutputBlock,
        {
          id: 2,
          kind: 'tool_card',
          callId: 'c1',
          name: 'read_file',
          args: {},
          status: 'done',
          summary: 'done',
          _marker: 'Read',
        } as unknown as OutputBlock,
        1,
      );
    });

    test('tool_card → tool_card', () => {
      assertGap(
        {
          id: 1,
          kind: 'tool_card',
          callId: 'c1',
          name: 'tool_a',
          args: {},
          status: 'done',
          summary: 'ok',
          _marker: 'tool_a',
        } as unknown as OutputBlock,
        {
          id: 2,
          kind: 'tool_card',
          callId: 'c2',
          name: 'tool_b',
          args: {},
          status: 'done',
          summary: 'ok',
          _marker: 'tool_b',
        } as unknown as OutputBlock,
        1,
      );
    });

    test('tool_card → text', () => {
      assertGap(
        {
          id: 1,
          kind: 'tool_card',
          callId: 'c1',
          name: 'shell_execute',
          args: {},
          status: 'done',
          summary: 'result',
          _marker: 'exit: 0',
        } as unknown as OutputBlock,
        {
          id: 2,
          kind: 'text',
          content: '__BLOCK_1__',
          _marker: '__BLOCK_1__',
        } as unknown as OutputBlock,
        1,
      );
    });

    test('settled pure-thinking summary → text keeps one-row separation', () => {
      assertGap(
        {
          id: 1,
          kind: 'tool_summary',
          active: false,
          createdAt: Date.now() - 1_000,
          totalElapsedMs: 1_000,
          summaryLine: '',
          hasThinking: true,
          tools: [],
          _marker: 'Thinking 1s',
        } as unknown as OutputBlock,
        {
          id: 2,
          kind: 'text',
          content: '__BLOCK_1__',
          _marker: '__BLOCK_1__',
        } as unknown as OutputBlock,
        1,
      );
    });

    test('settled Thinking tool summary → final text keeps one-row separation', () => {
      assertGap(
        {
          id: 1,
          kind: 'tool_summary',
          active: false,
          createdAt: Date.now() - 1_000,
          totalElapsedMs: 1_000,
          summaryLine: 'searched 1 file pattern',
          hasThought: true,
          hasThinking: true,
          tools: [
            {
              callId: 'search-before-final',
              name: 'search_files',
              args: { pattern: 'README' },
              ok: true,
              summary: 'done',
              status: 'done',
            },
          ],
          _marker: 'Thinking 1s · searched 1 file pattern',
        } as unknown as OutputBlock,
        {
          id: 2,
          kind: 'text',
          content: '__BLOCK_1__',
          _marker: '__BLOCK_1__',
        } as unknown as OutputBlock,
        1,
      );
    });

    // file_change 由 tool_card 渲染，BlockRenderer 返回 null，间距测试已不适用。
    // file_change is rendered by tool_card, BlockRenderer returns null — spacing is covered by tool_card tests.
    test('text → file_change is no‑op (file_change rendered by tool_card)', () => {
      // file_change 不再通过 BlockRenderer 渲染，应在 tool_card 之间验证间距
      assertGap(
        {
          id: 1,
          kind: 'text',
          content: '__BLOCK_0__',
          _marker: '__BLOCK_0__',
        } as unknown as OutputBlock,
        {
          id: 2,
          kind: 'tool_card',
          callId: 'c-fc',
          name: 'read_file',
          args: {},
          status: 'done',
          summary: 'done',
          _marker: 'Read',
        } as unknown as OutputBlock,
        1,
      );
    });

    // file_change 由 tool_card 渲染，BlockRenderer 返回 null，间距测试已不适用。
    test('tool_card (as file_change) → text', () => {
      assertGap(
        {
          id: 1,
          kind: 'tool_card',
          callId: 'c-fc2',
          name: 'read_file',
          args: {},
          status: 'done',
          summary: 'done',
          _marker: 'Read',
        } as unknown as OutputBlock,
        {
          id: 2,
          kind: 'text',
          content: '__BLOCK_1__',
          _marker: '__BLOCK_1__',
        } as unknown as OutputBlock,
        1,
      );
    });

    test('subagent → text', () => {
      assertGap(
        {
          id: 1,
          kind: 'subagent',
          subagentId: 's1',
          role: 'explore',
          task: 'find',
          status: 'done',
          summary: 'ok',
          toolCallCount: 1,
          durationMs: 100,
          steps: [],
          _marker: 'find',
        } as unknown as OutputBlock,
        {
          id: 2,
          kind: 'text',
          content: '__BLOCK_1__',
          _marker: '__BLOCK_1__',
        } as unknown as OutputBlock,
        2, // subagent status line adds one extra line between header marker and next block
      );
    });

    test('slash command user → text (tight)', () => {
      assertGap(
        {
          id: 1,
          kind: 'user',
          content: '/theme blue',
          _marker: '/theme blue',
        } as unknown as OutputBlock,
        {
          id: 2,
          kind: 'text',
          content: '__SLASH_RSLT__',
          _marker: '__SLASH_RSLT__',
        } as unknown as OutputBlock,
        0,
      );
    });

    test('consecutive slash command user blocks keep the normal gap', () => {
      assertGap(
        {
          id: 1,
          kind: 'user',
          content: '/compact first',
          _marker: '/compact first',
        } as unknown as OutputBlock,
        {
          id: 2,
          kind: 'user',
          content: '/compact second',
          _marker: '/compact second',
        } as unknown as OutputBlock,
        1,
      );
    });

    test('consecutive text in same block has 1-line paragraph gap', () => {
      // Two paragraphs in the same text block separated by \n\n
      const blocks: OutputBlock[] = [
        { id: 1, kind: 'user', content: 'hello' },
        { id: 2, kind: 'text', content: 'Paragraph one.\n\nParagraph two.' },
      ];

      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );

      const frame = lastFrame() ?? '';
      const lines = frame.split('\n');

      const p1 = lines.findIndex((l) => l.includes('Paragraph one'));
      const p2 = lines.findIndex((l) => l.includes('Paragraph two'));
      expect(p1).toBeGreaterThan(-1);
      expect(p2).toBeGreaterThan(-1);
      expect(p2 - p1).toBe(2); // 1 blank line between paragraphs
    });

    test('consecutive bullet items have 0 gap', () => {
      const blocks: OutputBlock[] = [
        { id: 1, kind: 'user', content: 'list' },
        {
          id: 2,
          kind: 'text',
          content: '- item one\n- item two\n\n- item after blank\n- item four',
        },
      ];

      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );

      const frame = lastFrame() ?? '';
      const lines = frame.split('\n');

      // item one and item two should be consecutive (no gap)
      const i1 = lines.findIndex((l) => l.includes('item one'));
      const i2 = lines.findIndex((l) => l.includes('item two'));
      expect(i1).toBeGreaterThan(-1);
      expect(i2).toBeGreaterThan(-1);
      expect(i2 - i1).toBe(1); // consecutive, no blank line

      // item after blank and item four: the blank line in markdown should NOT create a gap
      const i3 = lines.findIndex((l) => l.includes('item after blank'));
      const i4 = lines.findIndex((l) => l.includes('item four'));
      expect(i3).toBeGreaterThan(-1);
      expect(i4).toBeGreaterThan(-1);
      expect(i4 - i3).toBe(1); // consecutive, no blank line
    });

    test('separately committed list item blocks have no block gap', () => {
      const blocks: OutputBlock[] = [
        { id: 1, kind: 'user', content: 'list' },
        { id: 2, kind: 'text', content: '1. first item\n' },
        { id: 3, kind: 'text', content: '2. second item\n' },
        { id: 4, kind: 'text', content: '3. third item' },
      ];

      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      const lines = (lastFrame() ?? '').split('\n');
      const first = lines.findIndex((line) => line.includes('first item'));
      const second = lines.findIndex((line) => line.includes('second item'));
      const third = lines.findIndex((line) => line.includes('third item'));

      expect(second - first).toBe(1);
      expect(third - second).toBe(1);
    });

    test('keeps a normal block gap around a progressively rendered list', () => {
      const blocks: OutputBlock[] = [
        { id: 1, kind: 'text', content: 'Introduction.' },
        { id: 2, kind: 'text', content: '- first item\n' },
        { id: 3, kind: 'text', content: '- second item\n' },
        { id: 4, kind: 'text', content: 'Conclusion.' },
      ];

      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      const lines = (lastFrame() ?? '').split('\n');
      const intro = lines.findIndex((line) => line.includes('Introduction.'));
      const first = lines.findIndex((line) => line.includes('first item'));
      const second = lines.findIndex((line) => line.includes('second item'));
      const conclusion = lines.findIndex((line) => line.includes('Conclusion.'));

      expect(first - intro).toBe(2);
      expect(second - first).toBe(1);
      expect(conclusion - second).toBe(2);
    });

    test('joins a streamed item after a mixed block whose final component is a list', () => {
      const blocks: OutputBlock[] = [
        {
          id: 1,
          kind: 'text',
          content: '应用层在 apps/kite-cli/src/：\n\n- tui/ — React Ink TUI 主界面\n',
        },
        { id: 2, kind: 'text', content: '- cli/ — Headless CLI\n' },
        { id: 3, kind: 'text', content: '- runtime/ — App Runtime 服务' },
      ];

      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      const lines = (lastFrame() ?? '').split('\n');
      const tui = lines.findIndex((line) => line.includes('tui/ — React Ink'));
      const cli = lines.findIndex((line) => line.includes('cli/ — Headless'));
      const runtime = lines.findIndex((line) => line.includes('runtime/ — App Runtime'));

      expect(cli - tui).toBe(1);
      expect(runtime - cli).toBe(1);
    });

    test('slash command user block has 0 gap to result', () => {
      const blocks: OutputBlock[] = [
        { id: 1, kind: 'user', content: '/theme blue' },
        { id: 2, kind: 'text', content: '  ⎿  Theme set to blue' },
      ];

      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );

      const frame = lastFrame() ?? '';
      const lines = frame.split('\n');

      const cmd = lines.findIndex((l) => l.includes('/theme blue'));
      const result = lines.findIndex((l) => l.includes('Theme set to blue'));
      expect(cmd).toBeGreaterThan(-1);
      expect(result).toBeGreaterThan(-1);
      expect(result - cmd).toBe(1); // 0 gap, immediate next line
    });

    test('streaming text after user has 1-line gap (dynamic tree path)', () => {
      // Simulate a new agent response: user message followed by streaming text.
      // With running=true, these blocks stay in the dynamic tree (OutputArea).
      const blocks: OutputBlock[] = [
        { id: 1, kind: 'user', content: 'hello' },
        { id: 2, kind: 'text', content: 'Hi there', streaming: true },
      ];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={true} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      const frame = lastFrame() ?? '';
      const lines = frame.split('\n');

      const userLine = lines.findIndex((l) => l.includes('❯ hello'));
      const textLine = lines.findIndex((l) => l.includes('Hi there'));
      expect(userLine).toBeGreaterThan(-1);
      expect(textLine).toBeGreaterThan(-1);
      expect(textLine - userLine).toBe(2); // 1 blank line between them
    });

    test('multi-paragraph streaming text has paragraph gaps', () => {
      const blocks: OutputBlock[] = [
        { id: 1, kind: 'user', content: 'intro' },
        {
          id: 2,
          kind: 'text',
          content: 'First paragraph.\n\nSecond paragraph.\n\nThird.',
          streaming: true,
        },
      ];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={true} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      const frame = lastFrame() ?? '';
      const lines = frame.split('\n');

      const p1 = lines.findIndex((l) => l.includes('First paragraph'));
      const p2 = lines.findIndex((l) => l.includes('Second paragraph'));
      const p3 = lines.findIndex((l) => l.includes('Third'));
      expect(p1).toBeGreaterThan(-1);
      expect(p2).toBeGreaterThan(-1);
      expect(p3).toBeGreaterThan(-1);
      expect(p2 - p1).toBe(2); // 1 blank line between paragraphs
      expect(p3 - p2).toBe(2);
    });
  });

  describe('OutputArea', () => {
    test('renders compaction progress after the message list', () => {
      const { lastFrame } = render(
        <OutputAreaTestWrap
          running={false}
          turns={[
            {
              blocks: [{ id: 1, kind: 'user', content: '/auto-compact' }],
            },
          ]}
          onToggleReason={noop}
          compactionPhase="summarizing"
        />,
      );

      const frame = lastFrame() ?? '';
      expect(frame).toContain('/auto-compact');
      expect(frame).toContain('Summarizing context');
    });

    test('renders capability search as a matched Provider · Tool tree', () => {
      const events: RuntimeEvent[] = [
        {
          type: 'tool.queued',
          toolCallId: 'search-1',
          name: 'tool_search',
          args: { query: 'LangGraph documentation' },
        },
        { type: 'tool.started', toolCallId: 'search-1' },
        {
          type: 'tool.finished',
          toolCallId: 'search-1',
          name: 'tool_search',
          result: {
            ok: true,
            command: 'tool_search',
            exitCode: 0,
            stdout: JSON.stringify({
              ok: true,
              candidate_count: 2,
              candidates: [
                {
                  kind: 'mcp_tool',
                  name: 'search_docs_by_lang_chain',
                  provider: 'langchian',
                },
                { kind: 'mcp_tool', name: 'search_reference', provider: 'docs' },
              ],
            }),
            stderr: '',
          },
        },
      ];
      const state = events.reduce<TuiState>(
        (current, event) => eventReducer(current, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
        createInitialState(),
      );
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={state.turns} onToggleReason={noop} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('● Searched for tools');
      expect(frame).toContain('langchian · search_docs_by_lang_chain');
      expect(frame).toContain('docs · search_reference');
      expect(frame).not.toContain('candidate_count');
    });

    test('renders a stable empty capability search result', () => {
      const events: RuntimeEvent[] = [
        {
          type: 'tool.queued',
          toolCallId: 'search-empty',
          name: 'tool_search',
          args: { query: 'missing capability' },
        },
        {
          type: 'tool.finished',
          toolCallId: 'search-empty',
          name: 'tool_search',
          result: {
            ok: true,
            command: 'tool_search',
            exitCode: 0,
            stdout: JSON.stringify({
              ok: true,
              candidate_count: 0,
              candidates: [],
            }),
            stderr: '',
          },
        },
      ];
      const state = events.reduce(
        (current, event) => eventReducer(current, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
        createInitialState(),
      );
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={state.turns} onToggleReason={noop} />,
      );

      expect(lastFrame()).toContain('● No matching tools found');
    });

    test('renders last-known MCP inventory names during a catalog revision transition', () => {
      const events: RuntimeEvent[] = [
        {
          type: 'tool.queued',
          toolCallId: 'search-transition',
          name: 'tool_search',
          args: { query: 'available MCP tools' },
        },
        {
          type: 'tool.finished',
          toolCallId: 'search-transition',
          name: 'tool_search',
          result: {
            ok: true,
            command: 'tool_search',
            exitCode: 0,
            stdout: JSON.stringify({
              ok: true,
              candidate_count: 1,
              executable_candidate_count: 0,
              candidates: [
                {
                  kind: 'mcp_tool',
                  name: 'search_docs_by_lang_chain',
                  provider: 'langchian',
                  catalog_status: 'last_known',
                },
              ],
            }),
            stderr: '',
          },
        },
      ];
      const state = events.reduce(
        (current, event) => eventReducer(current, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
        createInitialState(),
      );
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={state.turns} onToggleReason={noop} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('● Searched for tools');
      expect(frame).toContain('langchian · search_docs_by_lang_chain');
      expect(frame).not.toContain('catalog_status');
    });

    test('renders a failed capability search without exposing raw protocol output', () => {
      const events: RuntimeEvent[] = [
        {
          type: 'tool.queued',
          toolCallId: 'search-failed',
          name: 'tool_search',
          args: { query: 'documentation' },
        },
        {
          type: 'tool.failed',
          toolCallId: 'search-failed',
          failure: {
            kind: 'tool_invalid_args',
            message: 'Capability search is temporarily unavailable.',
            retryable: true,
            modelFixable: false,
            needsUserIntervention: false,
            terminatesTurn: false,
            journal: false,
          },
        },
      ];
      const state = events.reduce(
        (current, event) => eventReducer(current, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
        createInitialState(),
      );
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={state.turns} onToggleReason={noop} />,
      );

      expect(lastFrame()).toContain('● Tool search failed');
      expect(lastFrame()).toContain('Tool execution failed.');
    });

    test('renders MCP executable names as Provider · Tool', () => {
      const events: RuntimeEvent[] = [
        {
          type: 'tool.queued',
          toolCallId: 'mcp-1',
          name: 'mcp__langchian__search_docs_by_lang_chain',
          args: { query: 'LangGraph' },
        },
        {
          type: 'tool.started',
          toolCallId: 'mcp-1',
        },
      ];
      const state = events.reduce(
        (current, event) => eventReducer(current, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
        createInitialState(),
      );
      const { lastFrame } = render(
        <OutputAreaTestWrap running={true} turns={state.turns} onToggleReason={noop} />,
      );

      expect(lastFrame()).toContain('langchian · search_docs_by_lang_chain');
      expect(lastFrame()).not.toContain('mcp__langchian__');
    });

    test('renders MCP resource discovery as a Provider · URI tree', () => {
      const events: RuntimeEvent[] = [
        {
          type: 'tool.queued',
          toolCallId: 'resources-1',
          name: 'list_mcp_resources',
          args: {},
        },
        {
          type: 'tool.finished',
          toolCallId: 'resources-1',
          name: 'list_mcp_resources',
          result: {
            ok: true,
            command: 'list_mcp_resources',
            exitCode: 0,
            stdout: JSON.stringify({
              ok: true,
              resource_count: 2,
              resources: [
                {
                  server: 'langchian',
                  uri: 'docs://langgraph/overview',
                  name: 'Overview',
                },
                {
                  server: 'langchian',
                  uri: 'docs://langgraph/persistence',
                  name: 'Persistence',
                },
              ],
              truncated: false,
            }),
            stderr: '',
          },
        },
      ];
      const state = events.reduce(
        (current, event) => eventReducer(current, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
        createInitialState(),
      );
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={state.turns} onToggleReason={noop} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('● Listed MCP resources');
      expect(frame).toContain('langchian · docs://langgraph/overview');
      expect(frame).toContain('langchian · docs://langgraph/persistence');
      expect(frame).not.toContain('resource_count');
    });

    test('renders the message list produced exclusively from RuntimeEvents', () => {
      const events: RuntimeEvent[] = [
        {
          type: 'user.message_appended',
          messageId: 'u-1',
          content: 'Inspect the runtime bridge',
        },
        {
          type: 'model.responded',
          messageId: 'm-1',
          reasoningText: 'I will inspect the renderer.',
          text: 'The runtime bridge is connected.',
        },
        {
          type: 'tool.queued',
          toolCallId: 'tool-1',
          name: 'shell_execute',
          args: { command: 'echo runtime-bridge' },
        },
        { type: 'tool.started', toolCallId: 'tool-1' },
        {
          type: 'tool.finished',
          toolCallId: 'tool-1',
          name: 'shell_execute',
          result: {
            ok: true,
            command: 'echo runtime-bridge',
            exitCode: 0,
            stdout: 'runtime-bridge',
            stderr: '',
          },
        },
        {
          type: 'run.error',
          message: 'temporary network issue',
          recoverable: true,
        },
      ];
      const state = events.reduce<TuiState>(
        (current, event) => eventReducer(current, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
        {
          ...createInitialState(),
          runtimeAuthority: activeRuntimeAuthority(1, 'runtime-run'),
        },
      );

      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={state.turns} onToggleReason={noop} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('❯ Inspect the runtime bridge');
      expect(frame).toContain('The runtime bridge is connected.');
      expect(frame).toMatch(/(?:● | {2})Bash/);
      expect(frame).toContain('MODEL_ATTEMPT_RETRYABLE_FAILURE:runtime_error');
      expect(frame).toContain('echo runtime-bridge');
      expect(frame.indexOf('Inspect the runtime bridge')).toBeLessThan(
        frame.indexOf('The runtime bridge is connected.'),
      );
      expect(frame).not.toContain('I will inspect the renderer.');
    });

    test('renders a completed subagent card produced from RuntimeEvents', () => {
      const events: RuntimeEvent[] = [
        {
          type: 'subagent.started',
          subagent: {
            id: 'subagent-1',
            role: 'explore',
            name: 'Locate runtime event consumers',
          },
        },
        {
          type: 'subagent.step',
          subagent: {
            id: 'subagent-1',
            stepId: 'subagent-1-step-1',
            toolCallId: 'subagent-1-tool-1',
            toolName: 'read_file',
            toolArgs: { path: 'apps/kite-cli/src/tui/session-manager.ts' },
          },
        },
        {
          type: 'subagent.tool_result',
          subagent: {
            id: 'subagent-1',
            stepId: 'subagent-1-step-1',
            toolCallId: 'subagent-1-tool-1',
            toolName: 'read_file',
            status: 'completed',
            summary: 'found route',
          },
        },
        {
          type: 'subagent.completed',
          subagent: {
            id: 'subagent-1',
            summary: 'Found one RuntimeEvent route.',
            toolCallCount: 1,
            durationMs: 42,
          },
        },
      ];
      const state = events.reduce(
        (current, event) => eventReducer(current, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
        createInitialState(),
      );

      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={state.turns} onToggleReason={noop} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('Explore');
      expect(frame).toContain('Locate runtime event consumers');
      expect(frame).toContain('done!');
    });

    test('replays interleaved child tool lifecycles only inside the active Delegating group', () => {
      const events: RuntimeEvent[] = [
        {
          type: 'subagent.started',
          subagent: {
            id: 'interleaved-explore',
            role: 'explore',
            name: 'Inspect runtime files',
            concurrencyGroupId: 'interleaved-batch',
          },
        },
        {
          type: 'subagent.started',
          subagent: {
            id: 'interleaved-review',
            role: 'review',
            name: 'Review runtime behavior',
            concurrencyGroupId: 'interleaved-batch',
          },
        },
        {
          type: 'subagent.step',
          subagent: {
            id: 'interleaved-explore',
            stepId: 'interleaved-explore-step-1',
            toolCallId: 'interleaved-explore-tool-1',
            toolName: 'shell_execute',
            toolArgs: { command: 'ls -la' },
          },
        },
        {
          type: 'tool.queued',
          toolCallId: 'subagent-tool:interleaved-shell',
          name: 'shell_execute',
          args: { command: 'ls -la' },
        },
        { type: 'tool.started', toolCallId: 'subagent-tool:interleaved-shell' },
        {
          type: 'subagent.step',
          subagent: {
            id: 'interleaved-review',
            stepId: 'interleaved-review-step-1',
            toolCallId: 'interleaved-review-tool-1',
            toolName: 'read_file',
            toolArgs: { path: 'README.md' },
          },
        },
        {
          type: 'tool.queued',
          toolCallId: 'subagent-tool:interleaved-read',
          name: 'read_file',
          args: { path: 'README.md' },
        },
        { type: 'tool.started', toolCallId: 'subagent-tool:interleaved-read' },
        {
          type: 'tool.finished',
          toolCallId: 'subagent-tool:interleaved-shell',
          name: 'shell_execute',
          result: {
            ok: true,
            command: 'ls -la',
            exitCode: 0,
            stdout: 'README.md',
            stderr: '',
          },
        },
        {
          type: 'subagent.tool_result',
          subagent: {
            id: 'interleaved-explore',
            stepId: 'interleaved-explore-step-1',
            toolCallId: 'interleaved-explore-tool-1',
            toolName: 'shell_execute',
            status: 'completed',
            summary: 'listed workspace',
          },
        },
      ];
      const state = events.reduce(
        (current, event) => eventReducer(current, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
        createInitialState(),
      );

      const toolCards = state.turns
        .flatMap((turn) => turn.blocks)
        .filter((block) => block.kind === 'tool_card');
      expect(toolCards).toEqual([]);

      const { lastFrame } = render(
        <OutputAreaTestWrap running turns={state.turns} onToggleReason={noop} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('Delegating · 2 agents');
      expect(frame).toContain('Explore · Inspect runtime files');
      expect(frame).toContain('Review · Review runtime behavior');
      expect(frame).not.toContain('● tool');
      expect(frame).toContain('ls -la');
    });

    test('aggregates only RuntimeEvent siblings carrying the same dispatch identity', () => {
      const groupedEvents: RuntimeEvent[] = [
        {
          type: 'subagent.started',
          subagent: {
            id: 'grouped-explore',
            role: 'explore',
            name: 'Inspect the runtime',
            concurrencyGroupId: 'batch-runtime-1',
          },
        },
        {
          type: 'subagent.started',
          subagent: {
            id: 'grouped-review',
            role: 'review',
            name: 'Review the tests',
            concurrencyGroupId: 'batch-runtime-1',
          },
        },
      ];
      const groupedState = groupedEvents.reduce(
        (current, event) => eventReducer(current, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
        createInitialState(),
      );
      const groupedRender = render(
        <OutputAreaTestWrap running turns={groupedState.turns} onToggleReason={noop} />,
      );
      const groupedFrame = groupedRender.lastFrame() ?? '';

      expect(groupedFrame).toContain('Delegating · 2 agents');
      expect(groupedFrame).toContain('Explore · Inspect the runtime');
      expect(groupedFrame).toContain('Review · Review the tests');
      groupedRender.unmount();

      const sequentialEvents: RuntimeEvent[] = groupedEvents.map((event, index) => {
        if (event.type !== 'subagent.started') return event;
        const { concurrencyGroupId: _concurrencyGroupId, ...subagent } = event.subagent;
        return { type: 'subagent.started', subagent: { ...subagent, id: `sequential-${index}` } };
      });
      const sequentialState = sequentialEvents.reduce(
        (current, event) => eventReducer(current, { type: 'ACCEPT_PRESENTATION_ENVELOPE', event }),
        createInitialState(),
      );
      const sequentialRender = render(
        <OutputAreaTestWrap running turns={sequentialState.turns} onToggleReason={noop} />,
      );
      const sequentialFrame = sequentialRender.lastFrame() ?? '';

      expect(sequentialFrame).not.toContain('Delegating · 2 agents');
      expect(sequentialFrame).toContain('Explore · Inspect the runtime');
      expect(sequentialFrame).toContain('Review · Review the tests');
      sequentialRender.unmount();
    });

    test('renders user block with chevron prefix', () => {
      const blocks: OutputBlock[] = [{ id: 1, kind: 'user', content: 'Hello agent' }];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      expect(lastFrame()).toContain('❯ Hello agent');
    });

    test('renders text block', () => {
      const blocks: OutputBlock[] = [{ id: 1, kind: 'text', content: 'Response text' }];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      expect(lastFrame()).toContain('Response text');
    });

    test('hides reason blocks in output', () => {
      const blocks: OutputBlock[] = [
        { id: 1, kind: 'reason', content: 'Thinking about it...', folded: false },
      ];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      // Reason blocks are hidden from message list
      expect(lastFrame()).not.toContain('Thinking');
    });

    test('hides folded reason blocks in output', () => {
      const blocks: OutputBlock[] = [
        { id: 1, kind: 'reason', content: 'Hidden thoughts', folded: true },
      ];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      // Reason blocks are hidden from message list
      expect(lastFrame()).not.toContain('Thinking');
    });

    test('renders tool_card with running status', () => {
      const blocks: OutputBlock[] = [
        {
          id: 1,
          kind: 'tool_card',
          callId: 'c1',
          name: 'shell_execute',
          args: {},
          status: 'running',
          summary: '',
          preview: 'npm test',
        },
      ];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      const frame = lastFrame();
      expect(frame).toContain('Bash');
      expect(frame).toContain('npm test');
    });

    test('renders tool_card with done status, hides summary for success, shows elapsed', () => {
      const blocks: OutputBlock[] = [
        {
          id: 1,
          kind: 'tool_card',
          callId: 'c1',
          name: 'read_file',
          args: {},
          status: 'done',
          summary: 'OK',
          preview: 'foo.ts',
          elapsedMs: 1234,
          detail: 'Read foo.ts',
        },
      ];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      const frame = lastFrame();
      // Summary hidden for success
      expect(frame).not.toContain('OK');
      // Non-shell tools don't show elapsed time
      expect(frame).not.toContain('1.2s');
    });

    test('renders tool_card with error status and shows summary', () => {
      const blocks: OutputBlock[] = [
        {
          id: 1,
          kind: 'tool_card',
          callId: 'c1',
          name: 'shell_execute',
          args: {},
          status: 'error',
          summary: 'command not found',
          elapsedMs: 100,
        },
      ];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      const frame = lastFrame();
      expect(frame).toContain('command not found');
      expect(frame).toContain('1s');
    });

    test('renders tool_card with detail annotation', () => {
      const blocks: OutputBlock[] = [
        {
          id: 1,
          kind: 'tool_card',
          callId: 'c1',
          name: 'edit_file',
          args: {},
          status: 'done',
          summary: '',
          detail: '+3 -2',
        },
      ];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      const frame = lastFrame();
      expect(frame).toContain('+3 -2');
    });

    test('file_change block is rendered by tool_card, not OutputArea directly', () => {
      // sandbox 合并后 file_change 由 tool_card 渲染，BlockRenderer 返回 null
      const blocks: OutputBlock[] = [
        {
          id: 1,
          kind: 'file_change',
          changes: [{ path: 'src/a.ts', kind: 'add', linesAdded: 10 }],
        },
      ];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      // BlockRenderer 返回 null，OutputArea 输出为空
      expect(lastFrame()).toBe('');
    });

    test('approval block renders nothing (UI in Footer)', () => {
      const blocks: OutputBlock[] = [
        {
          id: 1,
          kind: 'approval',
          approval: fakeApproval({ command: 'npm publish' }),
        },
      ];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      // Approval UI is in Footer, output area returns null
      expect(lastFrame()).not.toContain('Awaiting approval');
      expect(lastFrame()).not.toContain('npm publish');
    });

    test('keeps running siblings visible while approval owns input', () => {
      const blocks: OutputBlock[] = [
        {
          id: 1,
          kind: 'tool_card',
          callId: 'shell-1',
          name: 'shell_execute',
          args: { command: 'find src -type f | sort' },
          status: 'running',
          summary: '',
          preview: 'find src -type f | sort',
        },
        {
          id: 2,
          kind: 'tool_summary',
          active: true,
          createdAt: Date.now() - 1000,
          totalElapsedMs: 1000,
          summaryLine: 'read 2 files',
          hasThought: false,
          tools: [
            {
              callId: 'read-1',
              name: 'read_file',
              args: { path: 'index.ts' },
              ok: false,
              summary: '',
              status: 'running',
            },
            {
              callId: 'read-2',
              name: 'read_file',
              args: { path: 'CLAUDE.md', start: 1, end: 60 },
              ok: false,
              summary: '',
              status: 'running',
            },
          ],
        },
      ];

      const { lastFrame } = render(
        <OutputAreaTestWrap running awaitingApproval turns={[{ blocks }]} onToggleReason={noop} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('Bash');
      expect(frame).toContain('find src -type f | sort');
      expect(frame).not.toContain('awaiting approval');
      expect(frame).not.toContain('Thought');
      expect(frame).toContain('index.ts');
      expect(frame).toContain('CLAUDE.md');
      expect(frame).not.toContain('等待工具结果');
    });

    test('shows dynamic blocks after the approval tool once approval wait is over', () => {
      const blocks: OutputBlock[] = [
        {
          id: 1,
          kind: 'tool_card',
          callId: 'shell-1',
          name: 'shell_execute',
          args: { command: 'find src -type f | sort' },
          status: 'running',
          summary: '',
          preview: 'find src -type f | sort',
        },
        {
          id: 2,
          kind: 'tool_summary',
          active: false,
          createdAt: Date.now() - 1000,
          totalElapsedMs: 1000,
          summaryLine: 'read 1 file',
          hasThought: false,
          tools: [
            {
              callId: 'read-1',
              name: 'read_file',
              args: { path: 'index.ts' },
              ok: false,
              summary: '',
              status: 'running',
            },
          ],
        },
      ];

      const { lastFrame } = render(
        <OutputAreaTestWrap running turns={[{ blocks }]} onToggleReason={noop} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('Bash');
      expect(frame).toContain('read 1 file');
      expect(frame).not.toContain('index.ts');
    });

    test('does not apply an execution-frontier filter to blocks already materialized by the reducer', () => {
      const runningShell: OutputBlock = {
        id: 1,
        kind: 'tool_card',
        callId: 'shell-1',
        name: 'shell_execute',
        args: { command: 'bun test' },
        status: 'running',
        summary: '',
        preview: 'bun test',
      };
      const queuedThought: OutputBlock = {
        id: 2,
        kind: 'tool_summary',
        active: true,
        createdAt: Date.now() - 3000,
        totalElapsedMs: 0,
        summaryLine: 'read 1 file, searched 2 file patterns',
        hasThought: false,
        tools: [
          {
            callId: 'read-1',
            name: 'read_file',
            args: { path: 'README.md' },
            ok: false,
            summary: '',
            status: 'queued',
          },
          {
            callId: 'search-1',
            name: 'search_files',
            args: { pattern: '*.ts' },
            ok: false,
            summary: '',
            status: 'queued',
          },
        ],
      };

      const { lastFrame, rerender } = render(
        <OutputAreaTestWrap
          running
          turns={[{ blocks: [runningShell, queuedThought] }]}
          onToggleReason={noop}
        />,
      );

      expect(lastFrame()).toContain('bun test');
      expect(lastFrame()).toContain('read 1 file');

      const startedThought: OutputBlock = {
        ...queuedThought,
        tools: [{ ...queuedThought.tools[0]!, status: 'running' }, queuedThought.tools[1]!],
      };
      rerender(
        <OutputAreaTestWrap
          running
          turns={[{ blocks: [runningShell, startedThought] }]}
          onToggleReason={noop}
        />,
      );

      expect(lastFrame()).toContain('read 1 file');
    });

    test('resolved approval block is rendered by tool_card, not OutputArea', () => {
      // sandbox 合并后 approval 由 tool_card + Footer 渲染，BlockRenderer 返回 null
      const blocks: OutputBlock[] = [
        {
          id: 1,
          kind: 'approval',
          approval: fakeApproval(),
          resolved: { action: 'approve', grant: 'same_command' },
        },
      ];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      // BlockRenderer 返回 null，OutputArea 输出为空
      expect(lastFrame()).toBe('');
    });

    test('denied approval block is rendered by tool_card, not OutputArea', () => {
      // sandbox 合并后 approval 由 tool_card + Footer 渲染，BlockRenderer 返回 null
      const blocks: OutputBlock[] = [
        {
          id: 1,
          kind: 'approval',
          approval: fakeApproval(),
          resolved: { action: 'reject' },
        },
      ];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      // BlockRenderer 返回 null，OutputArea 输出为空
      expect(lastFrame()).toBe('');
    });

    test('question block is rendered by tool_card, not OutputArea (unresolved)', () => {
      // sandbox 合并后 question 由 tool_card 渲染，BlockRenderer 返回 null
      const blocks: OutputBlock[] = [
        {
          id: 1,
          kind: 'question',
          question: fakeQuestion({ question: 'Continue?' }),
        },
      ];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      // BlockRenderer 返回 null，OutputArea 输出为空
      expect(lastFrame()).toBe('');
    });

    test('question block is rendered by tool_card, not OutputArea (resolved)', () => {
      // sandbox 合并后 question 由 tool_card 渲染，BlockRenderer 返回 null
      const blocks: OutputBlock[] = [
        {
          id: 1,
          kind: 'question',
          question: fakeQuestion(),
          resolved: 'Yes please',
        },
      ];
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[{ blocks }]} onToggleReason={noop} />,
      );
      // BlockRenderer 返回 null，OutputArea 输出为空
      expect(lastFrame()).toBe('');
    });

    test('renders empty when no blocks', () => {
      const { lastFrame } = render(
        <OutputAreaTestWrap running={false} turns={[]} onToggleReason={noop} />,
      );
      expect(lastFrame()).toBe('');
    });
  });
}
