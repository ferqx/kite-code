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
    expect(detail()).toContain('进行中');
    expect(progress()?.title).toBe('原计划');
    expect(progress()?.getAttribute('data-slot')).toBe('trace-collapsible-trigger');
    expect(count()).toBe('0/2');
    expect(progress()?.parentElement?.querySelectorAll('button')).toHaveLength(1);
    expect(progress()?.getAttribute('aria-label')).toBe(
      '展开计划步骤：原计划，已完成 0/2，进行中 · 核对内容',
    );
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
      expect(icon?.getAttribute('title')).toBe(label);
      expect(icon?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      expect(step?.querySelector('.sr-only')?.textContent).toBe(label);
      expect(step?.querySelector('[data-slot="trace-description"]')).toBeNull();
    }

    await render({ connected: false });
    expect(detail()).toContain('步骤待核实');
    expect(count()).toBe('0/2 步骤待核实');
    expect(firstStep()?.textContent).toContain('待核实');
    expect(firstStep()?.textContent).not.toContain('进行中');
    expect(firstStep()?.dataset.planStepStatus).toBe('running');
    expect(firstStep()?.dataset.status).toBeUndefined();
    await render({ revision: 'late', historyEpoch: 1 });
    expect(detail()).toContain('步骤待核实');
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
    expect(detail()).toContain('进行中');
    await render({ ended: true, visible: false });
    expect(detail()).toContain('本轮异常结束 · 步骤待核实');
    expect(firstStep()?.dataset.planStepStatus).toBe('running');
    expect(firstStep()?.querySelector('[data-slot="trace-description"]')?.textContent).toBe(
      '待核实',
    );
    expect(historyReads).toBe(1);
    await act(async () => progress()?.click());
    expect(detail()).toContain('本轮异常结束 · 步骤待核实');
    await act(async () => progress()?.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 550)));
    expect(historyReads).toBe(2);
    await act(async () => historical?.());
    expect(detail()).toContain('本轮异常结束');
    expect(detail()).not.toContain('步骤待核实');
    expect(firstStep()?.dataset.planStepStatus).toBe('failed');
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
    expect(detail()).toContain('本轮异常结束');
    await render({ ended: true, terminalStatus: 'completed' });
    expect(progress()?.closest('section')?.querySelector('h3')?.textContent).toBe('计划');
    expect(count()).toBe('1/2 本轮已结束');
    expect(detail()).toContain('已完成 1/2，本轮已结束');
    expect(detail()).not.toContain('全部步骤已完成');
    for (const [language, ended, done, failed, cancelled, aborted, stale] of [
      [
        'zh-CN',
        '本轮已结束',
        '全部步骤已完成',
        '本轮异常结束',
        '本轮已取消',
        '本轮已中断',
        '步骤待核实',
      ],
      [
        'zh-TW',
        '本輪已結束',
        '所有步驟已完成',
        '本輪異常結束',
        '本輪已取消',
        '本輪已中斷',
        '步驟待確認',
      ],
      [
        'en-US',
        'Turn ended',
        'All steps complete',
        'Turn failed',
        'Turn cancelled',
        'Turn interrupted',
        'Steps unverified',
      ],
      [
        'ja-JP',
        'ターン終了',
        'すべての手順が完了',
        'ターン失敗',
        'ターンをキャンセル',
        'ターン中断',
        '手順は未確認',
      ],
      ['ko-KR', '턴 종료', '모든 단계 완료', '턴 실패', '턴 취소됨', '턴 중단됨', '단계 미확인'],
    ] as const) {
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
      for (const [snapshot, outcome, unverified, expected] of [
        [terminal, 'completed', false, ended],
        [settled, 'completed', false, done],
        [settled, 'completed', true, `${ended} · ${stale}`],
        [terminal, 'failed', false, failed],
        [terminal, 'cancelled', false, cancelled],
        [terminal, 'aborted', false, aborted],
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
        expect(visible).toBe((snapshot === settled ? '2/2 ' : '1/2 ') + expected);
        expect(trigger.getAttribute('aria-label')).toContain(expected);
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
