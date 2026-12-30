import { afterAll, afterEach, expect } from 'bun:test';
import {
  projectTrajectory,
  type TrajectoryEvent,
  type TrajectoryEvidenceRef,
  trajectoryEventSchema,
} from '@kite-ai/trajectory';
import { JSDOM } from 'jsdom';
import { act, useCallback, useState } from 'react';

export const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost',
});
Object.defineProperty(dom.window.navigator, 'language', { value: 'zh-CN' });
export class TestResizeObserver {
  static instances = new Set<TestResizeObserver>();
  readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    TestResizeObserver.instances.add(this);
  }
  observe() {}
  unobserve() {}
  disconnect() {
    TestResizeObserver.instances.delete(this);
  }
  static notify() {
    for (const observer of [...TestResizeObserver.instances])
      observer.callback([], observer as unknown as ResizeObserver);
  }
}
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  Node: dom.window.Node,
  NodeFilter: dom.window.NodeFilter,
  Element: dom.window.Element,
  Event: dom.window.Event,
  CustomEvent: dom.window.CustomEvent,
  MouseEvent: dom.window.MouseEvent,
  KeyboardEvent: dom.window.KeyboardEvent,
  MutationObserver: dom.window.MutationObserver,
  DOMRect: dom.window.DOMRect,
  getComputedStyle: dom.window.getComputedStyle,
  ResizeObserver: TestResizeObserver,
  requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
  cancelAnimationFrame: (handle: number) => clearTimeout(handle),
  IS_REACT_ACT_ENVIRONMENT: true,
};
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries(globals)) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

Object.assign(dom.window, {
  ResizeObserver: TestResizeObserver,
  requestAnimationFrame: globals.requestAnimationFrame,
  cancelAnimationFrame: globals.cancelAnimationFrame,
});
Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollIntoView', {
  configurable: true,
  value: () => {},
});
const { createRoot } = await import('react-dom/client');
export const { renderToStaticMarkup } = await import('react-dom/server');
export const { TrajectoryPanel } = await import('../../../src/desktop/trajectory/TrajectoryPanel');
export const { initialTrajectoryViewState } = await import(
  '../../../src/desktop/trajectory/view-state'
);
export const { buildTrajectoryTree } = await import('../../../src/desktop/trajectory/tree');
export const thinkingId = 'execution:model:part:thinking';
type ViewState = ReturnType<typeof initialTrajectoryViewState>;
let root: ReturnType<typeof createRoot> | undefined;
afterEach(async () => {
  if (root) await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});
afterAll(() => {
  dom.window.close();
  for (const [key, original] of originals) {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  }
});

