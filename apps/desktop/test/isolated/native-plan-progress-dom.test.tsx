import { expect, test } from 'bun:test';
import { PlanExecutionProgress } from '@kite-ai/ui/desktop';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { NativeBridge, NativeRequest, NativeSelection } from '../../src/native-bridge';
import { useNativePlanProgress } from '../../src/native-plan-progress';
import type {
  NativePlanProgress,
  NativePlanProgressResult,
} from '../../src/native-plan-progress-bridge';
import type { NativeRunFact } from '../../src/tool-messages-bridge';
import { prepareDesktopDom } from '../native-page-dom.fixture';

test('the summary retains verified steps during interruption and loads settled steps when reopened', async () => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const restore = prepareDesktopDom(dom);
  const globals = {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const originals = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  Object.assign(globalThis, globals);
  const root = createRoot(document.getElementById('root')!);
  const plan: NativePlanProgress = {
    planId: 'p',
    digest: 'digest',
    version: 1,
    reviewExecutionId: 'original-review',
    title: '原计划',
    steps: [
      { id: 'one', title: '核对内容', status: 'running' },
      { id: 'two', title: '检查回执', status: 'pending' },
    ],
  };
  const terminal = {
    ...plan,
    steps: [
      { ...plan.steps[0]!, status: 'failed' as const },
      { ...plan.steps[1]!, status: 'completed' as const },
    ],
  };
  let live: (() => void) | undefined;
  let historical: (() => void) | undefined;
  let historyReads = 0;
  const bridge = {
    async request(request: NativeRequest) {
      if (request.method !== 'planning.progress') throw Error('wrong request');
      const result: NativePlanProgressResult = {
        kind: 'planning.progress',
        storeId: 'store',
        sessionId: 'session',
        runId: request.runId,
        plans: [request.history ? terminal : plan],
      };
      if (request.history && historyReads++ === 0)
        throw Error('fixture_history_temporarily_unavailable');
      return new Promise<NativePlanProgressResult>((resolve) => {
        if (request.history) historical = () => resolve(result);
        else live = () => resolve(result);
      });
    },
  } as NativeBridge;
  const selection = (id: string) =>
    ({
      storeId: 'store',
      session: { id },
      viewSelection: 1,
    }) as NativeSelection;
  type View = {
    sessionId?: string;
    revision?: string;
    connected?: boolean;
    historyEpoch?: number;
    waiting?: boolean;
    ended?: boolean;
    terminalStore?: string;
    terminalStatus?: 'completed' | 'failed';
    visible?: boolean;
  };
  function Harness({
    sessionId = 'session',
    revision = 'start',
    connected = true,
    historyEpoch = 0,
    waiting = false,
    ended = false,
    terminalStore = 'store',
    terminalStatus = 'failed',
    visible = true,
  }: View) {
    const model = useNativePlanProgress({
      bridge,
      generation: 1,
      selection: selection(sessionId),
      historyEpoch,
      available: connected,
      unconfirmed: !connected,
      activeRun: ended || sessionId !== 'session' ? undefined : { id: 'run', revision },
      waitingForReview: waiting,
      finishedRunIds: ended && terminalStore === 'store' && sessionId === 'session' ? ['run'] : [],
      runs: ended
        ? [
            {
              id: 'run',
              sessionId,
              originStoreId: terminalStore,
              status: terminalStatus,
              isActive: false,
              createdAt: 1,
              finishedAt: 2,
              reason: null,
            } satisfies NativeRunFact,
          ]
        : undefined,
    });
    return (
      <>
        {model.active && (
          <PlanExecutionProgress {...model.active} open={model.open} onOpenChange={model.setOpen} />
        )}
        <button
          type="button"
          id="summary-toggle"
          onClick={() => model.onEnvironmentVisibilityChange(visible)}
        >
          切换环境卡
        </button>
      </>
    );
  }
  const render = (view: View) => act(async () => root.render(<Harness {...view} />));
  const progress = () =>
    document.querySelector<HTMLButtonElement>(
      'section[aria-label="计划"] [data-slot="trace-collapsible-trigger"]',
    );
  const detail = () => progress()?.getAttribute('aria-label');
  const list = () => document.querySelector('[role="list"][aria-label="计划步骤"]');
  const firstStep = () => list()?.querySelector<HTMLElement>('[role="listitem"]');
  const count = () => progress()?.querySelector('[data-slot="trace-description"]')?.textContent;
  try {
    await render({});
    await act(async () => document.querySelector<HTMLButtonElement>('#summary-toggle')?.click());
    await act(async () => live?.());
    expect(detail()).toContain('已完成 0/2');
    expect(progress()?.title).toBe('原计划');
    expect(progress()?.getAttribute('data-slot')).toBe('trace-collapsible-trigger');
    expect(count()).toBe('0/2');
    expect(progress()?.parentElement?.querySelectorAll('button')).toHaveLength(1);
    expect(progress()?.getAttribute('aria-label')).toBe('展开计划步骤：原计划，已完成 0/2');
    expect(progress()?.getAttribute('aria-expanded')).toBe('false');
    await act(async () =>
      progress()?.querySelector<HTMLElement>('[data-slot="trace-title"]')?.click(),
    );
    expect(progress()?.getAttribute('aria-expanded')).toBe('true');
    expect(firstStep()?.dataset.planStepStatus).toBe('running');
    expect(firstStep()?.getAttribute('data-slot')).toBe('trace-line');
    expect(firstStep()?.dataset.status).toBe('running');
    for (const [status, label] of [
      ['running', '进行中'],
      ['pending', '待开始'],
    ]) {
      const step = list()?.querySelector(`[data-plan-step-status="${status}"]`);
      const icon = step?.querySelector('[data-slot="trace-icon"]');
      expect(icon?.hasAttribute('title')).toBe(false);
      expect(icon?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      expect(step?.querySelector('.sr-only')?.textContent).toBe(label);
      expect(step?.querySelector('[data-slot="trace-description"]')).toBeNull();
    }

    await render({ connected: false });
    expect(detail()).not.toContain('待核实');
    expect(count()).toBe('0/2');
    expect(firstStep()?.textContent).not.toContain('待核实');
    expect(firstStep()?.textContent).not.toContain('进行中');
    expect(firstStep()?.dataset.planStepStatus).toBe('running');
    expect(firstStep()?.dataset.status).toBeUndefined();
    await render({ revision: 'late', historyEpoch: 1 });
    expect(detail()).not.toContain('待核实');
    const late = live;
    await render({ sessionId: 'another' });
    await act(async () => late?.());
    expect(progress()).toBeNull();

    await render({ waiting: true });
    expect(progress()).toBeNull();
    await render({});
    await act(async () => live?.());
    if (!list()) await act(async () => progress()?.click());
    await render({ ended: true, terminalStore: 'another-store', visible: false });
    expect(historyReads).toBe(0);
    expect(detail()).toContain('已完成 0/2');
    await render({ ended: true, visible: false });
    expect(detail()).not.toContain('本轮');
    expect(count()).toBe('0/2');
    expect(firstStep()?.dataset.planStepStatus).toBe('running');
    expect(firstStep()?.querySelector('[data-slot="trace-description"]')).toBeNull();
    expect(historyReads).toBe(1);
    await act(async () => progress()?.click());
    expect(detail()).not.toContain('本轮');
    expect(count()).toBe('0/2');
    await act(async () => progress()?.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 550)));
    expect(historyReads).toBe(2);
    await act(async () => historical?.());
    expect(detail()).not.toContain('本轮');
    expect(detail()).not.toContain('步骤待核实');
    expect(firstStep()?.dataset.planStepStatus).toBe('failed');
    expect(firstStep()?.querySelector('[data-slot="trace-description"]')).toBeNull();
    expect(firstStep()?.dataset.status).toBeUndefined();
    expect(firstStep()?.querySelector('.sr-only')?.textContent).toBe('失败');
    expect(
      Array.from(
        list()?.querySelectorAll('[data-slot="trace-title"]') ?? [],
        (item) => item.textContent,
      ),
    ).toEqual(['核对内容', '检查回执']);
    const completed = list()?.querySelector('[data-plan-step-status="completed"]');
    expect(completed?.firstElementChild?.getAttribute('data-slot')).toBe('trace-icon');
    expect(completed?.querySelector('.sr-only')?.textContent).toBe('已完成');
    expect(document.querySelector('.native-plan-history')).toBeNull();
    await act(async () => document.querySelector<HTMLButtonElement>('#summary-toggle')?.click());
    expect(progress()?.getAttribute('aria-expanded')).toBe('false');
    expect(detail()).not.toContain('本轮');
    await render({ ended: true, terminalStatus: 'completed' });
    const heading = progress()?.closest('section')?.querySelector('h3');
    expect(heading?.textContent).toBe('计划');
    expect(heading?.classList.contains('sr-only')).toBe(false);
    expect(count()).toBe('1/2');
    expect(detail()).toContain('已完成 1/2');
    expect(detail()).not.toContain('全部步骤已完成');
    for (const language of ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR']) {
      await act(() => {
        Object.defineProperty(dom.window.navigator, 'language', {
          configurable: true,
          value: language,
        });
        dom.window.dispatchEvent(new dom.window.Event('languagechange'));
      });
      const settled = {
        ...plan,
        steps: plan.steps.map((step) => ({ ...step, status: 'completed' as const })),
      };
      for (const [snapshot, outcome, unverified] of [
        [terminal, 'completed', false],
        [settled, 'completed', false],
        [settled, 'completed', true],
        [terminal, 'completed', true],
        [terminal, 'failed', false],
        [terminal, 'cancelled', false],
        [terminal, 'aborted', false],
      ] as const) {
        await act(() =>
          root.render(
            <PlanExecutionProgress
              plan={snapshot}
              outcome={outcome}
              stale={unverified}
              open={false}
              onOpenChange={() => {}}
            />,
          ),
        );
        const trigger = document.querySelector('[data-slot="trace-collapsible-trigger"]')!;
        const visible = trigger.querySelector('[data-slot="trace-description"]')?.textContent;
        const ratio = snapshot === settled ? '2/2' : '1/2';
        expect(visible).toBe(ratio);
        expect(trigger.textContent).toBe(snapshot.title + ratio);
        expect(trigger.querySelectorAll('svg')).toHaveLength(2);
        expect(
          trigger
            .querySelector('[data-slot="trace-line"]')
            ?.firstElementChild?.getAttribute('data-slot'),
        ).toBe('trace-icon');
        expect(trigger.getAttribute('aria-label')).toContain(ratio);
        if (language === 'en-US')
          expect(trigger.getAttribute('aria-label')).toStartWith('Expand plan steps for 原计划.');
      }
    }
  } finally {
    await act(async () => root.unmount());
    restore();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  }
});
