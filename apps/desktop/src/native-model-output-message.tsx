import { ModelOutputMessage, type ModelOutputMessageProps } from '@kite-ai/ui';
import {
  MessageContent,
  PromptMarkdown,
  useConversationReadActive,
  useConversationResourceRetention,
  type WebSearchDisplay,
  WebSearchSources,
} from '@kite-ai/ui/desktop';
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNativeDiagnostics } from './native-diagnostics';
import { nativePreparedMarkdown } from './native-markdown';

import {
  type NativeSearchReader,
  useNativeSearchAnchors,
  useNativeSearchEvidence,
} from './native-web-search-evidence';

const RetainedModelOutput = memo(ModelOutputMessage);

/** Keep verified copy display with its cached DOM; current activity still gates every action. */
export function NativeModelOutputMessage({
  openFile,
  fileRootUri,
  autoRead = true,
  prioritizeViewport = false,
  readVerifiedLiveWindow = false,
  searchReader,
  ...props
}: ModelOutputMessageProps & {
  openFile?: (path: string, line?: number) => void;
  searchReader?: NativeSearchReader;
  fileRootUri?: string;
  readVerifiedLiveWindow?: boolean;
  prioritizeViewport?: boolean;
}) {
  const evidence = useNativeSearchEvidence(searchReader);
  const diagnostics = useNativeDiagnostics();
  const admitted = useConversationReadActive();
  const retention = useConversationResourceRetention();
  const readActive = admitted || (readVerifiedLiveWindow && !retention?.isPaused());
  const marker = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!prioritizeViewport) return;
    const row = marker.current?.closest('.message');
    const observer = row?.ownerDocument.defaultView?.IntersectionObserver;
    if (!row || !observer) {
      setVisible(true);
      return;
    }
    const watch = new observer(
      (entries) =>
        setVisible(
          entries.some((entry) => entry.isIntersecting && entry.intersectionRect.height > 0),
        ),
      { root: row.closest('.conversation-viewport') },
    );
    watch.observe(row);
    return () => watch.disconnect();
  }, [prioritizeViewport]);
  const current = useRef({ readActive, onContent: props.onContent });
  current.current = { readActive, onContent: props.onContent };
  const resource = useRef<{ release: () => void; unregister: () => void } | undefined>(undefined);
  const hasContentListener = !!props.onContent;
  useEffect(() => {
    if (!hasContentListener || !retention) return;
    if (!resource.current) {
      const release = () => {
        resource.current?.unregister();
        resource.current = undefined;
        current.current.onContent?.(undefined);
      };
      // The string is already budgeted as rendered DOM. This owns its display callback only.
      resource.current = { release, unregister: retention.retain({ bytes: 0, release }) };
    }
    return () => {
      if (!retention.isPaused()) resource.current?.release();
    };
  }, [retention, hasContentListener]);
  const publishDisplay = useCallback(
    (text: string | undefined) => {
      if (text === undefined && retention && (retention.isPaused() || !current.current.readActive))
        return;
      current.current.onContent?.(text);
    },
    [retention],
  );
  const renderText = useCallback<NonNullable<ModelOutputMessageProps['renderText']>>(
    (text, verified) => (
      <NativeMarkdownBody
        text={text}
        evidence={evidence}
        verified={verified}
        message={props.message}
        storeId={props.storeId}
        autoRead={autoRead}
        suspended={props.suspended}
        hasVerifiedCandidate={props.verifiedSnapshot !== undefined}
        openFile={openFile}
        fileRootUri={fileRootUri}
      />
    ),
    [
      evidence,
      props.message,
      props.storeId,
      props.verifiedSnapshot,
      autoRead,
      props.suspended,
      openFile,
      fileRootUri,
    ],
  );
  return (
    <>
      {prioritizeViewport && <span hidden ref={marker} />}
      <RetainedModelOutput
        {...props}
        autoRead={autoRead}
        autoReadVisible={!prioritizeViewport || visible}
        backgroundReadRecovery
        renderText={
          props.message.contentFormat === 'unsupported'
            ? undefined
            : (props.renderText ?? renderText)
        }
        showReasoning={diagnostics && props.showReasoning === true}
        onContent={publishDisplay}
        readActive={readActive}
      />
      {evidence && <WebSearchSources evidence={evidence} />}
    </>
  );
}

/** Keep a verified reading visible while the next automatic body revision is in flight. */
function NativeMarkdownBody({
  text,
  verified,
  message,
  storeId,
  autoRead,
  suspended,
  hasVerifiedCandidate,
  evidence,
  openFile,
  fileRootUri,
}: {
  text: string;
  verified?: ModelOutputMessageProps['verifiedSnapshot'];
  message: ModelOutputMessageProps['message'];
  storeId: string;
  autoRead: boolean;
  suspended?: boolean;
  hasVerifiedCandidate: boolean;
  evidence?: WebSearchDisplay;
  openFile?: (path: string, line?: number) => void;
  fileRootUri?: string;
}) {
  const scope = JSON.stringify([
    storeId,
    message.sessionId,
    message.id,
    message.runId,
    message.originMessage,
    message.outputBody?.executionId,
  ]);
  const committed = useRef<
    | {
        scope: string;
        text: string;
        hasVerified: boolean;
        prepared: ReturnType<typeof nativePreparedMarkdown>;
      }
    | undefined
  >(undefined);
  const previous = committed.current?.scope === scope ? committed.current : undefined;
  // A host-supplied snapshot that the shared verifier rejected is not a pending
  // read. Retire its previous full display as well as its copy eligibility.
  const retained =
    autoRead &&
    !verified &&
    !hasVerifiedCandidate &&
    previous?.hasVerified &&
    previous.text.startsWith(text);
  const displayed = retained ? previous.text : text;
  const webSearchAnchors = useNativeSearchAnchors(
    displayed,
    !retained && verified?.output.complete ? verified.executionId : undefined,
    evidence,
  );
  const prepared = retained ? previous.prepared : nativePreparedMarkdown(verified, displayed);
  useLayoutEffect(() => {
    committed.current = {
      scope,
      text: displayed,
      prepared,
      hasVerified: !!verified || !!previous?.hasVerified,
    };
  }, [scope, displayed, prepared, verified, previous?.hasVerified]);
  useLayoutEffect(
    () => () => {
      committed.current = undefined;
    },
    [],
  );
  if (message.role === 'user' && !message.agentMessage && !message.agentResult)
    return (
      <PromptMarkdown
        key={scope}
        text={displayed}
        openFile={retained ? undefined : openFile}
        fileRootUri={fileRootUri}
      />
    );
  return (
    <MessageContent
      key={scope}
      text={displayed}
      prepared={prepared}
      webSearchAnchors={webSearchAnchors}
      openFile={retained ? undefined : openFile}
      fileRootUri={fileRootUri}
      streaming={
        !suspended && message.role === 'assistant' && (autoRead || !verified)
          ? message.status === 'incomplete'
          : undefined
      }
      streamingReveal={!(autoRead && verified && !previous?.hasVerified)}
    />
  );
}
