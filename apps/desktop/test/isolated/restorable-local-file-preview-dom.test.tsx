import { expect, test } from 'bun:test';
import type { SessionFileTarget } from '@kite-ai/ui/desktop';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { NativeBridge, NativeRequest, NativeResult } from '../../src/native-bridge';

test('retained tabs restore only exact admitted sources under the current activation', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
  const keys = [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLFormElement',
    'DocumentFragment',
    'NodeFilter',
    'HTMLInputElement',
    'Element',
    'CustomEvent',
    'Node',
    'MutationObserver',
    'getComputedStyle',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'IS_REACT_ACT_ENVIRONMENT',
  ] as const;
  const old = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const key of keys)
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value:
        key === 'IS_REACT_ACT_ENVIRONMENT'
          ? true
          : key === 'requestAnimationFrame' || key === 'cancelAnimationFrame'
            ? Reflect.get(dom.window, key).bind(dom.window)
            : Reflect.get(dom.window, key),
    });
  const { createRoot } = await import('react-dom/client');
  const { useSessionTabs, SessionTabs } = await import(
    '../../../../packages/ui/src/desktop/SessionTabs'
  );
  const { RestorableLocalFilePreview } = await import('../../src/restorable-local-file-preview');
  type Target = Extract<SessionFileTarget, { kind: 'local-preview' }>;
  const id = 'a'.repeat(64),
    secondId = 'b'.repeat(64);
  const first: Target = {
    kind: 'local-preview',
    storeId: 's',
    sessionId: 'A',
    handleId: 'hA',
    name: 'same.png',
    mediaType: 'image/png',
    source: {
      kind: 'message',
      messageId: 'messageA',
      path: '/test/same.png',
      identity: id,
      lease: { generation: 1, viewSelection: 1, historyEpoch: 0 },
    },
  };
  let model!: ReturnType<typeof useSessionTabs>,
    scope = 'A',
    viewSelection = 1,
    selectionReady = true;
  const active = new Set(['hA']);
  const calls: NativeRequest[] = [];
  let nextMedia = 'image/png',
    mode: 'allow' | 'deny' | 'wrong' | 'hold' = 'allow';
  let next = 0;
  let pending: ReturnType<typeof Promise.withResolvers<NativeResult>> | undefined;
  const bridge: NativeBridge = {
    watch: () => () => {},
    async request(request) {
      calls.push(request);
      if (request.method === 'localPreview.open') {
        if (!active.has(request.handleId)) throw Error('local_preview_unavailable');
        return {
          kind: 'outputs.preview',
          status: 'ready',
          mediaType: nextMedia,
          ...(nextMedia === 'image/png' ? { imageZoom: true } : {}),
        };
      }
      if (request.method === 'messageFile.open' || request.method === 'input.file.preview') {
        if (mode === 'deny') throw Error('local_preview_replaced');
        if (mode === 'hold') {
          pending = Promise.withResolvers<NativeResult>();
          return pending.promise;
        }
        const handleId = `renewed-${++next}`;
        active.add(handleId);
        return {
          kind:
            request.method === 'messageFile.open' ? 'messageFile.preview' : 'input.file.preview',
          handleId,
          name: 'same.png',
          mediaType: nextMedia,
          storeId: 's',
          sessionId: scope,
          sourceIdentity: mode === 'wrong' ? secondId : request.expectedSourceIdentity,
        };
      }
      if (request.method === 'localPreview.release') active.delete(request.handleId);
      if (request.method === 'outputs.preview.control')
        return {
          kind: 'outputs.preview.imageZoom',
          zoom: { fit: true, scale: 0.5, minimum: 0.01 },
        };
      return null;
    },
  };
  function Harness() {
    model = useSessionTabs(scope, undefined, undefined, undefined, false, (target) => {
      if ('handleId' in target)
        void bridge.request({
          method: 'localPreview.release',
          generation: 1,
          handleId: target.handleId,
        });
    });
    return (
      <SessionTabs
        model={model}
        visible
        onClose={() => {}}
        renderFile={({ target, visible }) =>
          'handleId' in target ? (
            <RestorableLocalFilePreview
              generation={1}
              bridge={bridge}
              visible={visible}
              scope={
                target.sessionId === scope
                  ? { generation: 1, viewSelection, historyEpoch: 0 }
                  : undefined
              }
              target={target}
              refreshing={!selectionReady}
            />
          ) : null
        }
      />
    );
  }
  const root = createRoot(document.getElementById('root')!);
  const render = () => act(async () => root.render(<Harness />));
  const turn = async (value: string) => {
    active.clear();
    scope = value;
    viewSelection++;
    await render();
  };
  const open = (target: Target) =>
    act(async () => {
      expect(model.openFile(target, target.name)).toBe(true);
    });
  const acquisitions = () =>
    calls.filter(
      (request) => request.method === 'messageFile.open' || request.method === 'input.file.preview',
    );
  const report = () => document.body.textContent;
  const zoom = () => document.querySelector('[aria-label=图片缩放]');
  try {
    await render();
    await open(first);
    const tab = model.active;
    expect(zoom()).not.toBeNull();
    expect(acquisitions()).toHaveLength(0);
    await turn('B');
    selectionReady = false;
    await turn('A');
    expect(model.active).toBe(tab);
    expect(acquisitions()).toHaveLength(0);
    expect(zoom()).toBeNull();
    selectionReady = true;
    await render();
    expect(acquisitions()).toEqual([
      {
        method: 'messageFile.open',
        generation: 1,
        viewSelection: 3,
        historyEpoch: 0,
        messageId: 'messageA',
        path: '/test/same.png',
        editor: 'auto',
        expectedSourceIdentity: id,
      },
    ]);
    expect(zoom()).not.toBeNull();
    expect(report()).not.toContain('文件或访问权限已变化');
    expect(calls.some((r) => r.method === 'localPreview.open' && r.handleId === 'renewed-1')).toBe(
      true,
    );
    // A legitimate same-source edit changes fresh metadata; the old thumbnail capability cannot stick.
    nextMedia = 'text/plain';
    await turn('B');
    await turn('A');
    expect(model.active).toBe(tab);
    expect(zoom()).toBeNull();
    expect(report()).not.toContain('文件或访问权限已变化');
    // Unauthorized source replacement doesn't try opening the new handle.
    mode = 'wrong';
    await turn('B');
    await turn('A');
    expect(report()).toContain('文件或访问权限已变化');
    expect(calls.some((r) => r.method === 'localPreview.open' && r.handleId === 'renewed-3')).toBe(
      false,
    );
    expect(
      calls.some((r) => r.method === 'localPreview.release' && r.handleId === 'renewed-3'),
    ).toBe(true);
    mode = 'deny';
    await turn('B');
    await turn('A');
    expect(report()).toContain('文件或访问权限已变化');
    const denied = acquisitions().length;
    await render();
    expect(acquisitions()).toHaveLength(denied);
    // Same basename from another message/source remains a separate stable tab.
    mode = 'allow';
    nextMedia = 'image/png';
    active.add('second');
    const second: Target = {
      ...first,
      handleId: 'second',
      source: {
        kind: 'upload',
        messageId: 'messageB',
        referenceId: 'refB',
        identity: secondId,
        lease: { generation: 1, viewSelection, historyEpoch: 0 },
      },
      uploaded: true,
    };
    await open(second);
    const tabB = model.active;
    expect(tabB).not.toBe(tab);
    expect(model.tabs).toHaveLength(2);
    mode = 'hold';
    await turn('B');
    await turn('A');
    expect(model.active).toBe(tabB);
    expect(acquisitions().at(-1)).toEqual({
      method: 'input.file.preview',
      generation: 1,
      viewSelection,
      historyEpoch: 0,
      messageId: 'messageB',
      referenceId: 'refB',
      expectedSourceIdentity: secondId,
    });
    // Close while admission pending: late lease is released, not displayed or executed.
    mode = 'deny';
    await act(() => model.closeTab(tabB));
    active.add('late');
    await act(async () =>
      pending!.resolve({
        kind: 'input.file.preview',
        handleId: 'late',
        name: 'same.png',
        mediaType: 'image/png',
        storeId: 's',
        sessionId: 'A',
        sourceIdentity: secondId,
      }),
    );
    expect(active.has('late')).toBe(false);
    expect(model.tabs.some((t) => t.id === tabB)).toBe(false);
    expect(calls.some((r) => r.method === 'localPreview.open' && r.handleId === 'late')).toBe(
      false,
    );
    // Legacy descriptorless tabs still fail honestly instead of guessing a path.
    const legacy: Target = { ...first, handleId: 'legacy', source: undefined };
    active.add('legacy');
    await open(legacy);
    expect(zoom()).not.toBeNull();
    const before = acquisitions().length;
    await turn('B');
    await turn('A');
    expect(acquisitions()).toHaveLength(before);
    expect(report()).toContain('文件或访问权限已变化');
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, desc] of old)
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
  }
});
