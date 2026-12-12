import { Box, Text, useInput } from 'ink';
import { ScrollList } from 'ink-scroll-list';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import stringWidth from 'string-width';
import { useFileSearch } from '#kite-cli/tui/hooks/use-file-search';
import {
  SLASH_COMMAND_DEFS,
  SLASH_COMMANDS,
  type SlashSuggestionData,
  useSlashSuggestions,
} from '#kite-cli/tui/hooks/use-slash-suggestions';
import { useWindowSize } from '#kite-cli/tui/hooks/use-window-size-sig';
import { useTheme } from '#kite-cli/tui/theme';
import { useOverlayHeight } from '../hooks/use-overlay-height';
import { useTerminalFocus } from '../hooks/use-terminal-focus';
import type { AtomicBlock } from './CtrlSafeTextInput';
import CtrlSafeTextInput from './CtrlSafeTextInput';
import OverlayFrame, { OverlayShortcutBar } from './OverlayFrame';
import { OverlayEmptyState, OverlayList, OverlayListRow } from './OverlayPrimitives';

export const PASTE_THRESHOLD = 100;
const MAX_INPUT_LENGTH = 100_000; // 100KB — reject input exceeding this to prevent DOS

interface PasteState {
  pastedContent: string;
  placeholder: string;
}

export type { SlashSuggestionData } from '#kite-cli/tui/hooks/use-slash-suggestions';

interface InputLineProps {
  mode: 'prompt' | 'approval' | 'question';
  onSubmit: (value: string, restore: () => void) => void;
  disabled?: boolean;
  placeholder?: string;
  workspace: string;
  overlayActive?: boolean;
  onSlashSuggestionChange?: (data: SlashSuggestionData | null) => void;
  /** Initial value — used to restore input text after resize remount. */
  initialValue?: string;
  /** Called when the input value changes (for external state sync). */
  onValueChange?: (value: string) => void;
  /** Parent-owned value replacement that preserves this component's input history. */
  restoreRequest?: { readonly revision: number; readonly value: string };
  /** Plan mode — 方案模式下显示专用 indicator bar */
  planMode?: boolean;
  /** Plan name — 方案名称，显示在顶部边框中 */
  planName?: string;
}

function commonPrefix(strings: string[]): string {
  if (strings.length === 0) return '';
  let prefix = strings[0]!;
  for (const s of strings.slice(1)) {
    let i = 0;
    while (i < prefix.length && i < s.length && prefix[i] === s[i]) i++;
    prefix = prefix.slice(0, i);
    if (prefix === '') break;
  }
  return prefix;
}

function completeSlash(input: string): string | null {
  if (!input.startsWith('/')) return null;

  const [cmd, ...rest] = input.slice(1).split(/\s+/);
  const restStr = rest.join(' ');

  if (!cmd) return null;

  if (rest.length === 0 || (rest.length === 1 && restStr.length === 0)) {
    const partial = cmd.toLowerCase();
    const matches = SLASH_COMMANDS.filter((c) => c.startsWith(partial));
    if (matches.length === 1) return `/${matches[0]}`;
    if (matches.length > 1) {
      const prefix = commonPrefix(matches);
      if (prefix.length > partial.length) return `/${prefix}`;
    }
    return null;
  }

  return null;
}

function isExactSlashCommand(input: string): boolean {
  if (!input.startsWith('/') || /\s/.test(input)) return false;
  const command = input.slice(1).toLowerCase();
  return (
    command.length > 0 &&
    SLASH_COMMAND_DEFS.some(
      (definition) => definition.name === command || definition.aliases.includes(command),
    )
  );
}

