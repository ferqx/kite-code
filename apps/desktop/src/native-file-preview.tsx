import type { OutputFileTarget } from '@kite-ai/client';
import type { OutputFileSummary } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
import type { NativePreviewActions } from './native-preview-file-actions';
import { presentNativePreview } from './native-preview-presentation';
import type {
  OfficeEditContext,
  OfficePreviewControl,
  OfficePreviewInteraction,
  OfficeRequestOutcome,
} from './output-files-bridge';
import { officeMarkAnchor, useOfficeMarks } from './use-office-marks';

type Props = {
  marks?: import('./use-office-marks').OfficeMarks;
  bridge?: NativeBridge;
  generation: number;
  target: OutputFileTarget;
  onSave: (file: OutputFileSummary) => unknown;
  onError?: (message: string) => void;
  onEdit: (file: OutputFileSummary, context?: OfficeEditContext) => void;
  onRequestEdit?: (
    file: OutputFileSummary,
    context: OfficeEditContext,
    prompt: string,
    toDraft?: boolean,
  ) => Promise<OfficeRequestOutcome>;
};
export function NativeFilePreview(props: Props) {
  // Exact target changes retire every in-flight read, form and preview together.
  return <FilePreview key={`${props.generation}:${JSON.stringify(props.target)}`} {...props} />;
}
function FilePreview(props: Props) {
  const localize = useTranslation('content');

  const viewport = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const preview = useRef<string | undefined>(undefined);
  const currentMarks = useRef(props.marks);
  currentMarks.current = props.marks;
  const [fileRead, setFileRead] = useState<{ file: OutputFileSummary; retry: number }>();
  const file = fileRead?.file;
  const [status, setStatus] = useState<FilePreviewState>('loading');
  const [issue, setIssue] = useState<
    | ''
    | 'receiptUnavailableCheckTheOriginalRequestIn'
    | 'sendOrCloseTheCurrentEditBefore'
    | 'previewActionIncompleteRetry'
    | 'imageZoomFailedRetry'
  >('');
  const [retry, setRetry] = useState(0);
  const [previewMediaType, setPreviewMediaType] = useState<string>();
  const [imageZoom, setImageZoom] = useState(false);

  const [interaction, setInteraction] = useState<OfficePreviewInteraction>();
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [presentation, setPresentation] = useState(false);
  const onRequestEdit = useRef(props.onRequestEdit);
  onRequestEdit.current = props.onRequestEdit;
  const mediaType = previewMediaType ?? file?.mediaType;
  const office = file && previewOfficeKind(file.name, mediaType);
  useOfficeMarks(
    props.bridge,
    props.generation,
    interaction?.previewId,
    interaction?.sourceHash,
    interaction?.requestOpen,
    props.marks,
    () => setIssue('previewActionIncompleteRetry'),
  );
  const selectionReady = status === 'ready' && !interaction?.requestOpen;
  const bridge = props.bridge;
  const actions: NativePreviewActions | undefined =
    bridge && file
      ? {
          disabled: typeof status === 'object' && status.sourceUnavailable,
          listApplications: async () => {
            const result = await bridge.request({
              method: 'outputs.openApplications',
              generation: props.generation,
              target: props.target,
            });
            return result &&
              'kind' in result &&
              result.kind === 'preview.applications' &&
              'applications' in result
              ? result.applications
              : undefined;
          },
          onAction: async (action) => {
            if (action === 'save') {
              const previewId = preview.current;
              if (office && office !== 'pdf' && status === 'ready' && previewId) {
                const saved = await bridge.request({
                  method: 'outputs.preview.control',
                  previewId,
                  generation: props.generation,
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
              return props.onSave(file);
            }
            if (action === 'github') return;
            return bridge.request({
              method: 'outputs.openWith',
              generation: props.generation,
              target: props.target,
              action,
            });
          },
          onError: props.onError,
        }
      : undefined;
  // Only this attempt’s verified output can become a whole-file draft.
  const failedOfficeFile =
    office &&
    office !== 'powerpoint' &&
    fileRead?.retry === retry &&
    typeof status === 'object' &&
    !status.sourceUnavailable &&
    !interaction?.requestOpen
      ? file
      : undefined;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry rereads exact metadata; target is keyed by the owner.
  useEffect(() => {
    let cancelled = false;
    void props.bridge
      ?.request({ method: 'outputs.info', generation: props.generation, target: props.target })
      .then((result) => {
        if (cancelled) return;
        if (result && 'kind' in result && result.kind === 'outputs.info' && 'file' in result)
          setFileRead({ file: result.file, retry });
        else setStatus({ key: 'cannotReadFileInformation', retry: true });
      })
      .catch(() => {
        if (!cancelled) setStatus({ key: 'cannotReadFileInformation', retry: true });
      });
    return () => {
      cancelled = true;
    };
  }, [props.bridge, props.generation, retry]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The immutable keyed target owns the isolated preview lifetime.
  useLayoutEffect(() => {
    const bridge = props.bridge;
    if (!bridge || !fileRead || fileRead.retry !== retry) return;
    const { file } = fileRead;
    let cancelled = false;
    setStatus('loading');
    setPreviewMediaType(undefined);
    setImageZoom(false);
    setIssue('');
    setInteraction(undefined);
    setPresentation(false);
    const previewId = crypto.randomUUID();
    preview.current = previewId;
    const bounds = () => {
      const rect = viewport.current!.getBoundingClientRect();
      return {
        x: Math.max(0, rect.x),
        y: Math.max(0, rect.y),
        width: Math.max(0, rect.width),
        height: Math.max(0, rect.height),
      };
    };
    let ready = false;
    let paged = false;
    let previewUnavailable = false;
    const unavailable = (reason?: 'access' | 'interrupted') => {
      if (cancelled) return;
      previewUnavailable = true;
      ready = false;
      setStatus(
        reason === 'access'
          ? { key: 'fileOrAccessChangedCloseAndReopen', sourceUnavailable: true }
          : { key: 'previewInterrupted', retry: true },
      );
    };
    const frame = createOfficePreviewFrame(
      viewport.current!,
      bridge,
      props.generation,
      previewId,
      file.name,
      unavailable,
      () => setRetry((value) => value + 1),
    );
    let reading = false;
    const submitted = new Set<string>();
    const outcomes = new Map<
      string,
      { outcome: OfficeRequestOutcome; attempts: number; settling: boolean; settled: boolean }
    >();
    const settle = async (requestId: string) => {
      const result = outcomes.get(requestId);
      if (
        !result ||
        result.settling ||
        result.settled ||
        result.attempts >= 3 ||
        cancelled ||
        preview.current !== previewId
      )
        return;
      result.settling = true;
      result.attempts++;
      try {
        await bridge.request({
          method: 'outputs.preview.request.result',
          generation: props.generation,
          previewId,
          requestId,
          outcome: result.outcome,
        });
        result.settled = true;
        if (!cancelled)
          setIssue((previous) =>
            previous === 'receiptUnavailableCheckTheOriginalRequestIn' ? '' : previous,
          );
      } catch {
        if (!cancelled) setIssue('receiptUnavailableCheckTheOriginalRequestIn');
      } finally {
        result.settling = false;
      }
    };
    const read = async () => {
      if (!ready || reading || cancelled || !paged) return;
      reading = true;
      try {
        const result = await bridge.request({
          method: 'outputs.preview.interaction',
          generation: props.generation,
          previewId,
        });
        if (
          !cancelled &&
          result &&
          'kind' in result &&
          result.kind === 'outputs.preview.interaction' &&
          'interaction' in result
        ) {
          setInteraction(result.interaction);
          const evidence = result.interaction;
          if (
            evidence.mark &&
            evidence.markPoint &&
            viewport.current &&
            currentMarks.current?.sourceHash === evidence.sourceHash
          )
            currentMarks.current.onEdit?.(
              evidence.mark,
              officeMarkAnchor(viewport.current, evidence.markPoint),
            );
          if (result.interaction.presentation !== undefined)
            setPresentation(result.interaction.presentation);
          if (result.interaction.zoom !== undefined) setZoom(result.interaction.zoom);
          const request = result.interaction.inlineRequest;
          if (
            request &&
            request.context.selection?.kind !== 'powerpoint' &&
            !submitted.has(request.requestId)
          ) {
            submitted.add(request.requestId);
            if (
              result.interaction.previewId !== previewId ||
              result.interaction.generation !== props.generation ||
              result.interaction.target.storeId !== props.target.storeId ||
              result.interaction.target.sessionId !== props.target.sessionId ||
              result.interaction.target.fileId !== props.target.fileId ||
              JSON.stringify(result.interaction.target.locator) !==
                JSON.stringify(props.target.locator) ||
              request.context.sourceHash !== result.interaction.sourceHash
            )
              return;
            // Sending can outlive the local form. Keep polling so Escape closes it promptly.
            void (async () => {
              let outcome: OfficeRequestOutcome;
              try {
                outcome = onRequestEdit.current
                  ? await onRequestEdit.current(
                      file,
                      request.context,
                      request.prompt,
                      request.draft,
                    )
                  : { status: 'failed', message: localize('chatNotReadyTryAgainLater') };
              } catch {
                outcome = {
                  status: 'unknown',
                  message: localize('deliveryUnconfirmedCheckTheOriginalRequestIn'),
                };
              }
              outcomes.set(request.requestId, {
                outcome,
                attempts: 0,
                settling: false,
                settled: false,
              });
              await settle(request.requestId);
            })();
          } else if (request) {
            // Only retry the idempotent local UI receipt, never the Agent request.
            void settle(request.requestId);
          }
        }
      } catch {
        /* A closed native preview cannot supply current selection. */
      } finally {
        reading = false;
      }
    };
    const presentation = presentNativePreview(
      viewport.current!,
      bridge,
      props.generation,
      previewId,
      (message) => {
        if (message) setIssue('');
        setStatus(message ? { displayIssue: message } : 'ready');
      },
      unavailable,
    );
    void bridge
      .request({
        method: 'outputs.preview.open',
        generation: props.generation,
        previewId,
        target: props.target,
        bounds: bounds(),
      })
      .then(async (result) => {
        if (cancelled || previewUnavailable) return;
        const prepared = !!result && 'kind' in result && result.kind === 'outputs.preview';
        if (prepared && result.status !== 'unavailable') {
          const detected = 'mediaType' in result ? result.mediaType : undefined;
          setPreviewMediaType(detected);
          paged = !!previewOfficeKind(file.name, detected ?? file.mediaType);
        }
        if (prepared && result.status === 'frame') await frame.load(result.url);
        if (cancelled || previewUnavailable) return;
        ready = prepared && (result.status === 'ready' || result.status === 'frame');
        setImageZoom(prepared && result.status === 'ready' && result.imageZoom === true);
        setStatus(ready ? 'ready' : filePreviewFailure());
        if (ready) presentation.ready();
        if (ready && paged) {
          await bridge
            .request({
              method: 'outputs.preview.control',
              generation: props.generation,
              previewId,
              control: { kind: 'zoom', value: zoom },
            })
            .catch(() => {});
          await read();
        }
      })
      .catch((error) => {
        if (!cancelled && !previewUnavailable) setStatus(filePreviewFailure(error));
      });
    const timer = setInterval(() => void read(), 200);
    return () => {
      cancelled = true;
      frame.dispose();
      clearInterval(timer);
      presentation.dispose();
      if (preview.current === previewId) preview.current = undefined;
      void bridge
        .request({ method: 'outputs.preview.close', generation: props.generation, previewId })
        .catch(() => {});
    };
  }, [props.bridge, props.generation, fileRead, retry]);

  async function control(command: OfficePreviewControl) {
    const id = preview.current;
    if (!id || !props.bridge) return;
    try {
      await props.bridge.request({
        method: 'outputs.preview.control',
        generation: props.generation,
        previewId: id,
        control: command,
      });
      if (!alive.current || preview.current !== id) return;
      if (command.kind === 'zoom') setZoom(command.value);
      if (command.kind === 'presentation') setPresentation(command.value);
      if (command.kind === 'slide')
        setInteraction((old) => (old ? { ...old, currentSlide: command.value } : old));
      setIssue('');
    } catch {
      if (alive.current && preview.current === id)
        setIssue(
          interaction?.requestOpen
            ? 'sendOrCloseTheCurrentEditBefore'
            : 'previewActionIncompleteRetry',
        );
    }
  }
  return (
    <section
      className="native-file-preview"
      aria-label={
        file ? localize('outputFilesPreview', { 0: String(file.name) }) : localize('filePreview')
      }
    >
      {office && file ? (
        <NativeOfficeToolbar
          name={file.name}
          source={localize('sourceRun', { 0: String(file.ownerRunId) })}
          pdf={office === 'pdf'}
          powerpoint={office === 'powerpoint'}
          slideEditor={status === 'ready' && interaction?.slideEditor !== false}
          documentEditor={interaction?.documentEditor}
          documentSelection={interaction?.documentSelection}
          onDocumentEdit={() => void control({ kind: 'document-edit' })}
          excel={
            office === 'excel'
              ? {
                  selection: interaction?.selection ?? null,
                  view: interaction?.excelSelection,
                  onLocate: (selectionSerial) =>
                    void control({ kind: 'locate-selection', selectionSerial }),
                }
              : undefined
          }
          ready={selectionReady}
          zoom={zoom}
          presentation={presentation}
          onZoom={(value) => void control({ kind: 'zoom', value })}
          onPresentation={(mode) =>
            void control({
              kind: 'presentation',
              value: !presentation,
              ...(mode === 'first' ? { first: true } : {}),
            })
          }
          onSave={() => props.onSave(file)}
          actions={actions}
        />
      ) : file ? (
        <NativePreviewToolbar
          name={file.name}
          reading={
            imageZoom ? (
              <NativeImageZoom
                bridge={props.bridge}
                generation={props.generation}
                previewId={status === 'ready' ? preview.current : undefined}
                onIssue={setIssue}
              />
            ) : undefined
          }
          editLabel={localize('continueEditing')}
          onEdit={() => props.onEdit(file)}
          onSave={() => props.onSave(file)}
          actions={actions}
        />
      ) : null}
      {status === 'ready' && issue && (
        <div className="native-office-status" role="status">
          {localize(issue)}
        </div>
      )}
      <div ref={viewport} className="native-file-preview-viewport native-file-preview-output">
        <NativeFilePreviewStatus
          state={status}
          onEditWholeFile={failedOfficeFile ? () => props.onEdit(failedOfficeFile) : undefined}
          onRetry={() => {
            setStatus('loading');
            setRetry((value) => value + 1);
          }}
        />
      </div>
    </section>
  );
}
