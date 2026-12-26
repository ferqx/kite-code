import { expect } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, useState } from 'react';
import type {
  NativeAttachmentRecovery,
  NativePendingAttachment,
  NativePendingAttachments,
} from '../../../src/input-images-bridge';
import type { NativeBridge, NativeRequest, NativeResult } from '../../../src/native-bridge';
import { useNativeInputImages } from '../../../src/native-input-images';
import { installImagePreviewWorker } from '../../image-preview-worker.fixture';
import { prepareDesktopDom } from '../../native-page-dom.fixture';

export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

/** Main owns durable bytes across renderer lifetimes; actual SQLite has separate tests. */
export function durableHost() {
  const calls: NativeRequest[] = [];
  const scopes = new Map<string, NativePendingAttachments>();
  // Immutable revision descriptors model the exact entries bound to an original send.
  const snapshots = new Map<string, Map<number, NativePendingAttachment[]>>();
  const save = (scope: string, value: NativePendingAttachments) => {
    scopes.set(scope, structuredClone(value));
    const revisions = snapshots.get(scope) ?? new Map<number, NativePendingAttachment[]>();
    revisions.set(value.revision, structuredClone(value.attachments));
    snapshots.set(scope, revisions);
  };
  const staged = new Map<string, NativePendingAttachment>();
  const bytes = new Map<string, number[]>();
  const sessionWorkspaces = new Map<string, string>();
  const stores = new Map([
    [1, 'store'],
    [2, 'store'],
    [3, 'other-store'],
  ]);
  const key = (sessionId: string, workspaceId?: string, generation = 1) =>
    JSON.stringify([
      stores.get(generation),
      workspaceId ?? sessionWorkspaces.get(sessionId),
      sessionId,
    ]);
  const read = (sessionId: string, workspaceId?: string, generation = 1) =>
    structuredClone(
      scopes.get(key(sessionId, workspaceId, generation)) ?? {
        kind: 'input.attachments' as const,
        revision: 0,
        attachments: [],
      },
    );
  const host: {
    before?: (request: NativeRequest) => Promise<void>;
    afterMove?: () => Promise<void>;
    afterWrite?: (
      request: Extract<NativeRequest, { method: 'input.attachments.write' }>,
    ) => Promise<void>;
    failure?: string;
    bridge: NativeBridge;
  } = {
    bridge: {
      watch: () => () => {},
      fileReferences: (files) =>
        files.map((file) => ({ name: file.name, uri: `file:///original/${file.name}` })),
      request: async (request): Promise<NativeResult> => {
        calls.push(request);
        await host.before?.(request);
        switch (request.method) {
          case 'input.attachments.read':
            return read(request.sessionId, request.workspaceId, request.generation);
          case 'input.attachments.move': {
            if (host.failure) throw Error(host.failure);
            const source = read('new-conversation', request.workspaceId, request.generation);
            const target = read(request.sessionId, request.workspaceId, request.generation);
            if (source.revision !== request.revision || target.revision !== request.targetRevision)
              throw Error('attachment_draft_conflict');
            const ids = new Set(target.attachments.map((item) => item.id));
            const moved: NativePendingAttachments = {
              kind: 'input.attachments',
              revision: target.revision + 1,
              attachments: [
                ...target.attachments,
                ...source.attachments.filter((item) => !ids.has(item.id)),
              ],
            };
            save(key('new-conversation', request.workspaceId, request.generation), {
              ...source,
              revision: source.revision + 1,
              attachments: [],
            });
            save(key(request.sessionId, request.workspaceId, request.generation), moved);
            await host.afterMove?.();
            return { ...structuredClone(moved), sourceRevision: source.revision + 1 };
          }
          case 'input.attachments.write': {
            if (host.failure) throw Error(host.failure);
            const previous = read(request.sessionId, request.workspaceId, request.generation);
            if (request.revision !== previous.revision) throw Error('attachment_draft_conflict');
            const attachments = request.attachments.map((item): NativePendingAttachment => {
              const material =
                staged.get(item.id) ?? previous.attachments.find((saved) => saved.id === item.id);
              if (item.kind !== 'reference' && item.state !== 'error' && !material)
                throw Error('attachment_bytes_missing');
              return { ...material, ...item, state: item.state ?? 'ready' };
            });
            const saved: NativePendingAttachments = {
              kind: 'input.attachments',
              revision: previous.revision + 1,
              attachments,
            };
            save(key(request.sessionId, request.workspaceId, request.generation), saved);
            await host.afterWrite?.(request);
            return structuredClone(saved);
          }
          case 'input.images.begin':
          case 'input.files.begin':
            staged.set(request.id, {
              id: request.id,
              name: request.name,
              kind: request.method === 'input.images.begin' ? 'image' : 'file',
              state: 'ready',
              size: request.size,
              mediaType: request.mediaType,
              ...('hash' in request ? { hash: request.hash } : {}),
            });
            bytes.set(request.id, []);
            return null;
          case 'input.images.append':
          case 'input.files.append': {
            const content =
              typeof request.data === 'string'
                ? [...Uint8Array.from(atob(request.data), (char) => char.charCodeAt(0))]
                : [...request.data];
            const target = bytes.get(request.id)!;
            expect(request.offset).toBe(target.length);
            target.push(...content);
            return null;
          }
          case 'input.images.release':
          case 'input.files.release':
            staged.delete(request.id);
            return null;
          case 'input.attachments.preview': {
            const saved = read(request.sessionId, request.workspaceId, request.generation);
            if (!saved.attachments.some((item) => item.id === request.id))
              throw Error('attachment_scope_mismatch');
            const content = bytes.get(request.id)!;
            return {
              kind: 'input.image.chunk',
              readId: request.id,
              offset: request.offset,
              nextOffset: content.length,
              data: btoa(String.fromCharCode(...content.slice(request.offset))),
              done: true,
            };
          }
          default:
            return null;
        }
      },
    },
  };
  return {
    host,
    calls,
    bytes,
    read,
    setSessionWorkspace(sessionId: string, workspaceId: string) {
      sessionWorkspaces.set(sessionId, workspaceId);
    },
    seed(
      sessionId: string,
      attachments: NativePendingAttachment[],
      workspaceId?: string,
      generation = 1,
    ) {
      save(key(sessionId, workspaceId, generation), {
        kind: 'input.attachments',
        revision: 1,
        attachments,
      });
    },
    appendDurable(sessionId: string, attachments: NativePendingAttachment[], workspaceId: string) {
      const prior = read(sessionId, workspaceId);
      const next = {
        ...prior,
        revision: prior.revision + 1,
        attachments: [...prior.attachments, ...attachments],
      };
      save(key(sessionId, workspaceId), next);
      return structuredClone(next);
    },
    recoverRejected(
      sessionId: string,
      revision: number,
      workspaceId: string,
      commandId: string,
    ): NativeAttachmentRecovery {
      const originals = snapshots.get(key(sessionId, workspaceId))?.get(revision);
      if (!originals) throw Error('recovery_original_snapshot_missing');
      const restored = originals.map((original, index) => {
        const item = { ...original, id: `${commandId}-recovered-${index}` };
        const content = bytes.get(original.id);
        if (content) bytes.set(item.id, [...content]);
        return item;
      });
      const prior = read(sessionId, workspaceId);
      const next = {
        ...prior,
        revision: prior.revision + 1,
        attachments: [...prior.attachments, ...restored],
      };
      save(key(sessionId, workspaceId), next);
      return {
        phase: 'restored',
        sessionId,
        workspaceId,
        revision: next.revision,
        ids: restored.map((item) => item.id),
      };
    },
    consume(sessionId: string, revision: number, workspaceId?: string) {
      const previous = read(sessionId, workspaceId);
      const bound = snapshots.get(key(sessionId, workspaceId))?.get(revision);
      if (!bound || previous.revision < revision) return false;
      const same = (a: NativePendingAttachment, b: NativePendingAttachment) =>
        (
          ['id', 'kind', 'name', 'state', 'mediaType', 'size', 'hash', 'uri', 'error'] as const
        ).every((field) => a[field] === b[field]);
      const attachments = previous.attachments.filter(
        (item) => !bound.some((original) => same(item, original)),
      );
      if (attachments.length === previous.attachments.length) return false;
      save(key(sessionId, workspaceId), {
        ...previous,
        revision: previous.revision + 1,
        attachments,
      });
      return true;
    },
  };
}