export const integrity = {
  facts: 'complete' as const,
  identityConfidence: 'verified_origin' as const,
  reasons: [],
};
export function material(
  evidenceId: string,
  kind: TrajectoryEvidenceRef['kind'],
  contentVersion = `${evidenceId}-version`,
): TrajectoryEvidenceRef {
  return { evidenceId, contentVersion, kind, availability: 'available', mediaType: 'text/plain' };
}
export function facts() {
  const events: TrajectoryEvent[] = [];
  function add(
    kind: TrajectoryEvent['kind'],
    phase: TrajectoryEvent['phase'],
    attributes: Record<string, unknown>,
    extra: Record<string, unknown> = {},
  ) {
    const sequence = String(events.length + 1);
    const event = trajectoryEventSchema.parse({
      schema: 'kite.trajectory',
      schemaVersion: 1,
      eventId: `te_${Number(sequence).toString(16).padStart(64, '0')}`,
      sequence,
      origin: { storeId: 'store', cursor: sequence },
      sessionId: 'session',
      workspaceId: 'workspace',
      runId: 'run',
      sourceEventType: `${kind}.${phase}`,
      sourceRecordRevision: sequence,
      kind,
      phase,
      recordedStatus: phase,
      occurredAt: null,
      identityConfidence: 'verified_origin',
      attributes,
      evidenceRefs: [],
      ...extra,
    });
    events.push(event);
    return event;
  }
  const run = add('run', 'running', {});
  const input = add(
    'model',
    'planned',
    { definitionId: 'respond' },
    {
      executionId: 'model',
      attempt: 1,
      evidenceRefs: [material('input', 'model_input')],
    },
  );
  const prefix = add(
    'model',
    'running',
    { definitionId: 'respond', resultRevision: '1' },
    {
      executionId: 'model',
      attempt: 1,
      evidenceRefs: [material('prefix', 'model_output', 'prefix-v1')],
    },
  );
  const failed = add(
    'model',
    'failed',
    { definitionId: 'respond', resultRevision: '1' },
    {
      executionId: 'model',
      attempt: 1,
      evidenceRefs: [material('prefix', 'model_output', 'prefix-v1')],
    },
  );
  add(
    'model',
    'planned',
    {
      previousExecutionId: 'model',
      previousExecutionOriginStoreId: 'store',
      retryReason: 'stream_incomplete',
      retryAttempt: 2,
      definitionId: 'respond',
    },
    { executionId: 'retry', attempt: 2 },
  );
  const retry = add(
    'model',
    'completed',
    { definitionId: 'respond', resultRevision: '2' },
    {
      executionId: 'retry',
      attempt: 2,
      evidenceRefs: [material('retry-result', 'model_output')],
    },
  );
  add(
    'tool',
    'planned',
    { definitionId: 'read_file' },
    {
      executionId: 'tool',
      parentExecutionId: 'retry',
    },
  );
  add(
    'interaction',
    'waiting_interaction',
    {
      interactionId: 'approval',
      interactionKind: 'approval',
      revision: '1',
      decision: 'requested',
    },
    { executionId: 'tool' },
  );
  add(
    'interaction',
    'observed',
    {
      interactionId: 'approval',
      interactionKind: 'approval',
      revision: '2',
      decision: 'accepted',
    },
    { executionId: 'tool' },
  );
  const tool = add(
    'tool',
    'completed',
    { definitionId: 'read_file', resultRevision: '1' },
    {
      executionId: 'tool',
      parentExecutionId: 'retry',
      evidenceRefs: [material('tool-result', 'tool_result')],
    },
  );
  add(
    'job',
    'running',
    { definitionId: 'check_tests', childSessionId: 'child' },
    {
      executionId: 'carrier',
      parentExecutionId: 'retry',
    },
  );
  add('child', 'observed', {
    childSessionId: 'child',
    carrierExecutionId: 'carrier',
    delivery: 'pending',
  });
  const unknown = add('unknown', 'observed', { reason: 'unrecognized_source_type' });
  add('artifact', 'observed', { artifactId: 'artifact', mediaType: 'text/plain' });
  add('verification', 'completed', {
    verificationId: 'verification',
    outcome: 'passed',
    method: 'test_evidence',
  });
  return { events, run, input, prefix, failed, retry, tool, unknown };
}
type PanelProps = Parameters<typeof TrajectoryPanel>[0];
export function harness(
  events: TrajectoryEvent[],
  cursor = events.at(-1)!.sequence,
  related: PanelProps['relatedTrajectories'] = [],
  mode: PanelProps['mode'] = 'history',
  options: Partial<Pick<PanelProps, 'integrity' | 'errorCode'>> = {},
) {
  const upperCursor = events.at(-1)!.sequence;
  let retained: ViewState = {
    ...initialTrajectoryViewState({
      storeId: 'store',
      sessionId: 'session',
      upperCursor,
      formatVersion: 1,
      historyCoverage: { enabledAfterCursor: '0', upperCursor, status: 'retained', integrity },
    }),
    cursor,
  };
  let update!: (state: ViewState) => void;
  const opened: NonNullable<PanelProps['materials']>[number][][] = [];
  const values = new Map<string, unknown>();
  const failedMaterials = new Set<string>();
  const relatedTargets: Parameters<NonNullable<PanelProps['onExpandedChildrenChange']>>[0][] = [];
  const captureChildren: NonNullable<PanelProps['onExpandedChildrenChange']> = (targets) => {
    relatedTargets.push(targets);
  };
  let retries = 0;
  let latestReturns = 0;
  function Harness({
    held = false,
    foreign = false,
    hint = false,
  }: {
    held?: boolean;
    foreign?: boolean;
    hint?: boolean;
  }) {
    const [state, setState] = useState(retained);
    const [materials, setMaterials] = useState<NonNullable<PanelProps['materials']>>([]);
    const requestMaterials = useCallback<NonNullable<PanelProps['onMaterialsChange']>>(
      (targets) => {
        if (!targets.length) {
          setMaterials([]);
          return;
        }
        const result: NonNullable<PanelProps['materials']>[number][] = targets.map(
          ({ event, reference }) => ({
            eventId: event.eventId,
            evidenceId: reference.evidenceId,
            contentVersion: reference.contentVersion,
            status: failedMaterials.has(reference.evidenceId) ? 'unavailable' : 'available',
            kind: reference.kind,
            data: values.has(reference.evidenceId)
              ? values.get(reference.evidenceId)
              : {
                  content: `EXACT ${reference.contentVersion}`,
                  reasoning: `EXACT ${reference.contentVersion}`,
                },
            rawText: JSON.stringify(
              values.has(reference.evidenceId)
                ? values.get(reference.evidenceId)
                : {
                    content: `EXACT ${reference.contentVersion}`,
                    reasoning: `EXACT ${reference.contentVersion}`,
                  },
            ),
          }),
        );
        opened.push(result);
        setMaterials(result);
      },
      [],
    );
    update = (next) => {
      retained = next;
      setState(next);
    };
    return (
      <TrajectoryPanel
        state={state}
        onStateChange={update}
        events={[]}
        projection={
          held ? null : projectTrajectory(events, { atCursor: state.cursor, completePrefix: true })
        }
        integrity={options.integrity ?? integrity}
        errorCode={options.errorCode}
        mode={mode}
        playing={false}
        exhausted
        loading={held}
        newEventsAvailable={hint}
        onSeek={() => {}}
        onStep={() => {}}
        onPlay={() => {}}
        onPause={() => {}}
        onReturnToLatest={() => {
          latestReturns++;
        }}
        onMaterialsRetry={() => {
          retries++;
        }}
        onMaterialsChange={requestMaterials}
        onExpandedChildrenChange={captureChildren}
        relatedTrajectories={related}
        materials={
          foreign
            ? [
                {
                  eventId: events.at(-1)!.eventId,
                  evidenceId: 'foreign',
                  contentVersion: 'future-v9',
                  status: 'available',
                  text: 'FUTURE MATERIAL',
                },
              ]
            : materials
        }
      />
    );
  }
  return {
    opened,
    values,
    failedMaterials,
    relatedTargets,
    retries: () => retries,
    latestReturns: () => latestReturns,
    state: () => retained,
    setState: (next: ViewState) => act(() => update(next)),
    render: (held = false, foreign = false, hint = false) => {
      root ??= createRoot(document.body);
      return act(() => root!.render(<Harness held={held} foreign={foreign} hint={hint} />));
    },
    remount: async () => {
      await act(() => root!.unmount());
      root = createRoot(document.body);
      await act(() => root!.render(<Harness />));
    },
  };
}
export function node(id: string) {
  const nodes = [...document.querySelectorAll<HTMLElement>('[data-trajectory-node]')];
  const row =
    nodes.find((item) => item.dataset.trajectoryRow === id) ??
    nodes.find((item) => item.dataset.trajectoryNode === id);
  expect(row).toBeDefined();
  return row!;
}
export function absent(id: string) {
  expect(
    [...document.querySelectorAll<HTMLElement>('[data-trajectory-node]')].some(
      (item) => item.dataset.trajectoryNode === id,
    ),
  ).toBe(false);
}
export async function select(id: string) {
  await act(() => node(id).querySelector<HTMLButtonElement>('.trajectory-node-select')!.click());
}
export async function click(label: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent === label || item.getAttribute('aria-label') === label,
  );
  expect(button).toBeDefined();
  await act(() => button!.click());
}
export async function tab(label: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (item) => item.textContent === label,
  );
  expect(button).toBeDefined();
  await act(() => {
    button!.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
    button!.click();
  });
}
export async function openMenu(label: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent?.startsWith(label) || item.getAttribute('aria-label') === label,
  );
  expect(button).toBeDefined();
  await act(() =>
    button!.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0 })),
  );
}
export async function checkbox(label: string) {
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find(
    (item) => item.textContent === label,
  );
  expect(item).toBeDefined();
  await act(() => item!.click());
}
export async function clearFilters() {
  await openMenu('筛选轨迹');
  const command = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent === '清除筛选',
  );
  expect(command).toBeDefined();
  await act(() => command!.click());
}
export async function all() {
  await openMenu('更多轨迹操作');
  await checkbox('显示全部事件');
}

