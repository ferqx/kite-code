import type { Message } from '@kite-ai/client';
import { Button, ConversationActivityContext, Spinner } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useContext, useEffect, useRef, useState } from 'react';
import { readNativeBodyChunks } from './native-body-chunks';
import type { NativeBridge } from './native-bridge';
import { nativeReadDeadline } from './native-read-deadline';

const displayCharacters = 16_384;
const staleTextErrors = new Set([
  'background_child_binding_changed',
  'invalid_cursor',
  'invalid_request',
  'message_not_found',
  'message_text_changed',
  'message_text_identity_mismatch',
  'native_selection_changed',
  'permission_denied',
  'session_not_found',
  'store_identity_mismatch',
]);

export function NativeMessageText({
  bridge,
  generation,
  viewSelection,
  historyEpoch,
  storeId,
  message,
  available,
  automatic = false,
  active = true,
  childHandle,
  projectText,
  readOnOpen = false,
  allowCurrentRead = false,
  toolOutput = false,
}: {
  bridge: NativeBridge;
  generation: number;
  viewSelection?: number;
  historyEpoch?: number;
  storeId: string;
  message: Message;
  available: boolean;
  automatic?: boolean;
  active?: boolean;
  childHandle?: string;
  projectText?: (text: string) => string | undefined;
  readOnOpen?: boolean;
  allowCurrentRead?: boolean;
  toolOutput?: boolean;
}) {
  const uiText = useTranslation('activity');

  const activity = useContext(ConversationActivityContext);
  const readActive =
    activity.readActive || (allowCurrentRead && activity.retention?.isPaused() === false);
  const { id, sessionId, seq, deferredText } = message;
  const byteLength = Number(deferredText?.bytes);
  const sha256 = deferredText?.sha256;
  const canRead = active && available && readActive;
  const [attempt, setAttempt] = useState(readOnOpen ? 1 : 0);
  const [page, setPage] = useState(0);
  const [state, setState] = useState<{ text?: string; loading?: boolean; failed?: boolean }>({});
  const [inViewport, setInViewport] = useState(false);
  const preview = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const element = preview.current;
    if (!automatic || state.text !== undefined || !element) return;
    if (typeof IntersectionObserver === 'undefined') {
      setInViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) =>
        setInViewport(
          entries.some((entry) => entry.isIntersecting && entry.intersectionRect.height > 0),
        ),
      { root: element.closest('.conversation-viewport') },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [automatic, state.text]);
  useEffect(() => {
    if (
      !(automatic ? inViewport : attempt) ||
      !canRead ||
      !sha256 ||
      !Number.isSafeInteger(byteLength) ||
      byteLength <= 0 ||
      state.text !== undefined
    )
      return;
    let current = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 250;
    const invalid = () => Error('message_text_unavailable');
    if (!automatic) setState({ loading: true });
    async function readText() {
      let retryable = false;
      try {
        const bytes = await readNativeBodyChunks({
          byteLength,
          readId: id,
          kind: 'messages.text',
          check: () => {
            if (!current) throw invalid();
          },
          invalid,
          read: async (offset) => {
            const chunk = await nativeReadDeadline(
              bridge.request(
                childHandle
                  ? {
                      method: 'background.child.text',
                      surface: 'environment',
                      generation,
                      handle: childHandle,
                      offset: String(offset),
                    }
                  : {
                      method: 'messages.text',
                      generation,
                      viewSelection: viewSelection!,
                      historyEpoch: historyEpoch!,
                      messageId: id,
                      offset: String(offset),
                    },
              ),
            ).catch((error: unknown) => {
              const code = (error as { code?: string } | undefined)?.code;
              retryable = !staleTextErrors.has(code ?? (error as Error | undefined)?.message ?? '');
              throw error;
            });
            if (
              !chunk ||
              !('sha256' in chunk) ||
              !('kind' in chunk) ||
              chunk.kind !== 'messages.text' ||
              chunk.storeId !== storeId ||
              chunk.sessionId !== sessionId ||
              chunk.seq !== seq ||
              chunk.messageId !== id ||
              chunk.sha256 !== sha256 ||
              chunk.bytes !== String(byteLength)
            )
              throw invalid();
            return {
              ...chunk,
              readId: chunk.messageId,
              offset: Number(chunk.offset),
              nextOffset: Number(chunk.nextOffset),
              eof: chunk.nextOffset === chunk.bytes,
            };
          },
        });
        const hash = await crypto.subtle.digest('SHA-256', bytes);
        if (
          Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join(
            '',
          ) !== sha256
        )
          throw invalid();
        if (current) setState({ text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) });
      } catch {
        if (!current) return;
        if (!automatic) setState({ failed: true });
        else if (retryable) {
          retry = setTimeout(() => void readText(), delay);
          delay = Math.min(delay * 2, 4_000);
        }
      }
    }
    void readText();
    return () => {
      current = false;
      clearTimeout(retry);
    };
  }, [
    attempt,
    canRead,
    automatic,
    inViewport,
    byteLength,
    sha256,
    state.text,
    bridge,
    generation,
    viewSelection,
    childHandle,
    historyEpoch,
    storeId,
    sessionId,
    seq,
    id,
  ]);
  const complete =
    state.text === undefined ? undefined : projectText ? projectText(state.text) : state.text;
  const previewText =
    readOnOpen && !toolOutput
      ? undefined
      : projectText
        ? message.content
        : message.content.slice(0, 360);
  const start = page * displayCharacters;
  const safeBoundary = (position: number) =>
    complete && /[\uD800-\uDBFF]/.test(complete[position - 1] ?? '') ? position - 1 : position;
  const pageText = complete?.slice(safeBoundary(start), safeBoundary(start + displayCharacters));
  return (
    <>
      {(pageText ?? previewText) !== undefined && (
        <pre ref={preview} className="tool-detail">
          {pageText ?? previewText}
        </pre>
      )}
      {readOnOpen && canRead && state.text === undefined && !state.failed && (
        <Spinner aria-label={toolOutput ? uiText('loadToolResult') : uiText('readFile')} />
      )}
      {readOnOpen && (state.failed || (state.text !== undefined && complete === undefined)) && (
        <p role="status">
          {toolOutput ? uiText('cannotLoadCompleteToolResult') : uiText('couldNotReadSavedPlan')}
        </p>
      )}
      {!automatic && state.text === undefined && (!readOnOpen || state.failed) && (
        <Button
          variant="ghost"
          disabled={!available || !readActive || !!state.loading}
          onClick={() => setAttempt((value) => value + 1)}
        >
          {state.failed ? uiText('retryLoadingFullRecord') : uiText('loadFullRecord')}
        </Button>
      )}
      {complete && complete.length > displayCharacters && (
        <div>
          <Button
            variant="ghost"
            disabled={page === 0}
            onClick={() => setPage((value) => value - 1)}
          >
            {uiText('previousSection')}
          </Button>
          <Button
            variant="ghost"
            disabled={start + displayCharacters >= complete.length}
            onClick={() => setPage((value) => value + 1)}
          >
            {uiText('nextSection')}
          </Button>
        </div>
      )}
    </>
  );
}
