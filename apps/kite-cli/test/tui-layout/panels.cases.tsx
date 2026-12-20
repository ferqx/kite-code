import { describe, expect, test } from 'bun:test';
import { Box, Text } from 'ink';
import { render } from 'ink-testing-library';
import stringWidth from 'string-width';
import { activityDot } from '../../src/tui/components/activity-dot';
import HelpPanel from '../../src/tui/components/HelpPanel';
import MarkdownBlock, {
  groupLines,
  updateMarkdownParseCache,
} from '../../src/tui/components/MarkdownBlock';
import ModelSelector, { modelOptionId } from '../../src/tui/components/ModelSelector';
import StartupScreen from '../../src/tui/components/StartupScreen';
import DiffPreview from '../../src/tui/DiffPreview';
import Footer from '../../src/tui/Footer';
import Header, { formatHeaderWorkspace } from '../../src/tui/Header';
import StatsLine from '../../src/tui/StatsLine';
import StatusBar from '../../src/tui/StatusBar';
import type { FileChangeRecord } from '../../src/tui/types';
import { fakeRunStatus, fakeStatus, noop } from './fixture';

export function registerPanelsTests() {
  describe('activity marker', () => {
    test('uses a stable visible frame while active', () => {
      expect(activityDot(true)).toBe('● ');
      expect(activityDot(false)).toBe('  ');
    });
  });

  // ── Footer ──

  describe('Footer', () => {
    const footerProps = {
      status: fakeStatus(),
      running: false,
      thinkingVisible: true,
    };

    test('renders Footer with child content', () => {
      const { lastFrame } = render(
        <Footer {...footerProps}>
          <Text>child content</Text>
        </Footer>,
      );
      expect(lastFrame()).toContain('child content');
    });

    test('renders empty Box when no children', () => {
      const { lastFrame } = render(<Footer {...footerProps} />);
      // Placeholder footer renders an empty Box
      expect(typeof lastFrame()).toBe('string');
    });

    test('keeps Working while hiding stats behind blocking interaction content', () => {
      const { lastFrame } = render(
        <Footer {...footerProps} running interactionMode="accept_edits" hideGlobalStatus>
          <Text>blocking interaction</Text>
        </Footer>,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('blocking interaction');
      expect(frame).toContain('Working');
      expect(frame).not.toContain('claude-opus');
      expect(frame).not.toContain('[接受编辑]');
    });
  });

  // ── Header ──

  describe('Header', () => {
    test('renders the branded session startup card', () => {
      const { lastFrame } = render(
        <Header modelName="gpt-5.6" thinkingMode="low" workspace="/tmp/kite-code" columns={60} />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('──◆ Kite Code');
      expect(frame).toContain('gpt-5.6 low');
      expect(frame).not.toContain('/model');
      expect(frame).toContain('/tmp/kite-code');
      expect(frame).toContain('│ model');
      expect(frame).toContain('│ workspace');
      expect(frame).not.toContain('/\\_/\\');
      expect(frame).toContain('╭');
      expect(frame).toContain('╰');
    });

    test('uses a six-row rounded startup header', () => {
      const { lastFrame } = render(
        <Header modelName="gpt-5.6" thinkingMode="low" workspace="/tmp/kite-code" columns={60} />,
      );
      expect(lastFrame()?.split('\n')).toHaveLength(6);
    });

    test('caps the startup card at 60 columns on wide terminals', () => {
      const { lastFrame } = render(
        <Header modelName="gpt-5.6" thinkingMode="low" workspace="/tmp/kite-code" columns={120} />,
      );
      expect(
        lastFrame()
          ?.split('\n')
          .every((line) => stringWidth(line) <= 60),
      ).toBe(true);
    });

    test('contracts the home directory in the workspace snapshot', () => {
      expect(formatHeaderWorkspace('/Users/test/Code/ai/kite-code', '/Users/test')).toBe(
        '~/Code/ai/kite-code',
      );
    });

    test('hides secondary model details on narrow terminals', () => {
      const { lastFrame } = render(
        <Header
          modelName="gpt-5.6"
          thinkingMode="low"
          workspace="/a/very/long/workspace/path/kite-code"
          columns={36}
        />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('gpt-5.6');
      expect(frame).not.toContain(' low');
      expect(frame).not.toContain('/model');
      expect(frame).toContain('…');
      expect(frame.split('\n').every((line) => stringWidth(line) <= 36)).toBe(true);
    });

    test('hides thinking mode only when model configuration disables reasoning', () => {
      const { lastFrame } = render(
        <Header
          modelName="gpt-5.6"
          thinkingMode="low"
          reasoningEnabled={false}
          workspace="/tmp/kite-code"
          columns={60}
        />,
      );
      expect(lastFrame()).not.toContain(' low');
    });
  });

  // ── StatusBar ──

  describe('StatusBar', () => {
    test('shows only Working during the working phase', () => {
      const { lastFrame } = render(
        <StatusBar runStatus={fakeRunStatus({ phase: 'working', verb: 'Running' })} running />,
      );
      const frame = lastFrame() ?? '';
      expect(frame).toContain('Working');
      expect(frame).not.toContain('Running');
      expect(frame).not.toContain('Building');
    });

    test('does not expose tool details or elapsed time during the working phase', () => {
      const { lastFrame } = render(
        <StatusBar
          runStatus={fakeRunStatus({
            phase: 'working',
            verb: 'Locating',
            elapsedMs: 28_000,
            runTokenDelta: 189,
          })}
          running
        />,
      );
      const frame = lastFrame() ?? '';
      expect(frame).toContain('Working');
      expect(frame).not.toContain('Locating');
      expect(frame).not.toContain('28s');
      // Tool detail and duration live in blocks, not in the status line
      expect(frame).not.toContain('StatusBar');
    });

    test('status bar hides when idle and not planning', () => {
      const { lastFrame } = render(
        <StatusBar
          runStatus={fakeRunStatus({ phase: 'thinking', verb: 'Planning' })}
          running={false}
        />,
      );
      // StatusBar returns null when idle and not in a special phase
      const frame = lastFrame() ?? '';
      expect(frame).not.toContain('Shift+Tab');
      expect(frame).not.toContain('*');
    });

    test('status bar is single row', () => {
      const { lastFrame } = render(<StatusBar runStatus={fakeRunStatus()} running />);
      const lines = lastFrame()?.split('\n').filter(Boolean);
      expect(lines?.length).toBe(1);
    });

    test('shows Cancelling while a durable cancel command is pending', () => {
      const { lastFrame } = render(
        <StatusBar
          runStatus={{
            phase: 'working',
            verb: 'Cancelling',
            tone: 'warning',
            elapsedMs: 0,
            runTokenDelta: 0,
            retry: null,
            waiting: null,
          }}
          running={true}
        />,
      );
      expect(lastFrame()).toContain('Cancelling');
    });

    test('shows required background waiting instead of active model work', () => {
      const { lastFrame } = render(
        <StatusBar
          runStatus={fakeRunStatus({
            phase: 'working',
            verb: 'Waiting',
            note: 'background results',
            waiting: 'background',
          })}
          running
        />,
      );
      expect(lastFrame()).toContain('Waiting · background results');
      expect(lastFrame()).not.toContain('Working');
    });
  });

  describe('StatsLine', () => {
    test('shows model name', () => {
      const status = fakeStatus({ modelName: 'gpt-5' });
      const { lastFrame } = render(<StatsLine status={status} running />);
      expect(lastFrame()).toContain('gpt-5');
    });

    test('shows thinking mode', () => {
      const status = fakeStatus({
        modelProvider: 'deepseek',
        thinkingMode: 'detailed',
      });
      const { lastFrame } = render(<StatsLine status={status} running />);
      expect(lastFrame()).toContain('detailed');
    });

    test('shows thinking mode for a compatible or custom provider route', () => {
      const status = fakeStatus({
        modelProvider: 'openai_compatible',
        modelName: 'deepseek-v4-flash',
        thinkingMode: 'high',
      });
      const { lastFrame } = render(<StatsLine status={status} running />);
      expect(lastFrame()).toContain('deepseek-v4-flash high');
    });

    test('hides thinking mode when model configuration explicitly disables reasoning', () => {
      const status = fakeStatus({ thinkingMode: 'high', reasoningEnabled: false });
      const { lastFrame } = render(<StatsLine status={status} running />);
      expect(lastFrame()).not.toContain('high');
    });

    test('shows thinking mode without effort: prefix', () => {
      const status = fakeStatus({
        modelProvider: 'deepseek',
        thinkingMode: 'medium',
      });
      const { lastFrame } = render(<StatsLine status={status} running />);
      // Should show just "medium" without "effort: " prefix
      expect(lastFrame()).not.toContain('effort:');
      expect(lastFrame()).toContain('medium');
    });

    test('shows plan mode info when planMode=true', () => {
      const status = fakeStatus();
      const { lastFrame } = render(<StatsLine status={status} planMode running />);
      const frame = lastFrame();
      // Only Shift+Tab hint in StatsLine; plan name moved to InputLine top separator
      expect(frame).toContain('Shift+Tab to exit');
      expect(frame).not.toContain('Plan');
    });

    test('shows cache hit rate', () => {
      const status = fakeStatus({
        modelProvider: 'deepseek',
        cacheHitTokens: 75,
        cacheMissTokens: 25,
        totalTokens: 1200,
      });
      const { lastFrame } = render(<StatsLine status={status} running />);
      expect(lastFrame()).toContain('75% cache');
    });

    test('shows token count formatted', () => {
      const status = fakeStatus({ totalTokens: 10000 });
      const { lastFrame } = render(<StatsLine status={status} running />);
      expect(lastFrame()).toContain('10.0k');
    });

    test('shows [Auto] for auto mode in the English fallback locale', () => {
      const status = fakeStatus();
      const { lastFrame } = render(<StatsLine status={status} running interactionMode="auto" />);
      expect(lastFrame()).toContain('[Auto]');
    });

    test('shows [Full access] for full mode in the English fallback locale', () => {
      const status = fakeStatus();
      const { lastFrame } = render(<StatsLine status={status} running interactionMode="full" />);
      expect(lastFrame()).toContain('[Full access]');
    });

    test('shows no label for accept_edits mode (default)', () => {
      const status = fakeStatus();
      const { lastFrame } = render(
        <StatsLine status={status} running interactionMode="accept_edits" />,
      );
      expect(lastFrame()).not.toContain('[安全]');
      expect(lastFrame()).not.toContain('[完全]');
      expect(lastFrame()).not.toContain('[自动审批]');
      expect(lastFrame()).not.toContain('[完全权限]');
    });

    test('does not infer context percentage from a known model name', () => {
      const status = fakeStatus({
        modelProvider: 'deepseek',
        modelName: 'deepseek-v4-flash',
        totalTokens: 39321,
      });
      const { lastFrame } = render(<StatsLine status={status} running />);
      const frame = lastFrame() ?? '';
      expect(frame).not.toMatch(/\d+% context/);
      expect(frame).toContain('39.3k');
    });

    test('falls back to absolute token count when model has no contextWindow', () => {
      const status = fakeStatus({
        modelProvider: 'anthropic',
        modelName: 'claude-opus',
        totalTokens: 10000,
      });
      const { lastFrame } = render(<StatsLine status={status} running />);
      // claude-opus is not in default models, so no contextWindow — falls back to absolute
      expect(lastFrame()).toContain('10.0k');
    });

    test('uses the Core context estimate instead of cumulative usage when utilization is unknown', () => {
      const status = fakeStatus({
        totalTokens: 11_500,
        contextSnapshot: {
          estimate: {
            systemTokens: 5_000,
            toolSchemaTokens: 4_000,
            transcriptTokens: 16_824,
            summaryTokens: 0,
            dynamicRuntimeTokens: 200,
            framingTokens: 100,
            totalInputTokens: 26_124,
          },
          status: 'unknown',
        },
      });
      const { lastFrame } = render(<StatsLine status={status} running />);
      expect(lastFrame()).toContain('26.1k');
      expect(lastFrame()).not.toContain('11.5k');
    });

    test('shows context utilization only from the Core snapshot', () => {
      const status = fakeStatus({
        totalTokens: 10_000,
        contextSnapshot: {
          estimate: {
            systemTokens: 100,
            toolSchemaTokens: 100,
            transcriptTokens: 7_000,
            summaryTokens: 0,
            dynamicRuntimeTokens: 100,
            framingTokens: 200,
            totalInputTokens: 7_500,
          },
          usableInputTokens: 10_000,
          utilization: 0.75,
          status: 'warning',
        },
      });
      const { lastFrame } = render(<StatsLine status={status} running />);
      expect(lastFrame()).toContain('75% context');
      expect(lastFrame()).not.toContain('10.0k');
    });

    test('does not show a historical compaction reduction percentage', () => {
      const status = fakeStatus({
        totalTokens: 11_500,
        contextSnapshot: {
          estimate: {
            systemTokens: 100,
            toolSchemaTokens: 100,
            transcriptTokens: 8_500,
            summaryTokens: 200,
            dynamicRuntimeTokens: 100,
            framingTokens: 100,
            totalInputTokens: 9_100,
          },
          usableInputTokens: 10_000,
          utilization: 0.91,
          status: 'compact_due',
          inputTokensBefore: 100_000,
          inputTokensAfter: 9_000,
        },
      });
      const { lastFrame } = render(<StatsLine status={status} running />);
      expect(lastFrame()).not.toContain('compacted');
    });

    test('does not show ro/rw indicator (workspace access always write)', () => {
      const status = fakeStatus({ workspaceAccess: 'write' });
      const { lastFrame } = render(<StatsLine status={status} running />);
      expect(lastFrame()).not.toContain('ro');
      expect(lastFrame()).not.toContain('rw');
    });
  });

  // ── DiffPreview ──

  describe('DiffPreview', () => {
    test('renders header and file changes', () => {
      const changes: FileChangeRecord[] = [
        { path: 'src/foo.ts', kind: 'add', linesAdded: 5 },
        { path: 'src/bar.ts', kind: 'delete', linesRemoved: 3 },
      ];
      const { lastFrame } = render(<DiffPreview changes={changes} />);
      const frame = lastFrame();
      expect(frame).toContain('File Changes');
      expect(frame).toContain('+ src/foo.ts');
      expect(frame).toContain('- src/bar.ts');
    });

    test('shows edit prefix for edit kind', () => {
      const changes: FileChangeRecord[] = [
        { path: 'src/baz.ts', kind: 'edit', linesAdded: 2, linesRemoved: 1 },
      ];
      const { lastFrame } = render(<DiffPreview changes={changes} />);
      expect(lastFrame()).toContain('~ src/baz.ts');
    });

    test('renders empty string for empty changes array', () => {
      const { lastFrame } = render(<DiffPreview changes={[]} />);
      expect(lastFrame()).toBe('');
    });
  });

  // ── MarkdownBlock ──

  describe('MarkdownBlock', () => {
    test('renders plain text', () => {
      const { lastFrame } = render(<MarkdownBlock content="Hello world" />);
      expect(lastFrame()).toContain('Hello world');
    });

    test('renders # heading', () => {
      const { lastFrame } = render(<MarkdownBlock content="# Title" />);
      expect(lastFrame()).toContain('Title');
    });

    test('renders ## heading with dashes', () => {
      const { lastFrame } = render(<MarkdownBlock content="## Section" />);
      expect(lastFrame()).toContain('── Section ──');
    });

    test('renders ### heading', () => {
      const { lastFrame } = render(<MarkdownBlock content="### Subsection" />);
      expect(lastFrame()).toContain('Subsection');
    });

    test('renders list items with bullet', () => {
      const { lastFrame } = render(<MarkdownBlock content="- item one\n- item two" />);
      const frame = lastFrame();
      expect(frame).toContain('item one');
      expect(frame).toContain('item two');
    });

    test('renders blockquote', () => {
      const { lastFrame } = render(<MarkdownBlock content="> quoted text" />);
      expect(lastFrame()).toContain('quoted text');
    });

    test('renders code block with lang label and line prefix', () => {
      const { lastFrame } = render(
        <MarkdownBlock content={'```ts\nconst x = 1;\nreturn x;\n```'} />,
      );
      const frame = lastFrame();
      expect(frame).toContain('┌─ ts ─');
      expect(frame).toContain('const x = 1');
    });

    test('renders empty lines as spacing', () => {
      const { lastFrame } = render(<MarkdownBlock content="line1\n\nline3" />);
      const lines = lastFrame()?.split('\n');
      // There should be content on multiple lines
      expect(lines?.some((l) => l.includes('line1'))).toBe(true);
      expect(lines?.some((l) => l.includes('line3'))).toBe(true);
    });

    test('renders inline bold', () => {
      const { lastFrame } = render(<MarkdownBlock content="normal **bold** text" />);
      expect(lastFrame()).toContain('bold');
      expect(lastFrame()).toContain('normal');
    });

    test('renders inline code', () => {
      const { lastFrame } = render(<MarkdownBlock content="use `code` here" />);
      expect(lastFrame()).toContain('code');
    });

    test('renders nested unordered list with indentation', () => {
      const { lastFrame } = render(<MarkdownBlock content="- one\n  - nested" />);
      expect(lastFrame()).toContain('nested');
    });

    test('renders task list checkbox', () => {
      const { lastFrame } = render(<MarkdownBlock content="- [x] done" />);
      expect(lastFrame()).toContain('done');
    });

    test('renders blockquote with left bar', () => {
      const { lastFrame } = render(<MarkdownBlock content="> quote" />);
      expect(lastFrame()).toContain('quote');
    });

    test('renders code block top border across full width', () => {
      const { lastFrame } = render(<MarkdownBlock content={'```ts\nx\n```'} />);
      expect(lastFrame()).toContain('┌─ ts ─');
    });

    test('keeps earlier Markdown components stable while the tail grows', () => {
      const view = render(<MarkdownBlock content={'# Result\n\nFirst paragraph'} />);
      view.rerender(
        <MarkdownBlock
          content={
            '# Result\n\nFirst paragraph\n\n- item one\n- item two\n\n```ts\nconst x = 1\n```'
          }
        />,
      );

      const frame = view.lastFrame();
      expect(frame).toContain('Result');
      expect(frame).toContain('First paragraph');
      expect(frame).toContain('item one');
      expect(frame).toContain('item two');
      expect(frame).toContain('┌─ ts ─');
      expect(frame).toContain('const x = 1');
    });

    test('incremental parsing preserves completed prefix group identities', () => {
      const first = updateMarkdownParseCache(
        undefined,
        '# Result\n\nFirst paragraph\n\nSecond paragraph',
      );
      const next = updateMarkdownParseCache(
        first,
        '# Result\n\nFirst paragraph\n\nSecond paragraph grows',
      );

      expect(next.groups.slice(0, -1)).toEqual(first.groups.slice(0, -1));
      expect(next.groups[0]).toBe(first.groups[0]);
      expect(next.groups[1]).toBe(first.groups[1]);
      expect(next.groups[2]).toBe(first.groups[2]);
      expect(next.groups.at(-1)).not.toBe(first.groups.at(-1));
    });

    test('incremental parsing reparses the tail when a pipe row becomes a table', () => {
      const first = updateMarkdownParseCache(undefined, 'Intro\n\n| Name | Value |');
      const next = updateMarkdownParseCache(
        first,
        'Intro\n\n| Name | Value |\n| --- | --- |\n| streaming | stable |',
      );

      expect(next.groups[0]).toBe(first.groups[0]);
      expect(next.groups.at(-1)).toMatchObject({
        kind: 'table',
        startIndex: 2,
      });
    });

    test('promotes a growing pipe sequence into one table component', () => {
      const view = render(<MarkdownBlock content="| Name | Value |" />);
      view.rerender(
        <MarkdownBlock content={'| Name | Value |\n| --- | --- |\n| streaming | stable |'} />,
      );

      const frame = view.lastFrame();
      expect(frame).toContain('Name');
      expect(frame).toContain('Value');
      expect(frame).toContain('streaming');
      expect(frame).toContain('stable');
    });

    test('renders inline Markdown as visible table-cell text', () => {
      const { lastFrame } = render(
        <MarkdownBlock
          content={
            '| 任务 | 改动范围 | 工作量 |\n| --- | --- | --- |\n| **A1. web\\_search 工具** | 新增 `web-search.ts`，通过 **MCP** 搜索。 | 中 |'
          }
        />,
      );

      const frame = lastFrame() ?? '';
      expect(frame).toContain('A1. web_search 工具');
      expect(frame).toContain('新增 web-search.ts，通过 MCP 搜索。');
      expect(frame).not.toContain('**');
      expect(frame).not.toContain('`');
      expect(frame).not.toContain('\\_');
    });

    test('keeps escaped and code-span pipes inside their table cells', () => {
      const { lastFrame } = render(
        <MarkdownBlock
          content={'| A | B |\n| --- | --- |\n| x \\| y | first |\n| `left | right` | second |'}
          maxWidth={80}
        />,
      );

      const lines = lastFrame()?.split('\n') ?? [];
      expect(lines).toContain('│ x | y        │ first  │');
      expect(lines).toContain('│ left | right │ second │');
      expect(lines.every((line) => (line.match(/│/g)?.length ?? 0) <= 3)).toBe(true);
    });

    test('keeps tables within the Markdown container width', () => {
      const { lastFrame } = render(
        <MarkdownBlock
          content={'| Header | Value |\n| --- | --- |\n| abcdefghijklmnop | 1234567890 |'}
          maxWidth={20}
        />,
      );

      const lines = lastFrame()?.split('\n') ?? [];
      expect(lines.length).toBeGreaterThan(5);
      expect(lines.every((line) => stringWidth(line) <= 20)).toBe(true);
    });

    test('keeps wide graphemes inside one-column cells in an extremely narrow table', () => {
      const { lastFrame } = render(
        <MarkdownBlock content={'| 一 | B |\n| --- | --- |\n| 汉 | 👨‍👩‍👧‍👦 |'} maxWidth={9} />,
      );

      const lines = lastFrame()?.split('\n') ?? [];
      expect(lines.every((line) => stringWidth(line) <= 9)).toBe(true);
      expect(new Set(lines.map((line) => stringWidth(line))).size).toBe(1);
      expect(lastFrame()).toContain('…');
    });

    test('preserves table link destinations and Unicode border alignment', () => {
      const { lastFrame } = render(
        <MarkdownBlock
          content={
            '| 名称 | 值 |\n| --- | --- |\n| **文档** | [打开](https://example.com) |\n| emoji | 👨‍👩‍👧‍👦 é |'
          }
          maxWidth={50}
        />,
      );

      const lines = lastFrame()?.split('\n') ?? [];
      expect(lastFrame()).toContain('打开 (https://example.com)');
      expect(new Set(lines.map((line) => stringWidth(line))).size).toBe(1);
    });

    test('groups consecutive plain lines into logical paragraphs', () => {
      expect(groupLines(['first line', 'continued line', '', 'second paragraph'])).toEqual([
        {
          kind: 'paragraph',
          lines: ['first line', 'continued line'],
          startIndex: 0,
        },
        { kind: 'single', line: '', index: 2 },
        {
          kind: 'paragraph',
          lines: ['second paragraph'],
          startIndex: 3,
        },
      ]);
    });

    test('renders a multi-line paragraph through one text node while preserving line breaks', () => {
      const { lastFrame } = render(
        <MarkdownBlock content={'first **bold** line\nsecond `code` line\nthird line'} />,
      );

      expect(lastFrame()?.split('\n')).toEqual([
        'first bold line',
        'second code line',
        'third line',
      ]);
    });

    test('keeps paragraph boundaries around Markdown structures', () => {
      expect(
        groupLines([
          'intro',
          'continues',
          '',
          '- item',
          '',
          '| A | B |',
          '| --- | --- |',
          '| 1 | 2 |',
          '',
          'outro',
        ]).map((group) => group.kind),
      ).toEqual(['paragraph', 'single', 'list', 'single', 'table', 'single', 'paragraph']);
    });

    test('grows table, code, list, and quote components by stable child rows', () => {
      const view = render(
        <MarkdownBlock
          content={
            '| Name | Value |\n| --- | --- |\n| first | one |\n\n```ts\nconst one = 1\n```\n\n- first\n\n> first'
          }
        />,
      );
      view.rerender(
        <MarkdownBlock
          content={
            '| Name | Value |\n| --- | --- |\n| first | one |\n| second | two |\n\n```ts\nconst one = 1\nconst two = 2\n```\n\n- first\n- second\n\n> first\n> second'
          }
        />,
      );

      const frame = view.lastFrame();
      expect(frame).toContain('first');
      expect(frame).toContain('second');
      expect(frame).toContain('const one = 1');
      expect(frame).toContain('const two = 2');
      expect(frame?.match(/•/g)).toHaveLength(2);
      expect(frame?.match(/▎/g)).toHaveLength(2);
    });

    test('reflows all table rows when a new cell expands a column width', () => {
      const view = render(
        <MarkdownBlock content={'| A | B |\n| --- | --- |\n| x | y |'} maxWidth={80} />,
      );
      view.rerender(
        <MarkdownBlock
          content={'| A | B |\n| --- | --- |\n| x | y |\n| much-longer-value | z |'}
          maxWidth={80}
        />,
      );

      const lines = view.lastFrame()?.split('\n') ?? [];
      expect(lines.some((line) => line.includes('much-longer-value'))).toBe(true);
      expect(lines.filter((line) => line.startsWith('│'))).toHaveLength(3);
    });
  });

  // ── HelpPanel ──

  describe('HelpPanel', () => {
    test('renders title and sections', () => {
      const { lastFrame } = render(<HelpPanel onClose={noop} />);
      const frame = lastFrame();
      expect(frame).toContain('── Help');
      expect(frame).not.toContain('◆ Kite Code');
      expect(frame).toContain('Shortcuts');
      expect(frame).toContain('Slash commands');
    });

    test('shows key bindings', () => {
      const { lastFrame } = render(<HelpPanel onClose={noop} />);
      const frame = lastFrame();
      expect(frame).toContain('Ctrl+C');
      expect(frame).toContain('Interrupt a run / exit on the second press');
    });

    test('uses the shared command metadata for complete and accurate help', () => {
      const { lastFrame } = render(<HelpPanel onClose={noop} />);
      const frame = lastFrame() ?? '';

      expect(frame).toContain('/context');
      expect(frame).toContain('/rewind');
      expect(frame).toContain('/export');
      expect(frame).toContain('accept_edits/auto');
      expect(frame).not.toContain('ask/auto');
    });

    test('shows full for the restricted-token backend in development mode', () => {
      const { lastFrame } = render(
        <HelpPanel onClose={noop} sandboxBackend="windows_restricted_token" />,
      );
      const frame = lastFrame() ?? '';

      expect(frame).toContain('accept_edits/auto');
      expect(frame).toContain('accept_edits/auto/full');
    });

    test('shows close hint', () => {
      const { lastFrame } = render(<HelpPanel onClose={noop} />);
      expect(lastFrame()).toContain('Esc Close');
    });
  });

  // ── ModelSelector ──

  describe('ModelSelector', () => {
    const modelProjection = [
      { provider: 'deepseek', name: 'deepseek-chat', isDefault: false },
      { provider: 'deepseek', name: 'deepseek-v4-flash', isDefault: true },
    ];

    test('renders title and model list', () => {
      const { lastFrame } = render(
        <ModelSelector
          currentModel="deepseek-chat"
          currentProvider="deepseek"
          models={modelProjection}
          onSelect={noop}
          onClose={noop}
        />,
      );
      const frame = lastFrame();
      expect(frame).toContain('── Select model');
      expect(frame).not.toContain('◆ Kite Code');
      expect(frame).toContain('Select model');
      expect(frame).toContain('deepseek-v4-flash');
    });

    test('marks the current model in the fixed status column', () => {
      const { lastFrame } = render(
        <ModelSelector
          currentModel="deepseek-v4-flash"
          currentProvider="deepseek"
          models={modelProjection}
          onSelect={noop}
          onClose={noop}
        />,
      );
      expect(lastFrame()).toContain('当前');
    });

    test('keeps a short list compact within the available overlay space', () => {
      const { lastFrame } = render(
        <Box flexDirection="column" height={20}>
          <ModelSelector
            currentModel="model-a"
            currentProvider="provider"
            models={[
              { provider: 'provider', name: 'model-a', isDefault: true },
              { provider: 'provider', name: 'model-b', isDefault: false },
            ]}
            onSelect={noop}
            onClose={noop}
          />
        </Box>,
      );
      const lines = (lastFrame() ?? '').split('\n');
      const lastModelIndex = lines.findIndex((line) => line.includes('model-b'));
      const shortcutIndex = lines.findIndex((line) => line.includes('↑↓ Navigate'));

      expect(lastModelIndex).toBeGreaterThan(-1);
      expect(shortcutIndex).toBeGreaterThan(lastModelIndex);
      expect(
        lines.slice(lastModelIndex + 1, shortcutIndex).filter((line) => line.trim() === ''),
      ).toHaveLength(1);
    });

    test('distinguishes same-named models from different providers', () => {
      const models = [
        { provider: 'deepseek', name: 'deepseek-v4-flash', isDefault: true },
        { provider: 'gateway', name: 'deepseek-v4-flash', isDefault: false },
      ];
      expect(new Set(models.map(modelOptionId)).size).toBe(models.length);

      const { lastFrame } = render(
        <ModelSelector
          currentModel="deepseek-v4-flash"
          currentProvider="gateway"
          models={models}
          onSelect={noop}
          onClose={noop}
        />,
      );
      const frame = lastFrame() ?? '';
      expect(frame).toContain('deepseek');
      expect(frame).toContain('gateway');
      expect(frame).toContain('deepseek-v4-flash');
      expect(frame).not.toContain('default');
      expect(frame).toContain('当前');
      const lines = frame.split('\n');
      const deepseekLine = lines.findIndex((line) => line.trim() === 'deepseek');
      const gatewayLine = lines.findIndex((line) => line.trim() === 'gateway');
      const deepseekModelLine = lines[deepseekLine + 1] ?? '';
      const gatewayModelLine = lines[gatewayLine + 1] ?? '';
      expect(deepseekModelLine).toContain('deepseek-v4-flash');
      expect(lines[deepseekLine]?.indexOf('deepseek')).toBe(
        deepseekModelLine.indexOf('deepseek-v4-flash'),
      );
      expect(lines[gatewayLine - 1]?.trim()).toBe('');
      expect(gatewayModelLine).toContain('deepseek-v4-flash');
      expect(lines[gatewayLine]?.indexOf('gateway')).toBe(
        gatewayModelLine.indexOf('deepseek-v4-flash'),
      );
    });

    test('keeps model navigation reversible after scrolling through provider groups', async () => {
      const models = Array.from({ length: 20 }, (_, index) => ({
        provider: `provider-${Math.floor(index / 2)}`,
        name: `model-${index}`,
        isDefault: false,
      }));
      const selected: string[] = [];
      const { lastFrame, stdin } = render(
        <ModelSelector
          currentModel="model-0"
          currentProvider="provider-0"
          models={models}
          onSelect={(model) => {
            selected.push(model.name);
          }}
          onClose={noop}
        />,
      );

      for (let index = 0; index < 19; index++) stdin.write('\u001b[B');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(lastFrame()).toContain('model-19');
      stdin.write('\r');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(selected).toEqual(['model-19']);

      const secondSelection: string[] = [];
      const secondRender = render(
        <ModelSelector
          currentModel="model-0"
          currentProvider="provider-0"
          models={models}
          onSelect={(model) => {
            secondSelection.push(model.name);
          }}
          onClose={noop}
        />,
      );
      for (let index = 0; index < 19; index++) secondRender.stdin.write('\u001b[B');
      for (let index = 0; index < 19; index++) secondRender.stdin.write('\u001b[A');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(secondRender.lastFrame()).toContain('provider-0');
      secondRender.stdin.write('\r');
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(secondSelection).toEqual(['model-0']);
    });

    test('shows navigation hints', () => {
      const { lastFrame } = render(
        <ModelSelector
          currentModel="deepseek-v4"
          currentProvider="deepseek"
          models={modelProjection}
          onSelect={noop}
          onClose={noop}
        />,
      );
      expect(lastFrame()).toContain('Navigate');
      expect(lastFrame()).toContain('Esc Close');
    });
  });

  // ── StartupScreen ──

  describe('StartupScreen', () => {
    test('renders banner and model info', () => {
      const { lastFrame } = render(
        <StartupScreen modelName="claude-opus" workspace="/tmp/test-project" />,
      );
      const frame = lastFrame();
      expect(frame).toContain('kite code');
      expect(frame).toContain('claude-opus');
    });

    test('shows project name from workspace path', () => {
      const { lastFrame } = render(
        <StartupScreen modelName="deepseek" workspace="/tmp/my-project" />,
      );
      expect(lastFrame()).toContain('my-project');
    });

    test('shows workspace path', () => {
      const { lastFrame } = render(
        <StartupScreen modelName="gpt-4o" workspace="/tmp/my-project" />,
      );
      expect(lastFrame()).toContain('/tmp/my-project');
    });

    test('shows help tips', () => {
      const { lastFrame } = render(<StartupScreen modelName="claude" workspace="/tmp/ws" />);
      const frame = lastFrame();
      expect(frame).toContain('Type your task and press Enter to start');
      expect(frame).toContain('/help');
    });
  });
}