export async function fixture(
  main = durableHost(),
  options: { localFileReferences?: boolean; generation?: number } = {},
) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    Blob: globalThis.Blob,
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL,
  };
  const restoreLayout = prepareDesktopDom(dom);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Blob: dom.window.Blob,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const restoreWorker = installImagePreviewWorker();
  const previewBlobs = new Map<string, Blob>();
  let nextUrl = 0;
  URL.createObjectURL = (blob) => {
    const url = `blob:pending-${++nextUrl}`;
    previewBlobs.set(url, blob as Blob);
    return url;
  };
  URL.revokeObjectURL = () => {};
  const { createRoot } = await import('react-dom/client');
  const { Composer } = await import('../../../../../packages/ui/src/desktop/Composer');
  const root = createRoot(document.getElementById('root')!);
  let attachments!: ReturnType<typeof useNativeInputImages>;
  let currentScope = 'a',
    generation = options.generation ?? 1;
  let pendingSend: Promise<void> | undefined;
  const sends: { scope: string; revision: number | undefined; ids: string[]; text: string }[] = [];
  function Fixture() {
    const [texts, setTexts] = useState<Record<string, string>>({ a: '草稿 A', b: '草稿 B' });
    attachments = useNativeInputImages(
      main.host.bridge,
      generation,
      generation === 3 ? 'other-store' : 'store',
      options.localFileReferences,
    );
    const scope = currentScope;
    return (
      <Composer
        scopeKey={scope}
        draft={texts[scope] ?? ''}
        onChange={(value) => setTexts((prior) => ({ ...prior, [scope]: value }))}
        active={false}
        stopping={false}
        disabled={false}
        images={attachments.get(scope)}
        files={attachments.files(scope)}
        sendDisabled={attachments.blocked(scope)}
        imageError={attachments.error(scope)}
        onRemoveImage={(id) => attachments.removeIds([id])}
        onRemoveFile={(id) => attachments.removeIds([id])}
        onSend={() => {
          const ids = [...attachments.get(scope), ...attachments.files(scope)].map(
            (item) => item.id,
          );
          pendingSend = (async () => {
            const revision = attachments.error(scope)
              ? attachments.revisionForSend(scope)
              : await attachments.flush(scope);
            sends.push({ scope, revision, ids, text: texts[scope] ?? '' });
          })();
        }}
      />
    );
  }
  const render = async (scope = currentScope, nextGeneration = generation) => {
    currentScope = scope;
    generation = nextGeneration;
    await act(async () => root.render(<Fixture />));
  };
  await render();
  return {
    main,
    dom,
    sends,
    previewBlobs,
    get attachments() {
      return attachments;
    },
    file(name = 'photo.png', type = 'image/png') {
      return new dom.window.File([new Uint8Array([1, 2, 3])], name, { type }) as unknown as File;
    },
    render,
    async remount() {
      await act(async () => root.render(null));
      await render();
    },
    async send() {
      await act(async () =>
        document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click(),
      );
    },
    async settleSend() {
      await act(async () => pendingSend);
    },
    async close() {
      await act(async () => root.unmount());
      await new Promise((resolve) => setTimeout(resolve, 0));
      restoreLayout();
      const { createObjectURL, revokeObjectURL, ...globals } = previous;
      Object.assign(globalThis, globals);
      URL.createObjectURL = createObjectURL;
      URL.revokeObjectURL = revokeObjectURL;
      dom.window.close();
      restoreWorker();
    },
  };
}

