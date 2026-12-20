import { type VisualRevision, visualDefaults } from '@kite-ai/client/visualize';
import type { NativeBridge, NativeState } from '../src/native-bridge';
import { backgroundItem } from './background-item.fixture';

declare global {
  interface Window {
    visualClipboard: {
      fail: boolean;
      count: number;
      bitmap?: { width: number; height: number; bgra: Uint8Array };
    };
  }
}
export function visualFixture(bridge: NativeBridge) {
  window.visualClipboard = { count: 0, fail: false };
  Object.assign(bridge, {
    async writeClipboardImage(width: number, height: number, bgra: Uint8Array) {
      if (window.visualClipboard.fail) throw Error('clipboard_unavailable');
      window.visualClipboard.bitmap = { width, height, bgra };
      window.visualClipboard.count++;
    },
  });
  const request = bridge.request.bind(bridge);
  const forked = new URL(location.href).searchParams.has('forked');
  const withReceipt = forked || new URL(location.href).searchParams.has('fail');
  const first: VisualRevision = {
    id: '1111111111111111',
    runId: 'run-a',
    objectId: '1111111111111111',
    parentId: null,
    referenceId: null,
    title: '消息输入框',
    template: 'composer',
    version: 1,
    params: visualDefaults.composer,
    data: [],
  };
  const side: VisualRevision = {
    ...first,
    id: '2222222222222222',
    objectId: '2222222222222222',
    runId: 'side',
    title: '会话导航',
    template: 'sidebar',
    params: visualDefaults.sidebar,
  };
  const revision: VisualRevision = {
    ...first,
    id: '3333333333333333',
    runId: 'composer-two',
    version: 2,
    parentId: first.id,
    referenceId: side.id,
    params: { ...first.params, radius: 8, layout: 'tall' },
  };
  const chart: VisualRevision = {
    ...first,
    id: '4444444444444444',
    objectId: '4444444444444444',
    runId: 'chart',
    title: '按周增量',
    template: 'chart',
    params: visualDefaults.chart,
    data: [
      { label: '第一周', value: 25 },
      { label: '第二周', value: -5 },
      { label: '第三周', value: 42 },
      { label: '=SUM(A1)', value: -3 },
    ],
  };
  const wide: VisualRevision = {
    ...chart,
    id: '5555555555555555',
    runId: 'chart-wide',
    parentId: chart.id,
    version: 2,
    params: { ...visualDefaults.chart, mark: true },
    data: Array.from({ length: 48 }, (_, i) => ({ label: `第 ${i + 1} 周`, value: i + 1 })),
  };
  const rows = [first, side, revision, chart, wide];
  let offline = false;
  const change = (state: NativeState): NativeState => {
    const sel = state.selection;
    if (sel?.session.id !== 'a') return state;
    return {
      ...state,
      selection: {
        ...sel,
        canReadExtensions: true,
        ...(forked ? { forkOrigin: { sourceSessionId: 'original', sourceUpperSeq: '3' } } : {}),
        runs: forked
          ? []
          : sel.runs.map((r) => ({
              ...r,
              status: 'completed',
              reason: null,
              isActive: false,
              finishedAt: 1000,
            })),
        executions: forked
          ? []
          : [
              {
                ...backgroundItem().execution,
                kind: 'tool',
                id: 'visual',
                sessionId: 'a',
                runId: first.runId,
                definitionId: 'visualize',
                status: 'succeeded',
                resultRevision: '1',
                result: null,
              },
            ],
      },
    };
  };
  bridge.request = async (input) => {
    if (input.method === 'visualize.history') {
      if (offline) {
        offline = false;
        throw Error('read_failed');
      }
      return {
        kind: 'visualize.history',
        storeId: 'store',
        sessionId: 'a',
        rows,
        unavailable: [],
        next: null,
      };
    }
    const result = await request(input);
    if (!result || typeof result !== 'object') return result;
    if (input.method === 'messages' && 'messages' in result && Array.isArray(result.messages)) {
      const messages = result.messages.map((message) =>
        message.id === 'u-a'
          ? {
              ...message,
              content: '〔引用侧边栏 · "旧导航" · 第1稿 · 2222222222222222〕\nQuestion a',
            }
          : message,
      );
      if (withReceipt && messages[0]?.sessionId === 'a') {
        messages[1] = { ...messages[1]!, seq: '3' };
        messages.splice(1, 0, {
          id: 'receipt',
          sessionId: 'a',
          runId: first.runId,
          role: 'tool',
          status: 'complete',
          seq: '2',
          content: '{"saved":true,"title":"消息输入框","version":1}',
          sourceIds: ['visual'],
          toolCallId: 'call-visual',
        });
      }
      return {
        ...result,
        messages: forked
          ? messages.map((message) => ({
              ...message,
              runId: null,
              originMessage: {
                storeId: 'store',
                sessionId: 'original',
                runId: first.runId,
                messageId: `original-${message.id}`,
                ...(message.role === 'assistant'
                  ? {
                      completedReply: true as const,
                      turnTiming: { startedAtMs: 10, finishedAtMs: 1000 },
                    }
                  : {}),
              },
            }))
          : messages,
      };
    }
    if (
      withReceipt &&
      input.method === 'toolMessages.list' &&
      'kind' in result &&
      result.kind === 'toolMessages.page'
    )
      return {
        ...result,
        entries: [
          {
            messageId: 'receipt',
            executionId: 'visual',
            definitionId: 'visualize',
            definitionVersion: '1',
            status: 'succeeded' as const,
            resultRevision: '1',
          },
        ],
      };
    if ('selection' in result && 'generation' in result) return change(result as NativeState);
    if ('kind' in result && result.kind === 'toolMessages.runs' && 'runs' in result)
      return {
        ...result,
        runs: forked
          ? []
          : result.runs.map((r) => ({
              ...r,
              status: 'completed',
              reason: null,
              isActive: false,
              finishedAt: 1000,
            })),
      };
    return result;
  };
  return () => {
    offline = true;
  };
}
