import type { Message } from '@kite-ai/client';
import {
  Button,
  type Message as DesktopMessage,
  FileChanges,
  FileDiff,
  ScrollArea,
  Spinner,
} from '@kite-ai/ui/desktop';
import { useEffect, useState } from 'react';
import type {
  DesktopEditor,
  NativeFileChange,
  NativeFileChangeDetail,
} from './file-changes-bridge';
import type { NativeBridge, NativeSelection } from './native-bridge';
import { useNativeFileTargets } from './native-file-targets';
import { humanReadableOperationError } from './native-message';

function ChangeDetail({
  bridge,
  generation,
  entry,
  editor,
  view = 'diff',
  child = false,
}: {
  bridge: NativeBridge;
  generation: number;
  entry: NativeFileChange;
  editor: DesktopEditor;
  view?: 'diff' | 'snapshot';
  child?: boolean;
}) {
  const [body, setBody] = useState<NativeFileChangeDetail>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [opening, setOpening] = useState(false);
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    if (entry.preview === 'unavailable') return;
    const readId = `${revision}-${crypto.randomUUID()}`;
    let active = true;
    const close = () => {
      if (!active) return;
      active = false;
      void bridge
        .request(
          child
            ? { method: 'background.child.file.close', surface: 'environment', generation, readId }
            : { method: 'fileChanges.close', generation, readId },
        )
        .catch(() => {});
    };
    setError('');
    setBody(undefined);
    const request = bridge.request(
      child
        ? {
            method: 'background.child.file',
            surface: 'environment',
            generation,
            changeId: entry.changeId,
            readId,
            offset,
            view,
          }
        : {
            method: 'fileChanges.detail',
            generation,
            changeId: entry.changeId,
            readId,
            offset,
            view,
          },
    );
    void request
      .then((value) => {
        if (!active) return;
        if (
          !value ||
          !('changeId' in value) ||
          !('kind' in value) ||
          value.kind !== 'fileChanges.detail' ||
          value.changeId !== entry.changeId
        )
          throw Error('file_change_identity_mismatch');
        setBody(value);
      })
      .catch(() => {
        if (active) setError('文件操作的原记录目前不可读，请重新读取。');
      })
      .finally(close);
    return close;
  }, [bridge, generation, entry.changeId, entry.preview, revision, offset, view, child]);
  async function open() {
    setOpening(true);
    setError('');
    try {
      await bridge.request({
        method: 'fileChanges.open',
        generation,
        changeId: entry.changeId,
        editor,
      });
    } catch (cause) {
      const code = (cause as { code?: string }).code ?? (cause as Error).message;
      setError(
        code === 'file_editor_open_failed' ||
          code === 'file_application_unavailable' ||
          code === 'file_application_target_unsupported'
          ? humanReadableOperationError(code)
          : '无法打开文件，请确认文件仍在当前项目中并重新读取记录。',
      );
    } finally {
      setOpening(false);
    }
  }
  const message: DesktopMessage = {
    id: entry.messageId,
    role: 'tool',
    text: '',
    settled: true,
    ...(body?.text !== undefined
      ? { toolResult: { ok: true, stdout: body.text, status: 'success' } as const }
      : {}),
  };
  return (
    <>
      {entry.path && entry.openable && (
        <Button className="file-link" disabled={opening} onClick={() => void open()}>
          打开当前文件：{entry.path}
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
      {error && entry.preview === 'available' && (
        <Button
          onClick={() => {
            setRevision((value) => value + 1);
          }}
        >
          重新读取历史内容
        </Button>
      )}
      {body?.unavailableReason === 'snapshot_too_large' ? (
        <p role="status">
          本次历史全文超过 1 MiB，未加载。可阅读有界差异；编辑器打开的是当前文件，不是本次历史版本。
        </p>
      ) : entry.preview === 'unavailable' || (body && body.text === undefined) ? (
        <p>历史记录未保存可读差异，不会从当前文件内容重建。</p>
      ) : body?.text !== undefined ? (
        <>
          {body.truncated && (
            <p role="status">差异预览已截断或省略部分内容；编辑器打开文件的当前内容。</p>
          )}
          {body.snapshot ? (
            <>
              <p>本次交付的历史版本；后续编辑不会改变此内容。</p>
              <ScrollArea
                className="tool-snapshot-scroll"
                fade="y"
                viewportClassName="tool-detail-viewport"
                viewportProps={{ role: 'region', 'aria-label': '交付文件历史内容', tabIndex: 0 }}
              >
                <pre
                  className="tool-file-snapshot"
                  style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
                >
                  {body.text}
                </pre>
              </ScrollArea>
              {offset > 0 && <Button onClick={() => setOffset(0)}>回到开头</Button>}
              {body.nextOffset != null && (
                <Button onClick={() => setOffset(body.nextOffset!)}>读取下一段</Button>
              )}
            </>
          ) : (
            <FileDiff message={message} path={entry.path} scope="operation" />
          )}
        </>
      ) : !error ? (
        <Spinner size={16} aria-label={view === 'diff' ? '正在读取本次差异' : '正在读取历史版本'} />
      ) : null}
    </>
  );
}

/** A delivery is readable from its own message, including when the current file is gone. */
export function NativeOutputFile(props: {
  bridge: NativeBridge;
  generation: number;
  entry: NativeFileChange;
  editor: DesktopEditor;
  child?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>查看本次交付的文件</summary>
      {open && <ChangeDetail {...props} view="snapshot" />}
    </details>
  );
}

/** Original FileChanges presentation; metadata scans and expanded bodies own only GETs. */
export function NativeFileChanges({
  bridge,
  generation,
  selection,
  historyEpoch,
  messages,
  historyComplete,
  editor,
}: {
  bridge: NativeBridge;
  generation: number;
  selection: NativeSelection;
  historyEpoch: number;
  messages: readonly Message[];
  historyComplete: boolean;
  editor: DesktopEditor;
}) {
  const targets = useNativeFileTargets({ bridge, generation, selection, historyEpoch, messages });
  const entries = targets.entries;
  return (
    <>
      {targets.error && <p role="alert">{targets.error}</p>}
      {targets.error && <Button onClick={() => targets.retry()}>重新读取文件操作</Button>}
      <FileChanges
        loading={targets.loading || !historyComplete}
        messages={entries.map((entry) => ({
          id: entry.messageId,
          role: 'tool',
          text: '',
          settled: true,
          changedFile: entry.path,
          changeConfirmed: true,
        }))}
        renderDetail={(message) => {
          const entry = entries.find((entry) => entry.messageId === message.id)!;
          return (
            <ChangeDetail
              key={entry.changeId}
              bridge={bridge}
              generation={generation}
              entry={entry}
              editor={editor}
            />
          );
        }}
      />
    </>
  );
}
