import { ModelOutputMessage, type ModelOutputMessageProps } from '@kite-ai/ui';
import {
  getDesktopMarkdownParse,
  MessageContent,
  type PreparedDesktopMarkdown,
  PromptMarkdown,
  useConversationReadActive,
  useConversationResourceRetention,
  type WebSearchDisplay,
  WebSearchSources,
} from '@kite-ai/ui/desktop';
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useNativeDiagnostics } from './native-diagnostics';
import type { ReplyDisplay } from './native-history-display';
import { prepareAgentMarkdown } from './native-history-preparation';
import {
  canPrepareNativeModelMarkdown,
  NativeMarkdownOwner,
  nativePreparedMarkdown,
} from './native-markdown';
import { type ReplyPreview, useReplyPreview } from './native-reply-preview';

import {
  type NativeSearchReader,
  useNativeSearchAnchors,
  useNativeSearchEvidence,
} from './native-web-search-evidence';

const noSubscription = () => () => {};
const noReply = () => undefined;
const RetainedModelOutput = memo(ModelOutputMessage);

/** Keep verified copy display with its cached DOM; current activity still gates every action. */
export function NativeModelOutputMessage({
  openFile,
  fileRootUri,
  autoRead = true,
  prioritizeViewport = false,
  childReply = false,
  savedChildPrefix,
  replyPreview,
  readVerifiedLiveWindow = false,
  searchReader,
  replyDisplay,
  ...original
}: ModelOutputMessageProps & {
  replyDisplay?: ReplyDisplay;
  openFile?: (path: string, line?: number) => void;
  searchReader?: NativeSearchReader;
  fileRootUri?: string;
  childReply?: boolean;
  savedChildPrefix?: { text: string; markdown?: PreparedDesktopMarkdown };
  replyPreview?: ReplyPreview;
  readVerifiedLiveWindow?: boolean;
  prioritizeViewport?: boolean;
}) {
  const live = useSyncExternalStore(
    replyDisplay?.subscribe ?? noSubscription,
    replyDisplay?.snapshot ?? noReply,
    noReply,
  );
  const props = live ? { ...original, message: live } : original;
  const diagnostics = useNativeDiagnostics();
  const admitted = useConversationReadActive();
  const retention = useConversationResourceRetention();
  const readActive = admitted || (readVerifiedLiveWindow && !retention?.isPaused());
  const marker = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const observeVisibility = prioritizeViewport || !!searchReader;
  // Archived Sources belong to the row a person is reading. Offscreen rows can
  // retain an earlier verified result without starting another Service request.
  const evidence = useNativeSearchEvidence(searchReader, visible);
  useEffect(() => {
    if (!observeVisibility) return;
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
  }, [observeVisibility]);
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
        childReply={childReply}
        savedChildPrefix={savedChildPrefix}
        replyPreview={
          readActive || (replyPreview?.paused && !retention?.isPaused()) ? replyPreview : undefined
        }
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
      readActive,
      retention,
      childReply,
      savedChildPrefix,
      replyPreview,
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
      {observeVisibility && <span hidden ref={marker} />}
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
  childReply,
  savedChildPrefix,
  replyPreview,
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
  childReply: boolean;
  savedChildPrefix?: { text: string; markdown?: PreparedDesktopMarkdown };
  replyPreview?: ReplyPreview;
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
    message.outputBody?.executionId ??
      (childReply && message.sourceIds?.length === 1 ? message.sourceIds[0] : undefined),
  ]);
  const committed = useRef<
    | {
        scope: string;
        text: string;
        displayed: string;
        hasVerified: boolean;
        plain: boolean;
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
  const restored =
    childReply && !verified && !hasVerifiedCandidate && savedChildPrefix?.text.startsWith(text)
      ? savedChildPrefix.text
      : undefined;
  const stored = retained ? previous.text : (restored ?? text);
  const streaming = message.status === 'incomplete';
  const live = useReplyPreview(
    streaming || (!verified && !hasVerifiedCandidate && message.outputBody?.complete)
      ? replyPreview
      : undefined,
    stored,
    streaming,
  );
  const displayed = live?.text ?? stored;
  const previewing = !!live;
  const allowPreparation = useConversationReadActive();
  // Child replies keep MessageContent mounted across live and verified revisions.
  // Their large completed artifacts warm the parser in the child reader.
  const asynchronous =
    !childReply && !previewing && !!verified && canPrepareNativeModelMarkdown(verified, displayed);
  const [formatted, setFormatted] = useState<{
    snapshot: NonNullable<typeof verified>;
    markdown: NonNullable<ReturnType<typeof nativePreparedMarkdown>>;
  }>();
  // A cache hit clones the entire syntax tree. Reuse the committed parse when
  // observation refreshes replace snapshot objects without changing the source.
  const prepared = (() => {
    if (previewing) return undefined;
    if (retained) return previous.prepared;
    if (savedChildPrefix?.markdown?.text === displayed) return savedChildPrefix.markdown;
    if (!asynchronous) return undefined;
    if (previous?.prepared?.text === displayed) return previous.prepared;
    if (formatted && formatted.snapshot === verified) return formatted.markdown;
    const tree = getDesktopMarkdownParse(displayed);
    return tree ? { text: displayed, tree } : undefined;
  })();
  useEffect(() => {
    if (!verified || !asynchronous || !allowPreparation || suspended || prepared) return;
    const cancellation = new AbortController();
    const owner = new NativeMarkdownOwner(cancellation.signal, (text, signal) =>
      prepareAgentMarkdown({ storeId, sessionId: message.sessionId }, text, signal),
    );
    void owner
      .prepare(verified)
      .then(() => {
        const markdown = nativePreparedMarkdown(verified, displayed);
        if (markdown && !cancellation.signal.aborted)
          setFormatted({ snapshot: verified, markdown });
      })
      .catch(() => {
        // The complete, verified text remains readable even when formatting is unavailable.
      });
    return () => cancellation.abort();
  }, [
    verified,
    asynchronous,
    allowPreparation,
    suspended,
    displayed,
    storeId,
    message.sessionId,
    prepared,
  ]);
  const webSearchAnchors = useNativeSearchAnchors(
    displayed,
    !retained && verified?.output.complete ? verified.executionId : undefined,
    evidence,
  );
  const plain =
    retained && !previewing
      ? previous.plain
      : asynchronous && !prepared && !(previous?.displayed === displayed && !previous.plain);
  useLayoutEffect(() => {
    committed.current = {
      scope,
      text: stored,
      displayed,
      prepared,
      plain,
      hasVerified: !!verified || !!previous?.hasVerified,
    };
  }, [scope, stored, displayed, prepared, plain, verified, previous?.hasVerified]);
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
  if (plain)
    return (
      <div
        className="typeset typeset-chat"
        style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
      >
        {displayed}
      </div>
    );
  return (
    <MessageContent
      key={scope}
      text={displayed}
      prepared={live?.prepared ?? prepared}
      webSearchAnchors={webSearchAnchors}
      openFile={retained ? undefined : openFile}
      fileRootUri={fileRootUri}
      streaming={
        !suspended && message.role === 'assistant' && (autoRead || !verified)
          ? message.status === 'incomplete'
          : undefined
      }
      streamingReveal={!restored && !(autoRead && verified && !previous?.hasVerified)}
    />
  );
}
