import { fitsPromptBudget } from '@kite-ai/trajectory';
import type { SessionFileTarget } from '@kite-ai/ui/desktop';
import { Button, exceedsMessageTokens } from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useLayoutEffect, useRef, useState } from 'react';
import { officeBlock } from './content-references';
import { canOpenPreviewInDefaultApp } from './file-preview-actions';
import { previewOfficeKind } from './file-preview-format';
import type { NativeBridge } from './native-bridge';
import {
  type FilePreviewState,
  filePreviewFailure,
  NativeFilePreviewStatus,
} from './native-file-preview-status';
import { NativeImageZoom } from './native-image-zoom';
import { createOfficePreviewFrame } from './native-office-frame';
import { NativeOfficeToolbar, NativePreviewToolbar } from './native-office-toolbar';
import { actionFailure, type NativePreviewActions } from './native-preview-file-actions';
import { type PreviewDisplayIssue, presentNativePreview } from './native-preview-presentation';
import type {
  LocalOfficePreviewInteraction,
  LocalOfficeRequest,
  OfficePreviewControl,
  OfficeRequestOutcome,
} from './output-files-bridge';
import { officeMarkAnchor, useOfficeMarks } from './use-office-marks';

type Target = Extract<SessionFileTarget, { kind: 'local-preview' }>;
type Props = {
  marks?: import('./use-office-marks').OfficeMarks;
  bridge?: NativeBridge;
  generation: number;
  target: Target;
  onRequestEdit?: (
    request: LocalOfficeRequest & { draft?: import('./output-files-bridge').OfficeInlineRequest },
  ) => Promise<OfficeRequestOutcome>;
  onError?: (message: string) => void;
};
/** Use the scoped local read handle for preview and selection requests. */
export function NativeLocalFilePreview(props: Props) {
  const { generation, target } = props;
  return (
    <LocalFilePreview
      key={JSON.stringify([generation, target.storeId, target.sessionId, target.handleId])}
      {...props}
    />
  );
}
function LocalFilePreview({ marks, bridge, generation, target, onRequestEdit, onError }: Props) {
  const uiText = useTranslation('activity');
  const contentText = useTranslation('content');

  const viewport = useRef<HTMLDivElement>(null);
  const preview = useRef<string | undefined>(undefined);
  const currentMarks = useRef(marks);
  currentMarks.current = marks;
  const requestEdit = useRef(onRequestEdit);
  requestEdit.current = onRequestEdit;
  const [previewMediaType, setPreviewMediaType] = useState<string>();
  const [imageZoom, setImageZoom] = useState(false);
  const office = previewOfficeKind(target.name, previewMediaType ?? target.mediaType);
  const [issue, setIssue] = useState<
    | PreviewDisplayIssue
    | 'previewReceiptUnavailableCheckOriginalRequestIn'
    | 'previewZoomFailedRetry'
    | 'imageZoomFailedRetry'
    | 'selectionNavigationFailedRetry'
  >('');
  const [requestOpen, setRequestOpen] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [slideEditor, setSlideEditor] = useState<boolean>();
  const [hash, setHash] = useState<string>();
  useOfficeMarks(bridge, generation, preview.current, hash, requestOpen, marks, () =>
    setIssue('selectionNavigationFailedRetry'),
  );
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [excelInteraction, setExcelInteraction] =
    useState<Pick<LocalOfficePreviewInteraction, 'selection' | 'excelSelection'>>();
  const [status, setStatus] = useState<FilePreviewState>('loading');
  const [retry, setRetry] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry explicitly reopens the same scoped read handle.
  useLayoutEffect(() => {
    if (!bridge || !viewport.current) return;
    let cancelled = false;
    let revoked = false;
    let checking = false;
    let ready = false;
    let officeKind: ReturnType<typeof previewOfficeKind>;
    let reading = false;
    const submitted = new Set<string>();
    const outcomes = new Map<
      string,
      { outcome: OfficeRequestOutcome; attempts: number; settled: boolean; settling: boolean }
    >();
    const previewId = crypto.randomUUID();
    preview.current = previewId;
    const unavailable = (reason?: 'access' | 'interrupted') => {
      if (cancelled) return;
      revoked = true;
      ready = false;
      setStatus(
        reason === 'access'
          ? {
              key: 'fileOrAccessChangedCloseAndReopen',
              sourceUnavailable: true,
            }
          : { key: 'previewInterrupted', retry: true },
      );
    };
    const frame = createOfficePreviewFrame(
      viewport.current,
      bridge,
      generation,
      previewId,
      target.name,
      unavailable,
      () => setRetry((value) => value + 1),
    );
    const bounds = () => {
      const rect = viewport.current!.getBoundingClientRect();
      return {
        x: Math.max(0, rect.x),
        y: Math.max(0, rect.y),
        width: Math.max(0, rect.width),
        height: Math.max(0, rect.height),
      };
    };
    const presentation = presentNativePreview(
      viewport.current!,
      bridge,
      generation,
      previewId,
      setIssue,
      unavailable,
    );
    setStatus('loading');
    setHash(undefined);
    setPreviewMediaType(undefined);
    setImageZoom(false);
    setRequestOpen(false);
    setZoom('fit');
    setPlaying(false);
    setSlideEditor(undefined);
    setExcelInteraction(undefined);
    setIssue('');
    void bridge
      .request({
        method: 'localPreview.open',
        generation,
        handleId: target.handleId,
        previewId,
        bounds: bounds(),
      })
      .then(async (result) => {
        if (cancelled || revoked) return;
        if (
          result &&
          'kind' in result &&
          result.kind === 'outputs.preview' &&
          result.status !== 'unavailable'
        ) {
          const detected = 'mediaType' in result ? result.mediaType : undefined;
          officeKind = previewOfficeKind(target.name, detected ?? target.mediaType);
          setPreviewMediaType(detected);
        }
        if (
          result &&
          'kind' in result &&
          result.kind === 'outputs.preview' &&
          result.status === 'frame'
        )
          await frame.load(result.url);
        if (cancelled || revoked) return;
        if (
          result &&
          'kind' in result &&
          result.kind === 'outputs.preview' &&
          (result.status === 'ready' || result.status === 'frame')
        ) {
          setImageZoom(result.status === 'ready' && result.imageZoom === true);
          setStatus('ready');
          ready = true;
          presentation.ready();
        } else setStatus(filePreviewFailure());
      })
      .catch((error: unknown) => {
        if (cancelled || revoked) return;
        setStatus(filePreviewFailure(error));
      });
    const settle = async (requestId: string) => {
      const value = outcomes.get(requestId);
      if (!value || value.settled || value.settling || value.attempts >= 3 || cancelled || revoked)
        return;
      value.settling = true;
      value.attempts++;
      try {
        await bridge.request({
          method: 'localPreview.request.result',
          generation,
          handleId: target.handleId,
          previewId,
          requestId,
          outcome: value.outcome,
        });
        value.settled = true;
        if (!cancelled)
          setIssue((previous) =>
            previous === 'previewReceiptUnavailableCheckOriginalRequestIn' ? '' : previous,
          );
      } catch {
        if (!cancelled) setIssue('previewReceiptUnavailableCheckOriginalRequestIn');
      } finally {
        value.settling = false;
      }
    };
    const readInteraction = async () => {
      if (!officeKind || !ready || reading || cancelled || revoked) return;
      reading = true;
      try {
        const result = await bridge.request({
          method: 'localPreview.interaction',
          generation,
          handleId: target.handleId,
          previewId,
          consumeRequest: !!requestEdit.current,
          ...(currentMarks.current ? { requireSourceHash: true } : {}),
        });
        if (
          cancelled ||
          revoked ||
          !result ||
          !('kind' in result) ||
          result.kind !== 'localPreview.interaction' ||
          !('interaction' in result)
        )
          return;
        const value = result.interaction;
        if (
          value.previewId !== previewId ||
          value.generation !== generation ||
          value.handleId !== target.handleId
        )
          return;
        if (value.presentation !== undefined) setPlaying(value.presentation);
        if (value.slideEditor !== undefined) setSlideEditor(value.slideEditor);
        if (value.zoom !== undefined) setZoom(value.zoom);
        const edit = requestEdit.current;
        if (!edit) return;
        setHash(value.sourceHash);
        const evidence = result.interaction;
        if (
          evidence.mark &&
          evidence.markPoint &&
          viewport.current &&
          evidence.sourceHash &&
          currentMarks.current?.sourceHash === evidence.sourceHash
        )
          currentMarks.current.onEdit?.(
            evidence.mark,
            officeMarkAnchor(viewport.current, evidence.markPoint),
          );
        setRequestOpen(!!value.requestOpen);
        if (officeKind === 'excel') {
          const view = value.excelSelection;
          setExcelInteraction((current) =>
            current?.excelSelection?.selectionSerial === view?.selectionSerial
              ? current
              : view && { selection: value.selection, excelSelection: view },
          );
        }
        const request = value.inlineRequest;
        if (
          !request ||
          request.context.selection?.kind === 'powerpoint' ||
          request.context.sourceHash !== value.sourceHash
        )
          return;
        if (submitted.has(request.requestId)) {
          void settle(request.requestId);
          return;
        }
        submitted.add(request.requestId);
        void (async () => {
          let outcome: OfficeRequestOutcome;
          try {
            const selection = request.context.selection;
            const reason = request.draft
              ? undefined
              : !fitsPromptBudget(request.prompt)
                ? 'promptAndCommentsTooLong'
                : (await exceedsMessageTokens(
                      officeBlock(
                        request.path ?? target.name,
                        selection,
                        request.prompt,
                        selection?.kind === 'pdf' && selection.scope !== 'text' ? 1 : undefined,
                      ),
                    ))
                  ? 'messageEnvelopeTooLong'
                  : undefined;
            if (cancelled || revoked) return;
            outcome = reason
              ? { status: 'failed', message: displayText('activity', reason) }
              : await edit({
                  ...(request.draft ? { draft: request } : {}),
                  handleId: target.handleId,
                  previewId,
                  requestId: request.requestId,
                });
          } catch {
            outcome = {
              status: 'unknown',
              message: displayText('activity', 'deliveryUnconfirmedCheckTheChatBeforeResending'),
            };
          }
          outcomes.set(request.requestId, {
            outcome,
            attempts: 0,
            settled: false,
            settling: false,
          });
          await settle(request.requestId);
        })();
      } catch {
        /* Revoked/closed previews cannot produce current requests. */
      } finally {
        reading = false;
      }
    };
    const requestTimer = setInterval(() => {
      void readInteraction();
    }, 250);
    const timer = setInterval(() => {
      if (cancelled || revoked || checking) return;
      checking = true;
      void bridge
        .request({ method: 'localPreview.check', generation, handleId: target.handleId })
        .catch(() => {
          if (cancelled || revoked) return;
          revoked = true;
          frame.dispose();
          setStatus({
            key: 'fileOrAccessChangedCloseAndReopen',
            sourceUnavailable: true,
          });
          void bridge
            .request({ method: 'outputs.preview.close', generation, previewId })
            .catch(() => {});
        })
        .finally(() => {
          checking = false;
        });
    }, 1000);
    return () => {
      cancelled = true;
      frame.dispose();
      clearInterval(timer);
      clearInterval(requestTimer);
      if (preview.current === previewId) preview.current = undefined;
      presentation.dispose();
      // Switching tabs unmounts this view but must not revoke the tab's read-only handle.
      void bridge
        .request({ method: 'outputs.preview.close', generation, previewId })
        .catch(() => {});
    };
  }, [bridge, generation, target.handleId, retry]);
  const control = async (command: OfficePreviewControl) => {
    const id = preview.current;
    if (!id || !bridge) return;
    try {
      await bridge.request({
        method: 'outputs.preview.control',
        generation,
        previewId: id,
        control: command,
      });
      if (preview.current !== id) return;
      if (command.kind === 'zoom') setZoom(command.value);
      setIssue('');
    } catch {
      if (preview.current === id)
        setIssue(
          command.kind === 'zoom' ? 'previewZoomFailedRetry' : 'selectionNavigationFailedRetry',
        );
    }
  };
  const [opening, setOpening] = useState(false);
  const actions: NativePreviewActions | undefined = bridge
    ? {
        original: !target.uploaded,
        disabled: opening || (typeof status === 'object' && status.sourceUnavailable),
        listApplications: async () => {
          const result = await bridge.request({
            method: 'localPreview.openApplications',
            generation,
            handleId: target.handleId,
          });
          return result &&
            'kind' in result &&
            result.kind === 'preview.applications' &&
            'applications' in result
            ? result.applications
            : undefined;
        },
        onAction: async (action) => {
          const previewId = preview.current;
          if (action === 'save' && office === 'powerpoint' && status === 'ready' && previewId) {
            const saved = await bridge.request({
              method: 'outputs.preview.control',
              previewId,
              generation,
              control: { kind: 'save-slide-copy' },
            });
            if (
              preview.current !== previewId ||
              (saved &&
                'kind' in saved &&
                saved.kind === 'outputs.preview.slideCopy' &&
                'handled' in saved &&
                saved.handled)
            )
              return;
          }
          return bridge.request({
            method: 'localPreview.action',
            generation,
            handleId: target.handleId,
            action,
          });
        },
        onError,
      }
    : undefined;
  const openAction = canOpenPreviewInDefaultApp(target.name) ? 'default' : 'reveal';
  const openLabel =
    openAction === 'default' ? contentText('openOriginalFile') : uiText('openContainingFolder');
  return (
    <section className="native-file-preview" aria-label={uiText('preview', [target.name])}>
      {office ? (
        <NativeOfficeToolbar
          name={target.name}
          source={target.uploaded ? uiText('uploadFile') : uiText('localFileOriginalPath')}
          pdf={office === 'pdf'}
          powerpoint={office === 'powerpoint' && !!onRequestEdit}
          slideEditor={status === 'ready' && slideEditor !== false}
          excel={
            office === 'excel' && status === 'ready'
              ? {
                  selection: excelInteraction?.selection ?? null,
                  view: excelInteraction?.excelSelection,
                  onLocate: (selectionSerial) =>
                    void control({ kind: 'locate-selection', selectionSerial }),
                }
              : undefined
          }
          ready={status === 'ready' && !requestOpen}
          zoom={zoom}
          presentation={playing}
          onPresentation={(mode) =>
            void control({
              kind: 'presentation',
              value: !playing,
              ...(mode === 'first' ? { first: true } : {}),
            })
          }
          actions={actions}
          onZoom={(value) => void control({ kind: 'zoom', value })}
        />
      ) : (
        actions && (
          <NativePreviewToolbar
            name={target.name}
            reading={
              imageZoom ? (
                <NativeImageZoom
                  bridge={bridge}
                  generation={generation}
                  previewId={status === 'ready' ? preview.current : undefined}
                  onIssue={setIssue}
                />
              ) : undefined
            }
            actions={actions}
          />
        )
      )}
      {status === 'ready' && issue && (
        <div className="native-office-status" role="status">
          {issue === 'imageZoomFailedRetry' ? contentText(issue) : uiText(issue)}
        </div>
      )}
      <div ref={viewport} className="native-file-preview-viewport">
        <NativeFilePreviewStatus
          state={status}
          onRetry={() => setRetry((value) => value + 1)}
          originalAction={
            actions?.original && (
              <Button
                size="sm"
                variant="secondary"
                disabled={actions.disabled}
                aria-busy={opening || undefined}
                onClick={async (event) => {
                  const button = event.currentTarget;
                  setOpening(true);
                  try {
                    await actions.onAction(openAction);
                  } catch (error) {
                    if (button.isConnected) onError?.(actionFailure(openAction, openLabel, error));
                  } finally {
                    setOpening(false);
                  }
                }}
              >
                {openLabel}
              </Button>
            )
          }
        />
      </div>
    </section>
  );
}
