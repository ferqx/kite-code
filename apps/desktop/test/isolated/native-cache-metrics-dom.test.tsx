import { expect, test } from 'bun:test';
import { SessionPage } from '@kite-ai/ui/desktop';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { NativeExecutionObservation, NativeSelection } from '../../src/native-bridge';
import { useNativeCacheMetrics } from '../../src/native-cache-metrics';
import { NativeDisplayCache } from '../../src/native-display-cache';
import { prepareDesktopDom } from '../native-page-dom.fixture';

function fixture() {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const layout = prepareDesktopDom(dom),
    previous = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  return {
    dom,
    host,
    root,
    async close() {
      await act(async () => root.unmount());
      dom.window.close();
      layout();
      Object.assign(globalThis, previous);
    },
  };
}
function expectDefaultRate(host: HTMLElement) {
  const rate = host.querySelector('.composer-context-usage');
  expect(host.querySelector('.composer-cache-rate')).toBeNull();
  expect(rate?.getAttribute('aria-description')).toContain('暂无缓存用量数据');
}
const selection = (id = 's', viewSelection = 2) =>
  ({
    storeId: 'store',
    session: { id, workspaceId: 'w' },
    viewSelection,
  }) as NativeSelection;

type Usage = NonNullable<NativeSelection['sessionUsage']>;
const summary = (input: number, cached?: number): Usage => ({
  executionCount: 2,
  inputTokens: input,
  outputTokens: 40,
  missingInputCount: 0,
  missingOutputCount: 0,
  ...(cached === undefined ? {} : { cachedInputTokens: cached }),
});
function Harness({
  selected,
  executionObservation,
  generation = 1,
  historyEpoch = 0,
  suspended = false,
}: {
  selected: NativeSelection;
  executionObservation?: NativeExecutionObservation;
  generation?: number;
  historyEpoch?: number;
  suspended?: boolean;
}) {
  const facts = useNativeCacheMetrics({
    generation,
    selection: selected,
    executionObservation,
    historyEpoch,
    suspended,
    retry: () => {},
  });
  return (
    <SessionPage
      workspaces={[]}
      sessionLabel={selected.session.id}
      readingKey={selected.session.id}
      loading={false}
      connected
      connectionLabel="local"
      actions={{}}
      messages={[]}
      composer={{
        draft: '',
        onChange: () => {},
        active: false,
        stopping: false,
        disabled: false,
        cacheMetrics: facts.metrics,
      }}
    />
  );
}
const observation = (
  selected: NativeSelection,
  usage: Usage,
  patch: Partial<NativeExecutionObservation> = {},
): NativeExecutionObservation => ({
  generation: 1,
  storeId: selected.storeId,
  sessionId: selected.session.id,
  workspaceId: selected.session.workspaceId,
  viewSelection: selected.viewSelection!,
  historyEpoch: 0,
  observedCursor: '5',
  phase: 'fresh',
  session: selected.session,
  runs: [],
  executions: [],
  sessionUsage: usage,
  ...patch,
});
test('Core summary alone drives cache ratio independent of history, distinguishes zero and missing coverage without any reads', async () => {
  const f = fixture();
  const render = (usage?: Usage) =>
    act(async () => f.root.render(<Harness selected={{ ...selection(), sessionUsage: usage }} />));
  const desc = () =>
    f.host.querySelector('.composer-context-usage')?.getAttribute('aria-description');
  try {
    await render(summary(1800000, 1692000));
    expect(desc()).toContain('缓存命中率 94%');
    expect(desc()).toContain('1692000 / 1800000 tokens');
    await render({ ...summary(1800000), missingInputCount: 1 });
    expectDefaultRate(f.host);
    await render({
      executionCount: 62,
      inputTokens: 5245771,
      missingInputCount: 4,
      missingOutputCount: 4,
      reportedCache: {
        inputTokens: 5245771,
        cachedInputTokens: 5066940,
        executionCount: 58,
        missingCount: 4,
      },
    });
    expect(desc()).toContain('缓存命中率 97%');
    expect(desc()).not.toContain('58/62');
    expect(desc()).toContain('5066940 / 5245771 tokens');
    await render({
      executionCount: 2,
      inputTokens: 120,
      missingInputCount: 0,
      missingOutputCount: 1,
      reportedCache: { inputTokens: 20, cachedInputTokens: 0, executionCount: 1, missingCount: 1 },
    });
    expect(desc()).toContain('缓存命中率 0%');
    expect(desc()).toContain('0 / 20 tokens');
    await render({
      executionCount: 2,
      inputTokens: 120,
      missingInputCount: 0,
      missingOutputCount: 1,
      reportedCache: { inputTokens: 20, cachedInputTokens: 0, executionCount: 1, missingCount: 2 },
    });
    expectDefaultRate(f.host);
    await render(summary(100));
    expectDefaultRate(f.host);
    await render(summary(100, 0));
    expect(desc()).toContain('缓存命中率 0%');
    await render(undefined);
    expectDefaultRate(f.host);
  } finally {
    await f.close();
  }
});
test('new authoritative usage follows exact Store Session workspace generation epoch and cursor, rejects parent/fork prior or unavailable observations', async () => {
  const f = fixture(),
    s = { ...selection(), historyCursor: '4', sessionUsage: summary(100, 40) };
  const render = (
    selected: NativeSelection = s,
    executionObservation?: NativeExecutionObservation,
    generation = 1,
    historyEpoch = 0,
    suspended = false,
  ) =>
    act(async () =>
      f.root.render(
        <Harness {...{ selected, executionObservation, generation, historyEpoch, suspended }} />,
      ),
    );
  const desc = () =>
    f.host.querySelector('.composer-context-usage')?.getAttribute('aria-description');
  const latest = observation(s, summary(100, 90));
  try {
    await render(s, latest);
    expect(desc()).toContain('缓存命中率 90%');
    const partial = observation(s, {
      executionCount: 62,
      inputTokens: 5245771,
      missingInputCount: 4,
      missingOutputCount: 4,
      reportedCache: {
        inputTokens: 5245771,
        cachedInputTokens: 5066940,
        executionCount: 58,
        missingCount: 4,
      },
    });
    await render(s, partial);
    expect(desc()).toContain('缓存命中率 97%');
    expect(desc()).not.toContain('58/62');
    await render(s, { ...partial, sessionId: 'foreign' });
    expect(desc()).toContain('缓存命中率 40%');
    expect(desc()).not.toContain('58/62');
    for (const mismatch of [
      { sessionId: 'parent' },
      { storeId: 'foreign' },
      { workspaceId: 'other' },
      { viewSelection: 3 },
      { historyEpoch: 2 },
      { generation: 2 },
      { observedCursor: '3' },
    ]) {
      await render(s, { ...latest, ...mismatch });
      expect(desc()).toContain('缓存命中率 40%');
    }
    await render({ ...s, sessionUsage: undefined }, { ...latest, phase: 'unavailable' });
    expectDefaultRate(f.host);
    await render(s, { ...latest, sessionUsage: { ...summary(100), missingInputCount: 1 } });
    expectDefaultRate(f.host);
    const fork = {
      ...selection('fork', 3),
      forkOrigin: { sourceSessionId: 's', sourceUpperSeq: '900' },
      historyCursor: '5',
    };
    await render(fork, latest);
    expectDefaultRate(f.host);
    await render({ ...fork, sessionUsage: summary(100, 0) }, latest);
    expect(desc()).toContain('缓存命中率 0%');
    await render(s, latest, 1, 0, true);
    expectDefaultRate(f.host);
  } finally {
    await f.close();
  }
});
test('display snapshots bound both entry count and retained bytes, including replacement and LRU use', () => {
  const snapshots = new NativeDisplayCache<string>();
  for (let i = 0; i < 12; i++) snapshots.set(String(i), `value ${i}`);
  expect(snapshots.get('0')).toBe('value 0');
  snapshots.set('12', 'new');
  expect(snapshots.get('1')).toBeUndefined();
  expect(snapshots.get('0')).toBe('value 0');
  snapshots.clear();
  const large = 'x'.repeat(1_600_000);
  for (let i = 0; i < 6; i++) snapshots.set(String(i), large);
  expect(snapshots.get('0')).toBeUndefined();
  expect(snapshots.get('5')).toBe(large);
  snapshots.set('5', 'replacement');
  expect(snapshots.get('5')).toBe('replacement');
  snapshots.set('huge', 'x'.repeat(2_100_000));
  expect(snapshots.get('huge')).toBeUndefined();
});
