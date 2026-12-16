import type { Message } from '@kite-ai/client';
import {
  Button,
  type Message as DesktopMessage,
  FileChanges,
  FileDiff,
  ScrollArea,
  Spinner,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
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
  const localize = useTranslation('content');

  const [body, setBody] = useState<NativeFileChangeDetail>();
  const [error, setError] = useState<
    '' | 'fileRecordUnavailableReload' | 'cannotOpenFileVerifyItIsIn' | { code: string }
  >('');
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
        if (active) setError('fileRecordUnavailableReload');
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
          ? { code }
          : 'cannotOpenFileVerifyItIsIn',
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
          {localize('openCurrentFile')}
          {entry.path}
        </Button>
      )}
      {error && (
        <p role="alert">
          {typeof error === 'string' ? localize(error) : humanReadableOperationError(error.code)}
        </p>
      )}
      {error && entry.preview === 'available' && (
        <Button
          onClick={() => {
            setRevision((value) => value + 1);
          }}
        >
          {localize('reloadHistory')}
        </Button>
      )}
      {body?.unavailableReason === 'snapshot_too_large' ? (
        <p role="status">{localize('historyExceeds1MiBOnlyTheBounded')}</p>
      ) : entry.preview === 'unavailable' || (body && body.text === undefined) ? (
        <p>{localize('noReadableDiffSavedItWillNot')}</p>
      ) : body?.text !== undefined ? (
        <>
          {body.truncated && (
            <p role="status">{localize('diffTruncatedEditorOpensTheCurrentFile')}</p>
          )}
          {body.snapshot ? (
            <>
              <p>{localize('deliveredVersionLaterEditsDoNotAffect')}</p>
              <ScrollArea
                className="tool-snapshot-scroll"
                fade="y"
                viewportClassName="tool-detail-viewport"
                viewportProps={{
                  role: 'region',
                  'aria-label': localize('deliveredFileHistory'),
                  tabIndex: 0,
                }}
              >
                <pre
                  className="tool-file-snapshot"
                  style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
                >
                  {body.text}
                </pre>
              </ScrollArea>
              {offset > 0 && (
                <Button onClick={() => setOffset(0)}>{localize('backToStart')}</Button>
              )}
              {body.nextOffset != null && (
                <Button onClick={() => setOffset(body.nextOffset!)}>
                  {localize('loadNextSection')}
                </Button>
              )}
            </>
          ) : (
            <FileDiff message={message} path={entry.path} scope="operation" />
          )}
        </>
      ) : !error ? (
        <Spinner
          size={16}
          aria-label={
            view === 'diff' ? localize('loadingDiff') : localize('loadingHistoricalVersion')
          }
        />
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
  const localize = useTranslation('content');

  const [open, setOpen] = useState(false);
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{localize('viewDeliveredFiles')}</summary>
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
  const localize = useTranslation('content');

  const targets = useNativeFileTargets({ bridge, generation, selection, historyEpoch, messages });
  const entries = targets.entries;
  return (
    <>
      {targets.error && <p role="alert">{targets.error}</p>}
      {targets.error && (
        <Button onClick={() => targets.retry()}>{localize('reloadFileOperations')}</Button>
      )}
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
