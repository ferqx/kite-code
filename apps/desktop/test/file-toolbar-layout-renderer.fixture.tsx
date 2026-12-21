/** The real local and output file preview components, using only scoped synthetic preview receipts. */
import { createRoot } from 'react-dom/client';
import type { NativeBridge, NativeRequest, NativeResult } from '../src/native-bridge';
import { NativeFilePreview } from '../src/native-file-preview';
import { NativeLocalFilePreview } from '../src/native-local-file-preview';
import '../../../packages/ui/src/desktop/style.css';
import '../src/native-tailwind.css';

const parameters = new URLSearchParams(location.search);
const origin = parameters.get('origin');
const mediaType = parameters.get('mediaType') ?? 'image/png';
const name = 'same-name.png';
const outputTarget = {
  storeId: 'store',
  sessionId: 'session',
  fileId: 'file',
  locator: { kind: 'delivery' as const, key: 'delivery/file' },
};
const bridge: NativeBridge = {
  presentPreviewLayout() {},
  async presentPreviewLayoutAsync({ previewId, generation }) {
    return { previewId, generation };
  },
  watch: () => () => {},
  async request(request: NativeRequest): Promise<NativeResult> {
    switch (request.method) {
      case 'localPreview.open':
      case 'outputs.preview.open':
        return {
          kind: 'outputs.preview',
          status: 'ready',
          mediaType,
          ...(['image/png', 'image/svg+xml'].includes(mediaType) ? { imageZoom: true } : {}),
        };
      case 'outputs.info':
        return {
          kind: 'outputs.info',
          file: {
            ...outputTarget,
            name,
            mediaType,
            size: '100',
            publishedAt: '2026-12-21T00:00:00Z',
            ownerRunId: 'run',
          },
        };
      case 'outputs.preview.control':
        return request.control.kind === 'image-zoom'
          ? {
              kind: 'outputs.preview.imageZoom',
              zoom: { fit: true, scale: 0.5, minimum: 0.01 },
            }
          : null;
      default:
        return null;
    }
  },
};
createRoot(document.getElementById('root')!).render(
  <div className="kite-client">
    {origin === 'local' ? (
      <NativeLocalFilePreview
        generation={1}
        bridge={bridge}
        target={{
          kind: 'local-preview',
          storeId: 'store',
          sessionId: 'session',
          handleId: 'local',
          name,
          mediaType,
        }}
      />
    ) : (
      <NativeFilePreview
        generation={1}
        bridge={bridge}
        target={outputTarget}
        onEdit={() => {}}
        onSave={() => {}}
      />
    )}
  </div>,
);
