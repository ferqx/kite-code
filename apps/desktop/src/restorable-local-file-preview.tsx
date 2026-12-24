import type { SessionFileTarget } from '@kite-ai/ui/desktop';
import { useLayoutEffect, useRef, useState } from 'react';
import type { NativeBridge } from './native-bridge';
import { type FilePreviewState, NativeFilePreviewStatus } from './native-file-preview-status';
import { NativeLocalFilePreview } from './native-local-file-preview';
import { NativePreviewToolbar } from './native-office-toolbar';
import type { LocalOfficeRequest, OfficeRequestOutcome } from './output-files-bridge';

type Target = Extract<SessionFileTarget, { kind: 'local-preview' }>;
type Scope = { generation: number; viewSelection: number; historyEpoch: number };
type Props = {
  marks?: import('./use-office-marks').OfficeMarks;
  bridge?: NativeBridge;
  generation: number;
  target: Target;
  scope?: Scope;
  refreshing?: boolean;
  visible: boolean;
  scopeUnavailable?: boolean;
  onError?: (message: string) => void;
  onRequestEdit?: (
    request: LocalOfficeRequest & { draft?: import('./output-files-bridge').OfficeInlineRequest },
    target: Target,
  ) => Promise<OfficeRequestOutcome>;
};
const sourceUnavailable = {
  key: 'fileOrAccessChangedCloseAndReopen',
  sourceUnavailable: true,
} as const;
function WaitingFile({ target, state }: { target: Target; state: FilePreviewState }) {
  return (
    <section className="native-file-preview" aria-label={target.name}>
      <NativePreviewToolbar
        name={target.name}
        actions={{ disabled: true, onAction: async () => {} }}
      />
      <div className="native-file-preview-viewport">
        <NativeFilePreviewStatus state={state} onRetry={() => {}} />
      </div>
    </section>
  );
}
function PresentedFile({ target, ...props }: Props) {
  return (
    <NativeLocalFilePreview
      marks={props.marks}
      bridge={props.bridge}
      generation={props.generation}
      target={target}
      onError={props.onError}
      onRequestEdit={
        props.onRequestEdit ? (request) => props.onRequestEdit!(request, target) : undefined
      }
    />
  );
}

/** Tab descriptions outlive an active selection; the Main-issued lease does not. */
export function RestorableLocalFilePreview(props: Props) {
  const { target, scope } = props;
  // A same-selection refresh suspends new reads. Keep only the already mounted
  // preview for this exact source and activation, including its editor state.
  const identity =
    scope &&
    JSON.stringify([scope, target.storeId, target.sessionId, target.handleId, target.source]);
  const admitted = useRef<string | undefined>(undefined);
  const waiting = props.refreshing && admitted.current !== identity;
  useLayoutEffect(() => {
    admitted.current = waiting ? undefined : identity;
  }, [identity, waiting]);
  if (!scope || waiting)
    return (
      <WaitingFile target={target} state={props.scopeUnavailable ? sourceUnavailable : 'loading'} />
    );
  const lease = target.source?.lease;
  if (
    !lease ||
    (lease.generation === scope.generation &&
      lease.viewSelection === scope.viewSelection &&
      lease.historyEpoch === scope.historyEpoch)
  )
    return <PresentedFile {...props} />;
  return <RestoredLease key={identity} {...props} scope={scope} />;
}

function RestoredLease({ scope, target, bridge, visible, ...props }: Props & { scope: Scope }) {
  const canStart = visible && !props.refreshing;
  const [started, setStarted] = useState(canStart);
  const [lease, setLease] = useState<Target>();
  const [unavailable, setUnavailable] = useState(false);
  useLayoutEffect(() => {
    if (canStart) setStarted(true);
  }, [canStart]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The immutable keyed source and activation own the lease; visibility only admits the first read.
  useLayoutEffect(() => {
    if (!started || !bridge || !target.source) return;
    const source = target.source;
    let live = true;
    let handle: string | undefined;
    const release = (handleId: string) =>
      void bridge
        .request({ method: 'localPreview.release', generation: scope.generation, handleId })
        .catch(() => {});
    const expectedSourceIdentity = source.identity;
    const messageId = source.messageId;
    const request =
      source.kind === 'message'
        ? {
            method: 'messageFile.open' as const,
            ...scope,
            messageId,
            path: source.path,
            editor: 'auto' as const,
            expectedSourceIdentity,
          }
        : {
            method: 'input.file.preview' as const,
            ...scope,
            messageId,
            expectedSourceIdentity,
            ...(source.kind === 'upload'
              ? { referenceId: source.referenceId }
              : { fileIndex: source.fileIndex }),
          };
    void bridge
      .request(request)
      .then((result) => {
        if (
          !result ||
          !('kind' in result) ||
          !('handleId' in result) ||
          (result.kind !== 'messageFile.preview' && result.kind !== 'input.file.preview')
        ) {
          if (live) setUnavailable(true);
          return;
        }
        if (
          !live ||
          result.kind !==
            (source.kind === 'message' ? 'messageFile.preview' : 'input.file.preview') ||
          result.storeId !== target.storeId ||
          result.sessionId !== target.sessionId ||
          result.sourceIdentity !== expectedSourceIdentity
        ) {
          release(result.handleId);
          if (live) setUnavailable(true);
          return;
        }
        handle = result.handleId;
        setLease({
          ...target,
          handleId: result.handleId,
          name: result.name,
          mediaType: result.mediaType,
        });
      })
      .catch(() => {
        if (live) setUnavailable(true);
      });
    return () => {
      live = false;
      if (handle) release(handle);
    };
  }, [bridge, started]);
  return lease ? (
    <PresentedFile
      {...props}
      bridge={bridge}
      generation={scope.generation}
      target={lease}
      visible={visible}
      scope={scope}
    />
  ) : (
    <WaitingFile target={target} state={unavailable ? sourceUnavailable : 'loading'} />
  );
}