export default function InputLine({
  mode,
  onSubmit,
  disabled,
  placeholder,
  workspace,
  overlayActive,
  onSlashSuggestionChange,
  initialValue = '',
  onValueChange,
  restoreRequest,
  planMode = false,
  planName,
}: InputLineProps) {
  const t = useTheme();
  const { columns } = useWindowSize();
  // Keep the shared DEC focus-reporting lifecycle active, but do not let
  // window focus toggle the synthetic input cursor. Scrollbar interaction can
  // emit FocusOut/FocusIn; changing the rendered frame for those reports makes
  // real terminals follow the live cursor back to the bottom.
  useTerminalFocus();
  const fileMaxHeight = useOverlayHeight(7);
  // Keep the cursor hidden until CtrlSafeTextInput confirms that Ink registered
  // its keyboard listener, without deferring readiness to a later timer turn.
  const [inputReady, setInputReady] = useState(false);
  const handleInputReady = useCallback(() => {
    setInputReady(true);
  }, []);
  // Prevent stale useInput handler from firing after unmount (session switch via key={activeSessionId})
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [value, setValue] = useState(initialValue);
  // Sync value changes to parent for resize persistence
  useEffect(() => {
    onValueChange?.(value);
  }, [value, onValueChange]);
  const valueRef = useRef(value);
  valueRef.current = value;
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const fileSearch = useFileSearch(value, workspace);
  const slashSuggestions = useSlashSuggestions(value);
  // Exact commands submit through the normal input route. Suggestions are
  // intentionally partial-command affordances, so they do not compete for
  // Enter after a command is fully spelled.
  const slashMatched = useMemo(() => isExactSlashCommand(value), [value]);
  const [dismissedSlashValue, setDismissedSlashValue] = useState<string | null>(null);
  const slashSuggestionActive =
    slashSuggestions.active && !slashMatched && dismissedSlashValue !== value;
  const dismissedSlashValueRef = useRef(dismissedSlashValue);
  dismissedSlashValueRef.current = dismissedSlashValue;
  // Refs for useInput to avoid Ink 7 stale closure (read latest values)
  const slashSuggestionsRef = useRef(slashSuggestions);
  slashSuggestionsRef.current = slashSuggestions;
  const fileSearchRef = useRef(fileSearch);
  fileSearchRef.current = fileSearch;

  // Notify parent about slash suggestion changes
  useEffect(() => {
    if (onSlashSuggestionChange) {
      if (slashSuggestionActive && slashSuggestions.result) {
        onSlashSuggestionChange({
          kind: slashSuggestions.result.kind,
          partial: slashSuggestions.result.partial,
          items: slashSuggestions.result.items,
          selectedIndex: slashSuggestions.selectedIndex,
        });
      } else {
        onSlashSuggestionChange(null);
      }
    }
  }, [
    slashSuggestionActive,
    slashSuggestions.result,
    slashSuggestions.selectedIndex,
    onSlashSuggestionChange,
  ]);

  // Force TextInput remount on programmatic value changes so cursor resets to end.
  // ink-text-input only advances cursorOffset when it exceeds new length, never
  // when the value grows externally — so we remount via changing key.
  const textKeyRef = useRef(0);
  const commitValue = useCallback((next: string) => {
    textKeyRef.current++;
    setValue(next);
  }, []);
  const appliedRestoreRevisionRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!restoreRequest || appliedRestoreRevisionRef.current === restoreRequest.revision) return;
    appliedRestoreRevisionRef.current = restoreRequest.revision;
    valueRef.current = restoreRequest.value;
    commitValue(restoreRequest.value);
    onValueChange?.(restoreRequest.value);
  }, [commitValue, onValueChange, restoreRequest]);
  const restoreSubmittedValue = useCallback(
    (submitted: string) => {
      let restored = false;
      return () => {
        if (restored) return;
        restored = true;
        setTimeout(() => {
          if (!mountedRef.current) return;
          const current = valueRef.current;
          const next = current.length === 0 ? submitted : `${submitted}\n${current}`;
          valueRef.current = next;
          commitValue(next);
          onValueChange?.(next);
        }, 0);
      };
    },
    [commitValue, onValueChange],
  );
  // Track whether slash input needs commit (active suggestions + partial match).
  // Set after slashMatched is computed below.
  const slashNeedsCommitRef = useRef(false);
  // Track whether @file search is active so handleSubmit can suppress
  // premature TextInput submits (same root cause as slash suggestions).
  const fileActiveRef = useRef(false);
  fileActiveRef.current = fileSearch.active;

  const [pasteState, setPasteState] = useState<PasteState | null>(null);
  const [inputWarning, setInputWarning] = useState<string | null>(null);
  const pasteStateRef = useRef(pasteState);
  pasteStateRef.current = pasteState;

  const clearPasteState = useCallback(() => setPasteState(null), []);

  const handleChange = useCallback(
    (next: string, meta?: { insertPos: number; insertLen: number }) => {
      setDismissedSlashValue(null);
      if (meta && meta.insertLen >= PASTE_THRESHOLD) {
        const ps = pasteStateRef.current;
        const { insertPos, insertLen } = meta;
        const pastedContent = next.slice(insertPos, insertPos + insertLen);

        if (ps) {
          const oldIdx = next.indexOf(ps.placeholder);
          if (oldIdx >= 0) {
            const cleaned = next.slice(0, oldIdx) + next.slice(oldIdx + ps.placeholder.length);
            let adjustedPos = insertPos;
            if (insertPos >= oldIdx + ps.placeholder.length) {
              adjustedPos = insertPos - ps.placeholder.length;
            }
            const placeholder = `[已粘贴 ${pastedContent.length.toLocaleString()} 字符]`;
            const before = cleaned.slice(0, adjustedPos);
            const after = cleaned.slice(adjustedPos + insertLen);
            setPasteState({ pastedContent, placeholder });
            textKeyRef.current++;
            setValue(before + placeholder + after);
            return;
          }
        }

        const placeholder = `[已粘贴 ${pastedContent.length.toLocaleString()} 字符]`;
        const before = next.slice(0, insertPos);
        const after = next.slice(insertPos + insertLen);
        setPasteState({ pastedContent, placeholder });
        textKeyRef.current++;
        setValue(before + placeholder + after);
        return;
      }

      setValue(next);
    },
    [],
  );

  useEffect(() => {
    if (pasteState && !value.includes(pasteState.placeholder)) {
      setPasteState(null);
    }
  }, [value, pasteState]);

  // Auto-dismiss input warning after 3 seconds
  useEffect(() => {
    if (!inputWarning) return;
    const timer = setTimeout(() => setInputWarning(null), 3000);
    return () => clearTimeout(timer);
  }, [inputWarning]);

  const atomicBlock: AtomicBlock | undefined = pasteState
    ? (() => {
        const idx = value.indexOf(pasteState.placeholder);
        if (idx < 0) return undefined;
        return { start: idx, end: idx + pasteState.placeholder.length - 1 };
      })()
    : undefined;

  const handleSubmit = useCallback(
    (val: string) => {
      const ps = pasteStateRef.current;
      let finalValue: string;
      if (ps) {
        const idx = val.indexOf(ps.placeholder);
        if (idx >= 0) {
          finalValue =
            val.slice(0, idx) + ps.pastedContent + val.slice(idx + ps.placeholder.length);
        } else {
          finalValue = val;
        }
      } else {
        finalValue = val;
      }

      // Normalize \r\n and standalone \r to \n, preventing carriage
      // return from resetting cursor to column 0 and overwriting output.
      finalValue = finalValue.replace(/\r\n?/g, '\n');

      if (!finalValue.trim()) return;
      if (finalValue.length > MAX_INPUT_LENGTH) {
        // Reject oversized input with visual feedback
        setInputWarning(
          `Input too large (${(finalValue.length / 1000).toFixed(0)}KB > ${(MAX_INPUT_LENGTH / 1000).toFixed(0)}KB limit)`,
        );
        return;
      }
      if (finalValue.startsWith('/') && slashNeedsCommitRef.current) return;
      if (fileActiveRef.current) return;
      setPasteState(null);
      setHistory((prev) => {
        const next = [...prev, finalValue];
        // Cap history to prevent unbounded memory growth
        if (next.length > 500) return next.slice(next.length - 500);
        return next;
      });
      setHistoryIndex(-1);
      textKeyRef.current++;
      onValueChange?.(''); // clear ref BEFORE onSubmit: session switch may remount InputLine
      // The exact-command submit path owns Enter itself, so clear the parent
      // suggestion projection synchronously before a local slash action can
      // render its result. Waiting for the effect driven by setValue('') lets
      // a subsequent exact command be routed through a stale suggestion.
      if (finalValue.startsWith('/')) onSlashSuggestionChange?.(null);
      valueRef.current = '';
      setValue('');
      onSubmit(finalValue, restoreSubmittedValue(finalValue));
    },
    [onSubmit, onValueChange, onSlashSuggestionChange, restoreSubmittedValue],
  );
  const handleSubmitRef = useRef(handleSubmit);
  handleSubmitRef.current = handleSubmit;

  // A partial command is owned by the suggestion route so Enter completes it.
  // An exact command is owned by the normal submit path, even if its dropdown
  // remains visible. This gives every Enter press exactly one owner.
  slashNeedsCommitRef.current = slashSuggestionActive && !slashMatched;

  // Ghost text: the untyped suffix of the selected suggestion, shown as a dimmed preview
  const slashGhost = useMemo((): string | null => {
    if (!slashSuggestionActive || !slashSuggestions.result) return null;
    const selected = slashSuggestions.result.items[slashSuggestions.selectedIndex];
    if (!selected || selected.disabled) return null;
    const suffix = selected.command.slice(slashSuggestions.result.partial.length);
    return suffix.length > 0 ? suffix : null;
  }, [slashSuggestionActive, slashSuggestions.result, slashSuggestions.selectedIndex]);

  const applyHistoryEntry = useCallback((entry: string) => {
    if (entry.length >= PASTE_THRESHOLD) {
      const placeholder = `[已粘贴 ${entry.length.toLocaleString()} 字符]`;
      setPasteState({ pastedContent: entry, placeholder });
      textKeyRef.current++;
      setValue(placeholder);
    } else {
      setPasteState(null);
      textKeyRef.current++;
      setValue(entry);
    }
  }, []);

  // History navigation triggered by CtrlSafeTextInput when cursor is at line boundary
  const handleNavigateHistory = useCallback(
    (direction: 'up' | 'down') => {
      if (direction === 'up' && history.length > 0) {
        const idx = historyIndex === -1 ? history.length - 1 : Math.max(0, historyIndex - 1);
        setHistoryIndex(idx);
        applyHistoryEntry(history[idx]!);
      } else if (direction === 'down') {
        if (historyIndex === -1) return;
        const idx = historyIndex + 1;
        if (idx >= history.length) {
          setHistoryIndex(-1);
          setPasteState(null);
          setValue('');
        } else {
          setHistoryIndex(idx);
          applyHistoryEntry(history[idx]!);
        }
      }
    },
    [history, historyIndex, applyHistoryEntry],
  );

  useInput(
    (
      input: string,
      key: {
        upArrow?: boolean;
        downArrow?: boolean;
        return?: boolean;
        shift?: boolean;
        meta?: boolean;
        tab?: boolean;
        escape?: boolean;
        rightArrow?: boolean;
        ctrl?: boolean;
      },
    ) => {
      // Ignore events after unmount (session switch via key={activeSessionId})
      if (!mountedRef.current) return;
      // When an overlay is active, yield all keyboard handling to it
      if (overlayActive) return;

      if (key.escape && pasteStateRef.current) {
        setPasteState(null);
        commitValue('');
        return;
      }

      const ss = slashSuggestionsRef.current;
      const fs = fileSearchRef.current;

      // Slash command suggestion navigation
      const submitKey = key.return || input === '\r' || input === '\n';
      if (ss.active && ss.result && dismissedSlashValueRef.current !== valueRef.current) {
        if (key.escape) {
          // Dismiss suggestions without clearing input (preserve what user typed)
          setDismissedSlashValue(valueRef.current);
          onSlashSuggestionChange?.(null);
          return;
        }
        if (key.upArrow) {
          ss.setSelectedIndex((s: number) => Math.max(0, s - 1));
          return;
        }
        if (key.downArrow) {
          ss.setSelectedIndex((s: number) => Math.min(ss.result!.items.length - 1, s + 1));
          return;
        }
        if (key.tab || key.rightArrow) {
          // Commit ghost text: shell-style common prefix completion
          const enabledItems = ss.result.items.filter((item) => !item.disabled);
          if (enabledItems.length === 0) return;
          const names = enabledItems.map((item) => item.command);
          const prefix = commonPrefix(names);
          if (prefix.length > ss.result.partial.length) {
            commitValue(`/${prefix}`);
          } else {
            // No common prefix extension — commit the selected item directly
            const selected = ss.result.items[ss.selectedIndex];
            if (selected && !selected.disabled) {
              commitValue(ss.replaceCommand(selected));
            }
          }
          return;
        }
        if (submitKey && !isExactSlashCommand(valueRef.current)) {
          // Commit completed command and submit it inline — TextInput already
          // processed Enter (with the partial text) and was suppressed via
          // slashActiveRef in handleSubmit.
          const selected = ss.result.items[ss.selectedIndex];
          if (selected && !selected.disabled) {
            const fullCmd = ss.replaceCommand(selected);
            onValueChange?.(''); // clear ref BEFORE onSubmit so remount sees empty value
            setHistory((prev) => [...prev, fullCmd]);
            setHistoryIndex(-1);
            textKeyRef.current++;
            onSlashSuggestionChange?.(null);
            valueRef.current = '';
            setValue('');
            onSubmit(fullCmd, restoreSubmittedValue(fullCmd));
          }
          return;
        }
      }

      // @file search navigation
      if (fs.active) {
        if (key.escape) {
          // Remove @query to dismiss the dropdown
          commitValue(valueRef.current.replace(/@\S*$/, ''));
          return;
        }
        if (key.upArrow) {
          fs.setSelectedIndex((s: number) => Math.max(0, s - 1));
          return;
        }
        if (key.downArrow) {
          fs.setSelectedIndex((s: number) => Math.min(fs.results.length - 1, s + 1));
          return;
        }
        if (key.tab) {
          const selected = fs.results[fs.selectedIndex];
          if (selected) {
            commitValue(fs.replaceQuery(selected));
          }
          return;
        }
        if (submitKey) {
          // Same root cause as slash suggestions: TextInput fires before
          // InputLine and would submit the uncompleted text. Commit + submit
          // inline; handleSubmit suppresses the premature TextInput submit.
          const selected = fs.results[fs.selectedIndex];
          if (selected) {
            const newVal = fs.replaceQuery(selected);
            onValueChange?.(''); // clear ref BEFORE onSubmit so remount sees empty value
            commitValue(newVal);
            setHistory((prev) => [...prev, newVal]);
            setHistoryIndex(-1);
            textKeyRef.current++;
            valueRef.current = '';
            onSubmit(newVal, restoreSubmittedValue(newVal));
            setValue('');
          }
          return;
        }
      }

      // Tab completion for slash commands (fallback when dropdown is not active)
      if (key.tab) {
        const completed = completeSlash(valueRef.current);
        if (completed) {
          commitValue(completed);
        }
        return;
      }

      if (submitKey) {
        if (key.shift || key.meta) {
          // Handled by CtrlSafeTextInput (inserts at cursor position).
          return;
        }
        handleSubmitRef.current(valueRef.current);
        return;
      }
      // Up/Down cursor movement and history navigation are handled by
      // CtrlSafeTextInput (multi-line cursor) via onNavigateHistory callback.
    },
  );

  if (disabled) {
    return (
      <Box>
        <Text color={t.dim}>Waiting for response...</Text>
      </Box>
    );
  }

  const promptChar =
    mode === 'approval' ? '↑↓ select · Enter confirm  ' : mode === 'question' ? '? ' : '❯ ';
  const promptWidth = stringWidth(promptChar);
  const inputMaxWidth = Math.max(1, columns - promptWidth);

  // Slash suggestions are rendered in App.tsx Overlay area

  const sepWidth = inputMaxWidth + promptWidth;

  return (
    <Box flexDirection="column">
      {/* Top separator — plan mode 时右侧嵌入 plan 名称 */}
      <Text color={planMode ? t.primary : undefined}>
        {planMode
          ? (() => {
              const label = ` ${(planName || 'plan').toLowerCase()} ────`;
              return '─'.repeat(Math.max(0, sepWidth - stringWidth(label))) + label;
            })()
          : '─'.repeat(sepWidth)}
      </Text>
      {/* Main input line with ghost text */}
      <Box>
        <Text bold={slashMatched}>{promptChar}</Text>
        <CtrlSafeTextInput
          key={textKeyRef.current}
          value={value}
          onChange={handleChange}
          onSubmit={handleSubmit}
          placeholder={placeholder}
          focus={!overlayActive}
          showCursor={inputReady}
          onInputReady={handleInputReady}
          atomicBlock={atomicBlock}
          onRemoveAtomicBlock={clearPasteState}
          onNavigateHistory={handleNavigateHistory}
          disableArrowNav={slashSuggestionActive || fileSearch.active}
          trailingText={slashGhost ?? undefined}
          maxWidth={inputMaxWidth}
        />
      </Box>
      {/* Bottom separator — plan mode 时与顶边同色高亮 */}
      <Text color={planMode ? t.primary : undefined}>{'─'.repeat(sepWidth)}</Text>

      {inputWarning && (
        <Box marginTop={1}>
          <Text color={t.error}>{inputWarning}</Text>
        </Box>
      )}

      {/* @file search dropdown */}
      {fileSearch.active &&
        (() => {
          if (fileSearch.results.length === 0) {
            return (
              <OverlayFrame
                title={`文件匹配 @${fileSearch.query}`}
                footer={<OverlayShortcutBar shortcuts={[{ keys: 'Esc', label: '关闭' }]} />}
              >
                <OverlayEmptyState>No matching files</OverlayEmptyState>
              </OverlayFrame>
            );
          }
          const listHeight = Math.max(3, fileMaxHeight - 2);
          const fileNameWidth = Math.max(12, Math.min(32, Math.floor((columns - 6) * 0.35)));
          return (
            <OverlayFrame
              title={`文件匹配 @${fileSearch.query}`}
              meta={
                <Text color={t.dim}>
                  {fileSearch.selectedIndex + 1} / {fileSearch.results.length}
                </Text>
              }
              footer={
                <OverlayShortcutBar
                  shortcuts={[
                    { keys: '↑↓', label: '导航' },
                    { keys: 'Tab / Enter', label: '选择' },
                    { keys: 'Esc', label: '关闭' },
                  ]}
                />
              }
            >
              <Box flexGrow={1} maxHeight={listHeight}>
                <ScrollList selectedIndex={fileSearch.selectedIndex} scrollAlignment="auto">
                  <OverlayList>
                    {fileSearch.results.map((f, i) => {
                      const isSelected = i === fileSearch.selectedIndex;
                      return (
                        <OverlayListRow
                          key={f.path}
                          selected={isSelected}
                          content={
                            <>
                              <Box width={fileNameWidth} flexShrink={0}>
                                <Text
                                  bold={isSelected}
                                  color={isSelected ? t.primary : t.muted}
                                  wrap="truncate-end"
                                >
                                  {f.name}
                                </Text>
                              </Box>
                              <Text color={t.dim} wrap="truncate-end">
                                {f.path}
                              </Text>
                            </>
                          }
                        />
                      );
                    })}
                  </OverlayList>
                </ScrollList>
              </Box>
            </OverlayFrame>
          );
        })()}
    </Box>
  );
}
