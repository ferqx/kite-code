import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

for (const scenario of [
  {
    name: 'macOS first send keeps the titlebar and reply status stable through history handoff',
    runner: 'prompt-send-browser-runner.fixture.ts',
    args: ['--first-header'],
    env: {},
    completed: '"firstHeaderCases":3',
  },
  {
    name: 'the summary floats as needed and shares manual visibility across sessions and reloads',
    runner: 'prompt-send-browser-runner.fixture.ts',
    args: ['--summary-layout'],
    env: {},
    completed: '"summaryLayoutCases":1',
  },
  {
    name: 'queued and guided messages keep one continuous presentation across the original Run boundary',
    runner: 'prompt-send-browser-runner.fixture.ts',
    args: ['--guidance'],
    env: {},
    completed: '"guidanceCases":2',
  },
  {
    name: 'the former skill installer command submits as ordinary conversation text',
    runner: 'prompt-send-browser-runner.fixture.ts',
    args: ['--installer-text'],
    env: {},
    completed: '"installerTextCases":1',
  },
  {
    name: 'the composer executes compression once and preserves the next draft through the original result',
    runner: 'prompt-send-browser-runner.fixture.ts',
    args: ['--compression'],
    env: {},
    completed: '"compressionCases":1',
  },
  {
    name: 'the sending message clears its draft on the first visible frame and preserves later edits',
    runner: 'prompt-send-browser-runner.fixture.ts',
    args: ['--sending-only'],
    env: {},
    completed: '"passed":4',
  },
  {
    name: 'resending edits keeps one stable message as saved history replaces the original turn',
    runner: 'prompt-send-browser-runner.fixture.ts',
    args: ['--message-edit'],
    env: {},
    completed: '"messageEditCases":2',
  },
  {
    name: 'the ordinary composer supports /plan for existing and first messages',
    runner: 'prompt-send-browser-runner.fixture.ts',
    args: ['--plan'],
    env: {},
    completed: '"planCases":2',
  },
  {
    name: 'prompt references show compact rows and support keyboard and pointer selection',
    runner: 'prompt-send-browser-runner.fixture.ts',
    args: ['--references'],
    env: {},
    completed: '"referenceCases":2',
  },
  {
    name: 'tool icons and collapsed rows stay in place during paged receipt handoff',
    runner: 'native-live-tool-aggregation-browser-runner.fixture.ts',
    args: [],
    env: { KITE_AGGREGATION_SCENARIO: 'tool-motion', KITE_AGGREGATION_BASELINE: '' },
    completed: '"toolMotionCases":2',
  },
  {
    name: 'new Turns do not render saved messages, tools or attachment lists again',
    runner: 'prompt-send-browser-runner.fixture.ts',
    args: ['--history-isolation'],
    env: {},
    completed: '"historyIsolationCases":2',
  },
  {
    name: 'reply metadata appears once the final reply is confirmed even while hovering',
    runner: 'prompt-send-browser-runner.fixture.ts',
    args: ['--reply-metadata'],
    env: {},
    completed: '"replyMetadataCases":2',
  },
]) {
  test(scenario.name, async () => {
    const bundled = process.env.PLAYWRIGHT_BROWSERS_PATH || existsSync(chromium.executablePath());
    const child = Bun.spawn(
      [
        process.execPath,
        resolve(import.meta.dir, '..', scenario.runner),
        ...scenario.args,
        ...(bundled ? ['--bundled-chromium'] : []),
      ],
      {
        cwd: resolve(import.meta.dir, '../../../..'),
        env: { ...process.env, ...scenario.env, NODE_ENV: 'production' },
        stdout: 'pipe',
        stderr: 'pipe',
        signal: AbortSignal.timeout(150_000),
      },
    );
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(code, `${stdout}\n${stderr}`).toBe(0);
    expect(stdout).toContain(scenario.completed);
  }, 160_000);
}
