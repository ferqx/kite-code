import {
  Fragment,
  type ReactNode,
  type Ref,
  useCallback,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useConversationReadActive } from '../conversation-activity';
import { Textarea } from './components/ui/textarea';
import { inlineCapabilityText } from './prompt-capability-mentions';
import type { PromptCapabilityReference } from './prompt-references';
import { inlineFileRanges } from './prompt-file-mentions';
import {
  type PromptShortcut,
  type PromptShortcutToken,
  promptShortcutToken,
} from './prompt-shortcuts';
import { useReadGate } from './ReadGate';

export interface PromptEditorHandle {
  focus(): void;
  moveCaretToEnd(): void;
}
export interface PromptEditorProps {
  value: string;
  scopeKey: string;
  label: string;
  placeholder?: string;
  maxLength?: number;
  disabled: boolean;
  inputRef?: Ref<PromptEditorHandle>;
  onChange(value: string): void;
  onSend(): void;
  onFiles?(files: readonly File[]): void;
  shortcuts?: readonly PromptShortcut[];
  beforeInput?: ReactNode;
  shortcutHighlight?: boolean;
  inlineFiles?: readonly string[];
  inlineCapabilities?: readonly PromptCapabilityReference[];
  onReferenceQuery?: (query: string | undefined) => void;
  referencesLoading?: boolean;
}

