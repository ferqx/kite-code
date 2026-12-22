import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Composer } from '../../../packages/ui/src/desktop/Composer';
import { Conversation } from '../../../packages/ui/src/desktop/Conversation';
import { ConversationCache } from '../../../packages/ui/src/desktop/ConversationCache';
import type { NativeBridge, NativeRequest, NativeResult } from '../src/native-bridge';
import { useNativeInputImages } from '../src/native-input-images';
import { NativePendingAttachments, NativeUserImages } from '../src/native-user-images';
import '../src/native-tailwind.css';
import '@kite-ai/ui/desktop/style.css';

export type AttachmentLayout = {
  files: number;
  images: number;
  text: string;
  phase: 'sending' | 'saved' | 'failed';
  reply?: string;
};
const documentAttachmentNames = [
  '设计说明.pdf',
  '尺寸规范.xlsx',
  '项目介绍.docx',
  '设计评审.PPTX',
  '库存.accdb',
  '确认邮件.msg',
  '会议笔记.one',
  '处理流程.vsdx',
  '项目排期.mpp',
  '宣传册.pub',
  '协作清单.loop',
  '研讨白板.whiteboard',
  '申请表.xsn',
  '演示视频.clipchamp',
  '团队站点.sppkg',
];
const metrics = {
  conversions: 0,
  peakConversions: 0,
  active: 0,
  imageReads: 0,
  originalBytes: 0,
  originalMatches: 0,
  elapsedMs: 0,
  longestTaskMs: 0,
  maxFrameGapMs: 0,
  measuring: false,
  lastCopied: '',
};
const OriginalWorker = Worker;
class MeasuredWorker extends OriginalWorker {
  private converting = false;
  constructor(url: string | URL, options?: WorkerOptions) {
    super(url, options);
    this.addEventListener('message', () => {
      this.finished();
    });
    this.addEventListener('error', () => {
      this.finished();
    });
  }
  private finished() {
    if (this.converting) metrics.active--;
    this.converting = false;
  }
  override postMessage(value: unknown, options?: Transferable[] | StructuredSerializeOptions) {
    if (value && typeof value === 'object' && 'source' in value && value.source instanceof Blob) {
      metrics.conversions++;
      metrics.active++;
      this.converting = true;
      metrics.peakConversions = Math.max(metrics.peakConversions, metrics.active);
    }
    if (Array.isArray(options)) super.postMessage(value, options);
    else super.postMessage(value, options);
  }
  override terminate() {
    this.finished();
    super.terminate();
  }
}
Object.defineProperty(window, 'Worker', { value: MeasuredWorker });
new PerformanceObserver((list) => {
  if (metrics.measuring)
    for (const entry of list.getEntries())
      metrics.longestTaskMs = Math.max(metrics.longestTaskMs, entry.duration);
}).observe({ type: 'longtask' });
let lastFrame = performance.now();
requestAnimationFrame(function frame(now) {
  if (metrics.measuring) metrics.maxFrameGapMs = Math.max(metrics.maxFrameGapMs, now - lastFrame);
  lastFrame = now;
  requestAnimationFrame(frame);
});
let files: File[] = [],
  sourceBytes: Uint8Array[] = [],
  hashes: string[] = [];