export function detail() {
  return document.querySelector<HTMLElement>('[aria-label="选中节点详情"]')!;
}
export function assertCleanDetailChrome(scope = detail()) {
  expect(scope.querySelector('.trajectory-detail-caption')).toBeNull();
  expect(scope.querySelector('.trajectory-material-source')).toBeNull();
  expect([...scope.querySelectorAll('dt')].map((item) => item.textContent)).not.toContain(
    '来源记录',
  );
  expect([...scope.querySelectorAll('summary')].map((item) => item.textContent)).not.toContain(
    '指令与上下文来源',
  );
  for (const notice of scope.querySelectorAll('.trajectory-material-notice'))
    expect(notice.textContent).not.toContain('原来源标识：');
}
export function tabLabels() {
  const labels = [...detail().querySelectorAll('[role="tab"]')].map((item) => item.textContent);
  expect(labels).not.toContain('原始内容');
  return labels;
}
export function assertThoughtOnly() {
  expect(tabLabels()).toEqual(['思考']);
  expect(detail().querySelector('.trajectory-detail-summary')).toBeNull();
  expect(detail().querySelector('.trajectory-detail-timing')).toBeNull();
  expect(detail().querySelector('.trajectory-request-usage')).toBeNull();
}

export function outputPresenceFacts(hasText: boolean) {
  const base = facts().tool;
  const make = (n: number, extra: Record<string, unknown>) =>
    trajectoryEventSchema.parse({
      ...base,
      eventId: `te_${n.toString(16).padStart(64, '0')}`,
      sequence: String(n),
      sourceRecordRevision: String(n),
      executionOriginStoreId: 'store',
      runOriginStoreId: 'store',
      phase: 'completed',
      recordedStatus: 'succeeded',
      ...extra,
    });
  const output = material('presence-output', 'model_output');
  const events = [
    make(1, {
      kind: 'run',
      executionId: undefined,
      parentExecutionId: undefined,
      attributes: {},
      evidenceRefs: [],
    }),
    make(2, {
      kind: 'model',
      executionId: 'presence-model',
      parentExecutionId: undefined,
      attributes: {
        display: {
          kind: 'model',
          outputPresence: {
            hasText,
            toolCallCount: 1,
            complete: true,
            evidenceId: output.evidenceId,
            contentVersion: output.contentVersion,
          },
        },
      },
      evidenceRefs: [output],
    }),
  ];
  for (let n = 3; n < 18; n++)
    events.push(
      make(n, {
        executionId: `tail-${n}`,
        parentExecutionId: 'presence-model',
        parentExecutionOriginStoreId: 'store',
        attributes: { definitionId: 'files.read' },
        evidenceRefs: [],
      }),
    );
  return { events, make, output };
}