/** Plain text in, original Markdown out. Only messages render Markdown. */
export function PromptEditor(props: PromptEditorProps) {
  const blocked = useReadGate();
  const readActive = useConversationReadActive();
  const unavailable = props.disabled || blocked || !readActive;
  const root = useRef<HTMLTextAreaElement>(null);
  const ink = useRef<HTMLDivElement>(null);
  const current = useRef({ ...props, unavailable });
  current.current = { ...props, unavailable };
  const installed = useRef({ value: props.value, scope: props.scopeKey });
  const committedScope = useRef(props.scopeKey);
  const composition = useRef<string | undefined>(undefined);
  const pendingFocus = useRef(false);
  const source = useRef(props.value);
  const [text, setText] = useState(props.value);
  const [generation, setGeneration] = useState(0);
  const [composing, setComposing] = useState(false);
  const menuId = useId();
  const [opened, setOpened] = useState<{ scope: string; token: PromptShortcutToken }>();
  const [activeIndex, setActiveIndex] = useState(0);
  const token = !unavailable && opened?.scope === props.scopeKey ? opened.token : undefined;
  const referenceQuery = token?.trigger === '@' ? token.query : undefined;
  const choices = token
    ? (props.shortcuts ?? [])
        .filter(
          (item) =>
            item.trigger === token.trigger &&
            `${item.id} ${item.label} ${item.search ?? ''}`
              .toLowerCase()
              .includes(token.query.toLowerCase()),
        )
        .slice(0, 12)
    : [];
  const highlighted = Math.min(activeIndex, Math.max(0, choices.length - 1));
  const references = token?.trigger === '@' && !!props.onReferenceQuery;
  const menuOpen = references || choices.length > 0;
  // Paint the trigger/query without replacing or editing the native textarea.
  const freshToken = token && promptShortcutToken(text, token.end, token.end);
  const colorToken =
    props.shortcutHighlight &&
    freshToken?.start === token?.start &&
    freshToken?.query === token?.query &&
    freshToken?.trigger === token?.trigger &&
    (references || (token?.trigger === '/' && (!token.query || choices.length > 0)))
      ? freshToken
      : undefined;
  const capabilityLabels = new Map(
    (props.inlineCapabilities ?? []).map((ref) => [inlineCapabilityText(ref), ref.kind]),
  );
  const inlineLabels = [...(props.inlineFiles ?? []), ...capabilityLabels.keys()];
  const selected = inlineFileRanges(text, inlineLabels);
  const paintRanges = [
    ...selected.map((range) => ({
      ...range,
      kind: capabilityLabels.get(text.slice(range.start, range.end)) ?? ('file' as const),
    })),
    ...(colorToken &&
    !selected.some((range) => range.start < colorToken.end && colorToken.start < range.end)
      ? [{ ...colorToken, kind: 'query' as const }]
      : []),
  ].sort((a, b) => a.start - b.start);
  const paints = !composing && paintRanges.length > 0;
  const syncInk = useCallback(() => {
    const editor = root.current;
    const layer = ink.current;
    if (!editor || !layer) return;
    layer.style.width = `${editor.clientWidth}px`;
    layer.scrollTop = editor.scrollTop;
    layer.scrollLeft = editor.scrollLeft;
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Updating text can change the native scrollbar and scroll origin even without a box resize.
  useLayoutEffect(() => {
    if (!paints || !root.current) return;
    syncInk();
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncInk) : undefined;
    observer?.observe(root.current);
    return () => observer?.disconnect();
  }, [paints, text, syncInk]);
  const queryReferences = props.onReferenceQuery;
  useLayoutEffect(() => {
    queryReferences?.(referenceQuery);
  }, [queryReferences, referenceQuery]);

  if (installed.current.value !== props.value || installed.current.scope !== props.scopeKey) {
    const scopeChanged = installed.current.scope !== props.scopeKey;
    installed.current = { value: props.value, scope: props.scopeKey };
    if (source.current !== props.value) {
      source.current = props.value;
      setText(props.value);
    }
    // A composing native control must not deliver its old candidate into a new document.
    if (scopeChanged && composition.current !== undefined) {
      pendingFocus.current = root.current?.ownerDocument.activeElement === root.current;
      composition.current = undefined;
      setComposing(false);
      setGeneration((value) => value + 1);
    }
  }
  const focus = useCallback((end = false) => {
    if (current.current.unavailable || !root.current) return;
    root.current.focus({ preventScroll: true });
    if (end) root.current.setSelectionRange(root.current.value.length, root.current.value.length);
  }, []);
  useImperativeHandle(
    props.inputRef,
    () => ({
      focus: () => focus(),
      moveCaretToEnd: () => focus(true),
    }),
    [focus],
  );

  useLayoutEffect(() => {
    if (committedScope.current === props.scopeKey) return;
    committedScope.current = props.scopeKey;
    setOpened(undefined);
    const element = root.current;
    if (!element) return;
    // Native undo survives assigning an equal value. Reset it before paint when
    // the shared control changes scope, without publishing an input event.
    element.value = source.current ? '' : '\n';
    element.value = source.current;
    if (pendingFocus.current) {
      pendingFocus.current = false;
      focus(true);
    }
  }, [props.scopeKey, focus]);

  const admitted = (element: HTMLTextAreaElement) =>
    element === root.current &&
    !current.current.unavailable &&
    current.current.scopeKey === props.scopeKey;
  const publish = (element: HTMLTextAreaElement) => {
    if (element !== root.current) return;
    if (
      !admitted(element) ||
      (composition.current !== undefined && composition.current !== props.scopeKey)
    ) {
      element.value = source.current;
      return;
    }
    const next = element.value;
    if (source.current === next) return;
    source.current = next;
    setText(next);
    current.current.onChange(next);
  };
  const openShortcuts = (element: HTMLTextAreaElement) => {
    const next =
      admitted(element) &&
      composition.current === undefined &&
      (props.shortcuts?.length || props.onReferenceQuery || props.shortcutHighlight)
        ? promptShortcutToken(element.value, element.selectionStart, element.selectionEnd)
        : undefined;
    const inline =
      next &&
      inlineFileRanges(element.value, inlineLabels).some(
        (file) => file.start <= next.start && next.end <= file.end,
      );
    setOpened(next && !inline ? { scope: props.scopeKey, token: next } : undefined);
    setActiveIndex(0);
  };
  const chooseShortcut = (element: HTMLTextAreaElement, choice: PromptShortcut) => {
    if (!admitted(element) || !token || composition.current !== undefined) return;
    const at = promptShortcutToken(element.value, element.selectionStart, element.selectionEnd);
    if (
      !at ||
      at.start !== token.start ||
      at.end !== token.end ||
      at.trigger !== token.trigger ||
      at.query !== token.query
    )
      return;
    setOpened(undefined);
    const insertion = choice.insert ?? '';
    const value =
      insertion.endsWith(' ') && /\s/u.test(element.value[at.end] ?? '')
        ? insertion.slice(0, -1)
        : insertion;
    if (
      props.maxLength !== undefined &&
      element.value.length - (at.end - at.start) + value.length > props.maxLength
    )
      return;
    if (choice.commit) {
      const next = element.value.slice(0, at.start) + value + element.value.slice(at.end);
      if (!choice.commit(next)) return;
      element.setRangeText(value, at.start, at.end, 'end');
      source.current = next;
      setText(next);
      return;
    }
    element.setRangeText(value, at.start, at.end, 'end');
    publish(element);
    choice.action?.();
  };
  const receiveFiles = (element: HTMLTextAreaElement, files: FileList | null) => {
    if (files?.length && admitted(element)) current.current.onFiles?.([...files]);
  };
  return (
    <div className="prompt-editor-shell" data-shortcut-highlight={paints ? '' : undefined}>
      {props.beforeInput}
      <div className="prompt-editor-input-plane">
        {paints && (
          <div ref={ink} className="prompt-editor prompt-editor-ink" aria-hidden="true">
            {paintRanges.map((range, index) => (
              <Fragment key={range.start}>
                {text.slice(paintRanges[index - 1]?.end ?? 0, range.start)}
                <span
                  className={
                    range.kind === 'query'
                      ? 'prompt-shortcut-token'
                      : range.kind === 'file'
                        ? 'prompt-inline-file'
                        : 'prompt-inline-capability'
                  }
                  data-prompt-mention={
                    range.kind === 'plugin' || range.kind === 'skill' ? range.kind : undefined
                  }
                >
                  {text.slice(range.start, range.end)}
                </span>
              </Fragment>
            ))}
            {text.slice(paintRanges.at(-1)?.end ?? 0)}
            {text.endsWith('\n') && ' '}
          </div>
        )}
        <Textarea
          key={generation}
          ref={root}
          className="prompt-editor"
          role="textbox"
          rows={1}
          aria-label={props.label}
          aria-multiline="true"
          aria-controls={menuOpen ? menuId : undefined}
          aria-autocomplete={props.shortcuts?.length || props.onReferenceQuery ? 'list' : undefined}
          aria-activedescendant={choices.length ? `${menuId}-${highlighted}` : undefined}
          aria-disabled={unavailable || undefined}
          data-disabled={props.disabled || undefined}
          placeholder={props.placeholder ?? props.label}
          maxLength={props.maxLength}
          value={text}
          disabled={props.disabled}
          readOnly={unavailable}
          onInput={(event) => {
            publish(event.currentTarget);
            openShortcuts(event.currentTarget);
          }}
          onScroll={syncInk}
          onBlur={() => setOpened(undefined)}
          onCompositionStart={(event) => {
            if (admitted(event.currentTarget)) {
              composition.current = props.scopeKey;
              setComposing(true);
            }
            setOpened(undefined);
          }}
          onCompositionEnd={(event) => {
            if (event.currentTarget !== root.current) return;
            composition.current = undefined;
            setComposing(false);
            publish(event.currentTarget);
          }}
          onKeyDown={(event) => {
            if (
              composition.current !== undefined ||
              event.nativeEvent.isComposing ||
              event.keyCode === 229
            )
              return;
            const target = event.currentTarget;
            if (
              (event.key === 'Backspace' || event.key === 'Delete') &&
              !event.shiftKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey &&
              target.selectionStart === target.selectionEnd &&
              admitted(target)
            ) {
              const caret = target.selectionStart;
              const mention = selected.find((range) =>
                event.key === 'Backspace'
                  ? range.start < caret && caret <= range.end
                  : range.start <= caret && caret < range.end,
              );
              if (mention) {
                event.preventDefault();
                target.setRangeText('', mention.start, mention.end, 'start');
                publish(target);
                setOpened(undefined);
                return;
              }
            }
            if (
              menuOpen &&
              admitted(event.currentTarget) &&
              !event.altKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.shiftKey
            ) {
              if (choices.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                event.preventDefault();
                const next =
                  (highlighted + choices.length + (event.key === 'ArrowDown' ? 1 : -1)) %
                  choices.length;
                setActiveIndex(next);
                event.currentTarget.ownerDocument
                  .getElementById(`${menuId}-${next}`)
                  ?.scrollIntoView({ block: 'nearest' });
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setOpened(undefined);
                return;
              }
              if (event.key === 'Enter') {
                event.preventDefault();
                if (choices[highlighted]) chooseShortcut(event.currentTarget, choices[highlighted]);
                return;
              }
            }
            if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Tab'].includes(event.key))
              setOpened(undefined);
            if (
              event.key !== 'Enter' ||
              event.shiftKey ||
              event.altKey ||
              event.ctrlKey ||
              event.metaKey
            )
              return;
            if (!admitted(event.currentTarget)) {
              event.preventDefault();
              return;
            }
            if (
              composition.current !== undefined ||
              event.nativeEvent.isComposing ||
              event.keyCode === 229
            )
              return;
            event.preventDefault();
            current.current.onSend();
          }}
          onClick={(event) => openShortcuts(event.currentTarget)}
          onPaste={(event) => {
            if (current.current.unavailable || event.clipboardData.files.length) {
              event.preventDefault();
              receiveFiles(event.currentTarget, event.clipboardData.files);
            }
          }}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files')) event.preventDefault();
          }}
          onDrop={(event) => {
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            receiveFiles(event.currentTarget, event.dataTransfer.files);
          }}
        />
      </div>
      {menuOpen && (
        <div
          id={menuId}
          role="listbox"
          aria-label={
            references ? '引用到这条消息' : token?.trigger === '@' ? '引用与附件' : '快捷命令'
          }
          className="composer-popover prompt-shortcuts"
          data-shortcut-trigger={token?.trigger}
        >
          {references && !choices.length && (
            <div
              className="composer-popover-label prompt-reference-empty"
              aria-busy={props.referencesLoading || undefined}
            >
              {!props.referencesLoading && '暂无匹配项'}
            </div>
          )}
          {choices.map((choice, index) => (
            <div key={choice.id}>
              {choice.group && choice.group !== choices[index - 1]?.group && (
                <div className="composer-popover-label prompt-reference-group">
                  {referenceLabels[choice.group]}
                </div>
              )}
              <button
                type="button"
                role="option"
                tabIndex={-1}
                id={`${menuId}-${index}`}
                aria-selected={index === highlighted}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => root.current && chooseShortcut(root.current, choice)}
              >
                {choice.group && <PromptReferenceIcon kind={choice.group} />}
                <span className="prompt-reference-label">
                  <span title={choice.label}>{choice.label}</span>
                  {choice.detail && (
                    <small
                      title={
                        choice.group === 'file' && choice.detail === choice.label
                          ? '工作区根目录'
                          : choice.detail
                      }
                    >
                      {choice.group === 'file' && choice.detail === choice.label
                        ? '工作区根目录'
                        : choice.detail}
                    </small>
                  )}
                </span>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const referenceLabels = { file: '文件', skill: '技能', plugin: '插件' };
const referenceIcons = {
  file: (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M5 3h9l5 5v13H5zM14 3v6h5" />
    </svg>
  ),
  skill: (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="m12 2 2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6z" />
    </svg>
  ),
  plugin: (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M9 3v5m6-5v5M7 8h10v4a5 5 0 0 1-10 0zm5 9v4" />
    </svg>
  ),
};

export function PromptReferenceIcon({ kind }: { kind: keyof typeof referenceIcons }) {
  return (
    <span aria-hidden="true" className="prompt-reference-icon">
      {referenceIcons[kind]}
    </span>
  );
}