// Standalone Chrome has no Electron preload. Only display the generated JPEG fixtures.
window.kiteNativeImageDisplay ??= {
  async render({ bytes, mediaType, edge, region }) {
    const index = sourceBytes.findIndex(
      (source) => source.length === bytes.length && source.every((b, i) => b === bytes[i]),
    );
    if (index < 0 || region || mediaType !== 'image/jpeg')
      return { ok: false, code: 'native_image_display_invalid' };
    const bitmap = await createImageBitmap(files[index]!);
    try {
      const { width: sourceWidth, height: sourceHeight } = bitmap;
      const scale = Math.min(1, edge / Math.max(sourceWidth, sourceHeight));
      const width = Math.round(sourceWidth * scale),
        height = Math.round(sourceHeight * scale);
      const target = new OffscreenCanvas(width, height);
      target.getContext('2d')!.drawImage(bitmap, 0, 0, width, height);
      const result = await target.convertToBlob({ type: 'image/webp' });
      return {
        ok: true,
        value: {
          bytes: new Uint8Array(await result.arrayBuffer()),
          mimeType: 'image/webp',
          width,
          height,
          sourceWidth,
          sourceHeight,
          animated: false,
          frame: 'static',
        },
      };
    } finally {
      bitmap.close();
    }
  },
  cancel() {},
};
const drafts = new Map<string, { hash: string; chunks: Uint8Array[] }>();
const leases = new Map<string, number>();
const digest = async (data: BufferSource) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
const bridge: NativeBridge = {
  watch: () => () => {},
  async request(request: NativeRequest): Promise<NativeResult> {
    if (request.method === 'input.images.begin')
      drafts.set(request.id, { hash: request.hash, chunks: [] });
    if (request.method === 'input.images.append')
      drafts
        .get(request.id)!
        .chunks.push(Uint8Array.from(atob(request.data), (byte) => byte.charCodeAt(0)));
    if (request.method === 'input.images.finish') {
      const draft = drafts.get(request.id)!;
      const buffer = await new Blob(draft.chunks as BlobPart[]).arrayBuffer();
      metrics.originalBytes += buffer.byteLength;
      if ((await digest(buffer)) === draft.hash && hashes.includes(draft.hash))
        metrics.originalMatches++;
    }
    if (request.method === 'input.images.release') drafts.delete(request.id);
    if (request.method === 'input.image.open') {
      metrics.imageReads++;
      leases.set(request.readId, request.index);
      return {
        kind: 'input.image.open',
        readId: request.readId,
        mediaType: 'image/jpeg',
        size: sourceBytes[request.index]!.length,
        hash: hashes[request.index]!,
      };
    }
    if (request.method === 'input.image.read') {
      const bytes = sourceBytes[leases.get(request.readId)!]!;
      const data = bytes.subarray(request.offset, request.offset + 65536);
      return {
        kind: 'input.image.chunk',
        readId: request.readId,
        offset: request.offset,
        nextOffset: request.offset + data.length,
        done: request.offset + data.length === bytes.length,
        data: btoa(String.fromCharCode(...data)),
      };
    }
    if (request.method === 'input.image.close') leases.delete(request.readId);
    return null;
  },
};
function App() {
  const attachments = useNativeInputImages(bridge, 1, 'store');
  const [view, setView] = useState('draft'),
    [version, setVersion] = useState(1),
    [draft, setDraft] = useState('');
  const [layout, setLayout] = useState<AttachmentLayout>();
  const [mount, setMount] = useState(0);
  const messageFiles = layout
    ? Array.from({ length: layout.files }, (_, index) => ({
        name: documentAttachmentNames[index % documentAttachmentNames.length]!,
        uri: `file:///synthetic/${index}`,
      }))
    : [];
  const messageImages = files.slice(0, layout?.images ?? files.length).map((file, index) => ({
    name: file.name,
    reference: {
      id: `image-${index}`,
      storeId: 'store',
      sessionId: 'a',
      subjectId: 'owner',
      scope: { kind: 'session' as const, id: 'a' },
      mediaType: 'image/jpeg' as const,
      size: String(file.size),
      hash: hashes[index]!,
    },
  }));
  const api = {
    addOfficeDraft() {
      attachments.addFiles(
        'draft',
        documentAttachmentNames.map((name) => ({ name, uri: `file:///synthetic/${name}` })),
      );
    },
    layout(next: AttachmentLayout) {
      setLayout(next);
      setView('a');
    },
    reopen() {
      setMount((value) => value + 1);
    },
    async formats() {
      const canvas = new OffscreenCanvas(8, 4);
      const context = canvas.getContext('2d')!;
      context.fillStyle = 'rgba(255, 0, 0, 0.5)';
      context.fillRect(0, 0, 8, 4);
      const inputs = [
        await canvas.convertToBlob({ type: 'image/png' }),
        await canvas.convertToBlob({ type: 'image/webp' }),
        new Blob(
          [
            Uint8Array.from(
              atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'),
              (byte) => byte.charCodeAt(0),
            ),
          ],
          { type: 'image/gif' },
        ),
      ];
      const jpeg = new Uint8Array(
        await (await canvas.convertToBlob({ type: 'image/jpeg' })).arrayBuffer(),
      );
      const exif = new Uint8Array([
        255, 225, 0, 34, 69, 120, 105, 102, 0, 0, 73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1,
        0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0,
      ]);
      inputs.push(new Blob([jpeg.subarray(0, 2), exif, jpeg.subarray(2)], { type: 'image/jpeg' }));
      const results = [];
      for (const input of inputs) {
        const preview = await attachments.previews.prepare(
          input,
          await digest(await input.arrayBuffer()),
          new AbortController().signal,
        );
        const bitmap = await createImageBitmap(preview.blob);
        const output = new OffscreenCanvas(bitmap.width, bitmap.height),
          ctx = output.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        results.push({
          type: input.type,
          outputType: preview.blob.type,
          width: bitmap.width,
          height: bitmap.height,
          alpha: ctx.getImageData(0, 0, 1, 1).data[3],
        });
        bitmap.close();
        output.width = output.height = 0;
      }
      canvas.width = canvas.height = 0;
      return results;
    },
    async generate() {
      const worker = new Worker(
        new URL('./image-previews-source-worker.fixture.ts', import.meta.url),
        { type: 'module' },
      );
      const blobs = await new Promise<Blob[]>((resolve, reject) => {
        worker.onmessage = (event) => resolve(event.data);
        worker.onerror = reject;
        worker.postMessage(null);
      });
      worker.terminate();
      files = blobs.map(
        (blob, index) => new File([blob], `photo-${index}.jpg`, { type: blob.type }),
      );
      sourceBytes = await Promise.all(
        files.map(async (file) => new Uint8Array(await file.arrayBuffer())),
      );
      hashes = await Promise.all(sourceBytes.map((bytes) => digest(bytes.buffer as ArrayBuffer)));
      return files.reduce((sum, file) => sum + file.size, 0);
    },
    async add() {
      metrics.measuring = true;
      metrics.longestTaskMs = metrics.maxFrameGapMs = 0;
      lastFrame = performance.now();
      const start = performance.now();
      await attachments.add('draft', files);
      metrics.elapsedMs = performance.now() - start;
      metrics.measuring = false;
    },
    clearDraft() {
      attachments.removeIds(attachments.get('draft').map((image) => image.id));
    },
    select(id: string) {
      setView(id);
      setVersion((value) => value + 1);
    },
    refresh() {
      setVersion((value) => value + 1);
    },
    snapshot() {
      return {
        ...metrics,
        previews: [...document.querySelectorAll<HTMLImageElement>('img')].map((image) => ({
          src: image.src,
          width: image.naturalWidth,
          height: image.naturalHeight,
          decoded: image.complete,
        })),
        errors: attachments
          .get('draft')
          .map((image) => image.error ?? image.previewError)
          .filter(Boolean),
      };
    },
  };
  Object.assign(window, { imagePreviewFixture: api });
  return (
    <div
      className="kite-client"
      style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}
    >
      <nav>
        <button type="button" onClick={() => api.select('draft')}>
          输入区
        </button>
        <button type="button" onClick={() => api.select('a')}>
          会话A
        </button>
        <button type="button" onClick={() => api.select('b')}>
          会话B
        </button>
      </nav>
      {view === 'draft' ? (
        <Composer
          scopeKey="draft"
          draft={draft}
          onChange={setDraft}
          disabled={false}
          active={false}
          stopping={false}
          files={attachments.files('draft')}
          images={attachments.get('draft')}
          onRemoveFile={(id) => attachments.removeIds([id])}
          onRemoveImage={(id) => attachments.removeIds([id])}
        />
      ) : (
        <ConversationCache
          identity={view}
          visible
          loading={false}
          cache={{ scope: 'window/store', revision: '0', readActive: true }}
        >
          <Conversation
            key={`${view}/${mount}`}
            loading={false}
            selected
            connected
            saveReading={() => {}}
            writeClipboardText={async (text) => {
              metrics.lastCopied = text;
            }}
            messages={[
              {
                id: view,
                role: 'user',
                text: view === 'a' ? (layout?.text ?? '十张原图的缩略图预览') : '另一个会话',
                settled: !layout || layout.phase === 'saved',
                createdAtMs: 1792727100000,
                hasAttachments: view === 'a' && !!(messageFiles.length || messageImages.length),
                ...(layout && layout.phase !== 'saved' ? { delivery: layout.phase } : {}),
              },
              ...(layout?.reply && view === 'a'
                ? [{ id: 'reply', role: 'assistant' as const, text: layout.reply, settled: false }]
                : []),
            ]}
            renderMessageContent={
              layout
                ? (model) => (
                    <>
                      {model.text && <p className="user-text">{model.text}</p>}
                      {model.delivery === 'failed' && (
                        <p className="delivery-status" role="alert">
                          发送失败，原文已保留。
                        </p>
                      )}
                    </>
                  )
                : undefined
            }
            renderMessageAttachments={() =>
              view !== 'a' ? null : layout && layout.phase !== 'saved' ? (
                <NativePendingAttachments files={messageFiles} images={messageImages} />
              ) : (
                <NativeUserImages
                  bridge={bridge}
                  previews={attachments.previews}
                  generation={1}
                  viewSelection={version}
                  historyEpoch={0}
                  readAvailable
                  message={{
                    id: 'message-a',
                    sessionId: 'a',
                    seq: '1',
                    runId: null,
                    role: 'user',
                    status: 'complete',
                    content: '',
                    files: messageFiles,
                    images: messageImages,
                  }}
                />
              )
            }
          />
        </ConversationCache>
      )}
    </div>
  );
}
declare global {
  interface Window {
    imagePreviewFixture: {
      addOfficeDraft: () => void;
      layout: (next: AttachmentLayout) => void;
      reopen: () => void;
      generate: () => Promise<number>;
      formats: () => Promise<
        {
          type: string;
          outputType: string;
          width: number;
          height: number;
          alpha: number | undefined;
        }[]
      >;
      add: () => Promise<void>;
      clearDraft: () => void;
      select: (id: string) => void;
      refresh: () => void;
      snapshot: () => typeof metrics & {
        previews: { src: string; width: number; height: number; decoded: boolean }[];
        errors: string[];
      };
    };
  }
}
createRoot(document.getElementById('root')!).render(<App />);
