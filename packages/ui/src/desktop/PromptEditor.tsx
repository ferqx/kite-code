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
import { NativeButton } from './components/ui/button';
import { Textarea } from './components/ui/textarea';
import { displayText, useTranslation } from './i18n';
import { inlineCapabilityText } from './prompt-capability-mentions';
import {
  inlineFileBoundary,
  inlineFileRanges,
  referencePaddingEdges,
} from './prompt-file-mentions';
import type { PromptCapabilityReference } from './prompt-references';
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
  onSend(text: string): void;
  onFiles?(files: readonly File[]): void;
  shortcuts?: readonly PromptShortcut[];
  beforeInput?: ReactNode;
  inlineFiles?: readonly string[];
  inlineCapabilities?: readonly PromptCapabilityReference[];
  referenceLabels?: readonly string[];
  referenceRootLabel?: string;
  onReferenceQuery?: (query: string | undefined) => void;
  /** The query answered by shortcuts, or null while an asynchronous search is pending. */
  referenceResultsQuery?: string | null;
}

/** Plain text in, original Markdown out. Only messages render Markdown. */
export function PromptEditor(props: PromptEditorProps) {
  const uiText = useTranslation('activity');

  const blocked = useReadGate();
  const readActive = useConversationReadActive();
  const unavailable = props.disabled || blocked || !readActive;
  const root = useRef<HTMLTextAreaElement>(null);
  const ink = useRef<HTMLDivElement>(null);
  const shortcutMenu = useRef<HTMLDivElement>(null);
  const referenceMenuHeight = useRef<number>(undefined);
  const current = useRef({ ...props, unavailable });
  current.current = { ...props, unavailable };
  const installed = useRef({ value: props.value, scope: props.scopeKey });
  const committedScope = useRef(props.scopeKey);
  const composition = useRef<string | undefined>(undefined);
  const compositionSpace = useRef<{ offset: number; value: string }>(undefined);
  const beforeInput = useRef<(event: InputEvent) => void>(() => {});
  const bindEditor = useCallback((element: HTMLTextAreaElement | null) => {
    root.current = element;
    if (!element) return;
    const receiveInput = (event: InputEvent) => beforeInput.current(event);
    element.addEventListener('beforeinput', receiveInput);
    return () => {
      element.removeEventListener('beforeinput', receiveInput);
      root.current = null;
    };
  }, []);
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
  const references = referenceQuery !== undefined && !!props.onReferenceQuery;
  const referencePending =
    references &&
    props.referenceResultsQuery !== undefined &&
    props.referenceResultsQuery !== referenceQuery;
  const query = token?.query.toLowerCase() ?? '';
  const choices =
    token && !referencePending
      ? (props.shortcuts ?? []).filter(
          (item) =>
            item.trigger === token.trigger &&
            (!item.standalone || text.trim() === `${token.trigger}${token.query}`) &&
            (!item.wholeDraft || (token.start === 0 && token.end === text.length)) &&
            (item.trigger === '/'
              ? item.id.toLowerCase().startsWith(query)
              : `${item.id} ${item.label} ${item.search ?? ''}`.toLowerCase().includes(query)),
        )
      : [];
  const highlighted = Math.min(activeIndex, Math.max(0, choices.length - 1));
  const menuOpen = references || choices.length > 0;
  useLayoutEffect(() => {
    if (!references) referenceMenuHeight.current = undefined;
    else if (!referencePending) referenceMenuHeight.current = shortcutMenu.current?.offsetHeight;
  });
  const capabilityLabels = new Map(
    (props.inlineCapabilities ?? []).map((ref) => [inlineCapabilityText(ref), ref.kind]),
  );
  const visibleLabels = new Set([...(props.inlineFiles ?? []), ...capabilityLabels.keys()]);
  const inlineLabels = props.referenceLabels ?? [...visibleLabels];
  const selected = inlineFileRanges(text, inlineLabels).filter(
    ({ start, end }) =>
      visibleLabels.has(text.slice(start, end)) &&
      (token?.trigger !== '@' || start !== token.start),
  );
  const paints = selected.length > 0;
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
      compositionSpace.current = undefined;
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
  const referenceInDirection = (caret: number, backward: boolean) =>
    selected.find(({ start, end }) =>
      backward ? start < caret && caret <= end : start <= caret && caret < end,
    );
  const snapReferenceSelection = (element: HTMLTextAreaElement) => {
    if (composition.current !== undefined || element.value !== text || !admitted(element)) return;
    const { selectionStart, selectionEnd, selectionDirection } = element;
    const insideReference = (offset: number) =>
      selected.find(({ start, end }) => start < offset && offset < end);
    const first = insideReference(selectionStart);
    if (selectionStart === selectionEnd) {
      if (!first) return;
      const edge =
        selectionStart - first.start < first.end - selectionStart ? first.start : first.end;
      element.setSelectionRange(edge, edge);
      return;
    }
    const last = insideReference(selectionEnd);
    if (first || last)
      element.setSelectionRange(
        first?.start ?? selectionStart,
        last?.end ?? selectionEnd,
        selectionDirection,
      );
  };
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
      (props.shortcuts?.length || props.onReferenceQuery)
        ? promptShortcutToken(element.value, element.selectionStart, element.selectionEnd)
        : undefined;
    const inline =
      next &&
      inlineFileRanges(element.value, inlineLabels).some(
        ({ start, end }) =>
          start <= next.start &&
          next.end <= end &&
          visibleLabels.has(element.value.slice(start, end)),
      );
    // A query that now matches an existing reference is still being typed at this position.
    const continuing = token?.trigger === '@' && token.start === next?.start;
    setOpened(next && (!inline || continuing) ? { scope: props.scopeKey, token: next } : undefined);
    setActiveIndex(0);
  };
  const insertBesideReference = (
    element: HTMLTextAreaElement,
    value: string,
    composing = false,
  ) => {
    if (!admitted(element) || element.value !== text || (!value && !composing)) return false;
    const inserted = value.replace(/\r\n?/gu, '\n');
    const { selectionStart: start, selectionEnd: end } = element;
    const before =
      (composing || !inlineFileBoundary(inserted[0])) &&
      selected.some((range) => range.end === start);
    const after =
      (composing || !inlineFileBoundary(inserted.at(-1))) &&
      selected.some((range) => range.start === end);
    if (!before && !after) return false;
    const insertion = `${before ? ' ' : ''}${inserted}${after ? ' ' : ''}`;
    if (
      element.maxLength >= 0 &&
      text.length - (end - start) + insertion.length > element.maxLength
    )
      return true;
    // Use Chromium's text edit transaction so the separator and typed text can be undone together.
    const edited = element.ownerDocument.execCommand?.('insertText', false, insertion);
    if (!edited) element.setRangeText(insertion, start, end, 'end');
    if (after) {
      const caret = start + insertion.length - 1;
      element.setSelectionRange(caret, caret);
    }
    if (composing) compositionSpace.current = { offset: start, value: element.value };
    if (!edited) publish(element);
    if (after || !edited) openShortcuts(element);
    return true;
  };
  beforeInput.current = (event) => {
    if (
      composition.current !== undefined ||
      !event.cancelable ||
      !event.inputType.startsWith('insert')
    )
      return;
    const element = root.current;
    const value = event.data ?? event.dataTransfer?.getData('text/plain');
    if (element && value && insertBesideReference(element, value)) event.preventDefault();
  };
  const chooseShortcut = (element: HTMLTextAreaElement, choice: PromptShortcut) => {
    if (!admitted(element) || !token || composition.current !== undefined) return;
    const at = promptShortcutToken(element.value, element.selectionStart, element.selectionEnd);
    if (
      !at ||
      at.start !== token.start ||
      at.end !== token.end ||
      at.trigger !== token.trigger ||
      at.query !== token.query ||
      (choice.standalone && element.value.trim() !== `${at.trigger}${at.query}`) ||
      (choice.wholeDraft && (at.start !== 0 || at.end !== element.value.length))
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
      const original = element.value;
      const commit = choice.commit;
      const insert = () => {
        if (
          !admitted(element) ||
          composition.current !== undefined ||
          element.value !== original ||
          element.selectionStart !== at.end ||
          element.selectionEnd !== at.end
        )
          return false;
        const next = original.slice(0, at.start) + value + original.slice(at.end);
        if (!commit(next)) return false;
        element.setRangeText(value, at.start, at.end, 'end');
        source.current = next;
        setText(next);
        return true;
      };
      if (choice.open) choice.open(element, insert);
      else insert();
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
    <div
      className="prompt-editor-shell"
      data-reference-highlight={paints ? (composing ? 'composition' : 'text') : undefined}
    >
      {props.beforeInput}
      <div className="prompt-editor-input-plane">
        {paints && (
          <div ref={ink} className="prompt-editor prompt-editor-ink" aria-hidden="true">
            {selected.map(({ start, end }, index) => {
              const label = text.slice(start, end);
              const capability = capabilityLabels.get(label);
              return (
                <Fragment key={start}>
                  {text.slice(selected[index - 1]?.end ?? 0, start)}
                  <span
                    className={capability ? 'prompt-inline-capability' : 'prompt-inline-file'}
                    data-prompt-mention={capability}
                    data-reference-padding={referencePaddingEdges(text, selected, index)}
                  >
                    {label}
                  </span>
                </Fragment>
              );
            })}
            {text.slice(selected.at(-1)?.end ?? 0)}
            {text.endsWith('\n') && ' '}
          </div>
        )}
        <Textarea
          key={generation}
          ref={bindEditor}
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
          onSelect={(event) => snapReferenceSelection(event.currentTarget)}
          onBlur={() => setOpened(undefined)}
          onCompositionStart={(event) => {
            if (admitted(event.currentTarget)) {
              composition.current = props.scopeKey;
              setComposing(true);
              const element = event.currentTarget;
              if (element.selectionStart === element.selectionEnd)
                insertBesideReference(element, '', true);
            }
            setOpened(undefined);
          }}
          onCompositionEnd={(event) => {
            const element = event.currentTarget;
            if (element !== root.current) return;
            const space = compositionSpace.current;
            compositionSpace.current = undefined;
            composition.current = undefined;
            setComposing(false);
            if (space && !event.data && element.value === space.value && admitted(element)) {
              element.setSelectionRange(space.offset, space.offset + 1);
              if (!element.ownerDocument.execCommand?.('delete'))
                element.setRangeText('', space.offset, space.offset + 1, 'start');
            }
            publish(element);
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
              const mention = referenceInDirection(
                target.selectionStart,
                event.key === 'Backspace',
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
              (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey &&
              (event.shiftKey || target.selectionStart === target.selectionEnd) &&
              admitted(target)
            ) {
              const { selectionStart, selectionEnd, selectionDirection } = target;
              const [anchor, focus] =
                selectionDirection === 'backward'
                  ? [selectionEnd, selectionStart]
                  : [selectionStart, selectionEnd];
              const left = event.key === 'ArrowLeft';
              const mention = referenceInDirection(focus, left);
              if (mention) {
                const edge = left ? mention.start : mention.end;
                const fixed = event.shiftKey ? anchor : edge;
                event.preventDefault();
                target.setSelectionRange(
                  Math.min(fixed, edge),
                  Math.max(fixed, edge),
                  edge < fixed ? 'backward' : 'forward',
                );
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
              if (
                (choices.length || referencePending) &&
                (event.key === 'ArrowDown' || event.key === 'ArrowUp')
              ) {
                event.preventDefault();
                if (!choices.length) return;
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
            current.current.onSend(event.currentTarget.value);
          }}
          onClick={(event) => {
            snapReferenceSelection(event.currentTarget);
            openShortcuts(event.currentTarget);
          }}
          onPaste={(event) => {
            if (current.current.unavailable || event.clipboardData.files.length) {
              event.preventDefault();
              receiveFiles(event.currentTarget, event.clipboardData.files);
            } else if (
              composition.current === undefined &&
              insertBesideReference(event.currentTarget, event.clipboardData.getData('text/plain'))
            ) {
              event.preventDefault();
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
          ref={shortcutMenu}
          id={menuId}
          role="listbox"
          aria-busy={referencePending || undefined}
          aria-label={
            references
              ? uiText('referenceInThisMessage')
              : token?.trigger === '@'
                ? uiText('referencesAndAttachments')
                : uiText('quickCommands')
          }
          className="composer-popover prompt-shortcuts"
          data-shortcut-trigger={token?.trigger}
          style={referencePending ? { blockSize: referenceMenuHeight.current } : undefined}
        >
          {referencePending ? (
            <div className="prompt-reference-placeholder" aria-hidden="true">
              {referencePlaceholderRows.map((row) => (
                <div key={row} className="prompt-reference-placeholder-row" />
              ))}
            </div>
          ) : references && !choices.length ? (
            <div className="composer-popover-label prompt-reference-empty">
              {uiText('noMatches')}
            </div>
          ) : null}
          {choices.map((choice, index) => {
            const rootFile = choice.group === 'file' && choice.detail === choice.label;
            const tag = rootFile ? props.referenceRootLabel : choice.tag;
            const detail = rootFile ? (tag ? undefined : uiText('workspaceRoot')) : choice.detail;
            return (
              <div key={choice.id}>
                {choice.group && choice.group !== choices[index - 1]?.group && (
                  <div className="composer-popover-label prompt-reference-group">
                    {referenceLabels[choice.group]}
                  </div>
                )}
                <NativeButton
                  type="button"
                  role="option"
                  tabIndex={-1}
                  id={`${menuId}-${index}`}
                  aria-label={choice.open ? uiText('connect', [choice.label]) : undefined}
                  aria-selected={index === highlighted}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => root.current && chooseShortcut(root.current, choice)}
                >
                  {choice.group && (
                    <PromptReferenceIcon
                      kind={choice.group === 'plugin-connection' ? 'plugin' : choice.group}
                    />
                  )}
                  <span className="prompt-reference-label">
                    <span className="prompt-reference-name" title={choice.label}>
                      {choice.label}
                    </span>
                    {tag && (
                      <span className="prompt-reference-tag" title={rootFile ? tag : undefined}>
                        {tag}
                      </span>
                    )}
                    {detail && <small title={detail}>{detail}</small>}
                  </span>
                </NativeButton>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

const referenceLabels = {
  get file() {
    return displayText('activity', 'files');
  },
  get skill() {
    return displayText('activity', 'skills');
  },
  get plugin() {
    return displayText('activity', 'plugins');
  },
  get 'plugin-connection'() {
    return displayText('activity', 'pluginsToConnect');
  },
};
const referencePlaceholderRows = Array.from({ length: 12 }, (_, index) => `row-${index}`);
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
