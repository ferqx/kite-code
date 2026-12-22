import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { NativeBridge, NativeRequest } from '../src/native-bridge';
import { NativeSettingsSelect } from '../src/native-settings-select';

import '../../../packages/ui/src/desktop/style.css';
import '../src/native-tailwind.css';

const { NativeFilePreview } = await import('../src/native-file-preview');
const { NativeLocalFilePreview } = await import('../src/native-local-file-preview');
const api = (window as unknown as { readonlyFixture: NativeBridge }).readonlyFixture;
const settingsOptions = Array.from({ length: 24 }, (_, index) => ({
  value: String(index),
  label: index === 23 ? `Model-${'very-long-model-name-'.repeat(6)}Last` : `Mode ${index}`,
  disabled: index === 1,
}));
function Fixture() {
  const [id, setId] = useState<string>();
  const [issue, setIssue] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [mode, setMode] = useState('0');
  const [local, setLocal] = useState<{
    handleId: string;
    name: string;
    mediaType: string;
    storeId: string;
    sessionId: string;
    uploaded?: true;
  }>();
  const [saved, setSaved] = useState<string>();
  const [marks, setMarks] = useState<import('../src/use-office-marks').OfficeMarks>();
  const openSource = async (
    request: Extract<NativeRequest, { method: 'messageFile.open' | 'input.file.preview' }>,
  ) => {
    try {
      const result = await api.request(request);
      if (!result || !('handleId' in result)) throw Error('fixture_source_unavailable');
      setLocal({ ...result, uploaded: result.kind === 'input.file.preview' ? true : undefined });
    } catch (error) {
      setIssue(String(error));
    }
  };
  return (
    <div className="kite-client">
      <button type="button" id="open" onClick={() => setId('A')}>
        Fixture open
      </button>
      <button type="button" id="replace" onClick={() => setId('B')}>
        Fixture replace
      </button>
      <button type="button" id="word" onClick={() => setId('notes')}>
        Fixture Word notes
      </button>
      <button type="button" id="pdf" onClick={() => setId('pdf')}>
        Fixture PDF
      </button>
      {document.documentElement.hasAttribute('data-preview-actions') && (
        <>
          <button type="button" id="binary" onClick={() => setId('binary')}>
            Fixture binary
          </button>
          <button type="button" id="show-settings" onClick={() => setShowSettings(true)}>
            Fixture settings
          </button>
        </>
      )}
      {document.documentElement.hasAttribute('data-selection-sources') && (
        <>
          <button
            type="button"
            id="reply-file"
            onClick={async () => {
              await openSource({
                method: 'messageFile.open',
                generation: 1,
                viewSelection: 1,
                historyEpoch: 1,
                messageId: 'reply',
                path: 'reply-sales.bin',
                editor: 'vscode',
              });
            }}
          >
            reply-sales.bin
          </button>
          <button
            type="button"
            id="uploaded-file"
            onClick={() =>
              void openSource({
                method: 'input.file.preview',
                generation: 1,
                viewSelection: 1,
                historyEpoch: 1,
                messageId: 'upload',
                referenceId: 'input-file-upload',
              })
            }
          >
            uploaded.xlsx
          </button>
        </>
      )}
      <div
        className="client-content-frame client-main-panel"
        style={{ height: 'calc(100vh - 32px)' }}
      >
        {id && (
          <NativeFilePreview
            bridge={api}
            generation={1}
            target={{
              storeId: 'store',
              sessionId: 'session',
              fileId: id,
              locator: { kind: 'delivery', key: `delivery/${id}` },
            }}
            onEdit={() => {
              throw Error('unexpected edit');
            }}
            onSave={() => {
              throw Error('unexpected save');
            }}
            onError={setIssue}
          />
        )}
        {local && (
          <NativeLocalFilePreview
            key={local.handleId}
            marks={local.uploaded ? undefined : marks}
            bridge={api}
            generation={1}
            target={{ kind: 'local-preview', ...local }}
            onRequestEdit={async (request) => {
              if (request.draft) {
                setSaved(JSON.stringify(request.draft));
                const selection = request.draft.context.selection!;
                const items = [{ number: 1, selection }];
                if (selection.kind === 'excel' && 'cells' in selection) {
                  const last = selection.cells.at(-1)!;
                  items.push({
                    number: 2,
                    selection: { ...selection, range: last.address, cells: [last] },
                  });
                }
                setMarks({
                  kind: 'reference-marks',
                  onEdit: (n, anchor) => {
                    if (
                      anchor.width <= 0 ||
                      anchor.x < 0 ||
                      anchor.y < 0 ||
                      anchor.x >= innerWidth ||
                      anchor.y >= innerHeight
                    )
                      return;
                    document.body.dataset.openQuote = String(n);
                  },
                  sourceHash: request.draft.context.sourceHash,
                  items,
                });
                return { status: 'accepted' };
              }
              const result = await api.request({
                method: 'localPreview.submit',
                generation: 1,
                sessionId: local.sessionId,
                intent: {
                  kind: 'run.start',
                  commandId: crypto.randomUUID(),
                  expectedStoreId: local.storeId,
                  content: 'ignored',
                },
                ...request,
              });
              if (!result || !('phase' in result) || result.phase !== 'accepted')
                throw Error('fixture_submit_failed');
              return { status: 'accepted' };
            }}
          />
        )}
      </div>
      {saved && (
        <span id="saved-reference" hidden>
          {saved}
        </span>
      )}
      {issue && <output>{issue}</output>}
      {showSettings && (
        <div
          role="dialog"
          aria-label="Fixture settings"
          style={{ position: 'fixed', inset: 'auto 8px 8px auto', width: 260, height: 216 }}
        >
          <NativeSettingsSelect
            aria-label="Fixture mode"
            style={{ position: 'absolute', inset: 'auto 8px 8px', width: 244 }}
            options={settingsOptions}
            value={mode}
            onValueChange={setMode}
          />
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