export const sendButton = () =>
  document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!;
export const reference = (name: string) => ({ name, uri: `file:///local/${name}` });

export const pendingScope = JSON.stringify(['store', 'new-conversation', 'workspace']);
export const createdScope = JSON.stringify(['store', 'created-session']);

/** An accepted mixed input is later rejected before a Run or Message is admitted. */
export async function acceptedRecoveryFixture() {
  const f = await fixture();
  f.main.setSessionWorkspace('session-a', 'workspace');
  try {
    await act(async () => {
      await f.attachments.restore('a', 'session-a', 'workspace');
      await f.attachments.add('a', [f.file('original.png')]);
      const prepared = await f.attachments.fileReferences([
        f.file('original.pdf', 'application/pdf'),
      ]);
      f.attachments.addFiles('a', prepared);
      await f.attachments.flush('a');
    });
    await f.send();
    await f.settleSend();
    const receipt = f.sends[0]!;
    expect(f.main.consume('session-a', receipt.revision!, 'workspace')).toBe(true);
    await act(async () => {
      f.attachments.accepted('a', receipt.revision, receipt.ids);
      await f.attachments.flush('a');
    });
    expect(f.attachments.get('a')).toEqual([]);
    expect(f.attachments.files('a')).toEqual([]);
    return { f, receipt };
  } catch (error) {
    await f.close();
    throw error;
  }
}

export const attachmentIds = (f: Awaited<ReturnType<typeof fixture>>, scope = 'a') =>
  [...f.attachments.get(scope), ...f.attachments.files(scope)].map((item) => item.id).sort();
