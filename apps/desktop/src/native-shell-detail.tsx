import type { ExecutionOutputPage } from '@kite-ai/client';
import {
  type BackgroundExecutionSummary,
  backgroundExecutionStatusLabel,
  ScrollArea,
  useTerminalText,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import type { NativeJobOutputScope } from './job-output-bridge';
import type { NativeBridge } from './native-bridge';
import { readNativeJobOutput, readNativeShellCommand } from './native-job-output';
import { nativeShellOutput } from './native-shell-output';

export function NativeShellDetail({
  bridge,
  available,
  command,
  onTitleChange,
  status,
  resolveScope,
}: {
  bridge: NativeBridge;
  available: boolean;
  command?: string;
  onTitleChange: (title: string) => void;
  status?: BackgroundExecutionSummary['status'];
  resolveScope: (signal: AbortSignal) => Promise<NativeJobOutputScope>;
}) {
  const uiText = useTranslation('activity');

  const readScope = useEffectEvent(resolveScope);
  const [originalCommand, setOriginalCommand] = useState<string>();
  const [commandSettled, setCommandSettled] = useState(false);
  const [view, setView] = useState<{ facts?: ExecutionOutputPage; failed?: true }>({});
  const snapshot = useRef<ExecutionOutputPage | undefined>(undefined);
  const terminal = useRef<HTMLElement>(null);
  const active =
    status === 'queued' || status === 'starting' || status === 'running' || status === 'stopping';
  const busy = available && !view.facts && !view.failed;
  const output = useMemo(() => view.facts && nativeShellOutput(view.facts.items), [view.facts]);
  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      let failed = false;
      try {
        const scope = await readScope(signal);
        const facts = await readNativeJobOutput({
          bridge,
          scope,
          background: 'environment',
          previous: snapshot.current,
          signal,
          isCurrent: () => !signal.aborted,
        });
        if (signal.aborted) return;
        snapshot.current = facts;
        setView((previous) =>
          !previous.failed && previous.facts?.highWaterSeq === facts.highWaterSeq
            ? previous
            : { facts },
        );
      } catch {
        if (signal.aborted) return;
        failed = true;
        setView((previous) => (previous.failed ? previous : { ...previous, failed: true }));
      }
      if (active || failed) timer = setTimeout(() => void read(), 2500);
    };
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [bridge, available, active]);
  const displayedCommand = originalCommand ?? command;
  const visible = useTerminalText(
    terminal,
    useMemo(() => ({ command: displayedCommand, output }), [displayedCommand, output]),
  );
  useEffect(() => {
    if (!available || displayedCommand) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const scope = await readScope(signal);
        signal.throwIfAborted();
        const original = await readNativeShellCommand(bridge, scope, undefined, signal);
        if (signal.aborted) return;
        if (original) setOriginalCommand(original);
        setCommandSettled(true);
      } catch {
        if (!signal.aborted) {
          setCommandSettled(true);
          timer = setTimeout(() => void read(), 2500);
        }
      }
    };
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [bridge, available, displayedCommand]);
  const publishTitle = useEffectEvent(onTitleChange);
  useEffect(() => {
    if (displayedCommand) publishTitle(displayedCommand.split(/\r?\n/, 1)[0]!);
  }, [displayedCommand]);
  return (
    <section
      ref={terminal}
      aria-label={uiText('shellDetailShellDetails')}
      className="native-shell-detail"
    >
      <header className="native-shell-heading">
        {status && (
          <span className="native-shell-status" data-status={status} role="status">
            {backgroundExecutionStatusLabel(status)}
          </span>
        )}
      </header>
      <pre className="native-shell-command-text">
        {visible.command ? (
          <code>{visible.command}</code>
        ) : (
          (!available || commandSettled) && uiText('noVerifiableCommandsYet')
        )}
      </pre>
      {(!available || (!busy && view.failed)) && (
        <p className="native-shell-read-error" role="alert">
          {!available
            ? uiText('cannotReadTaskOutputRightNow')
            : uiText('couldNotReadOutputRetryingAutomatically')}
          {view.facts && uiText('lastRetrievedOutputShownBelow')}
        </p>
      )}
      <ScrollArea
        className="native-shell-output-scroll"
        viewportClassName="native-shell-output-viewport"
        viewportProps={{
          role: 'region',
          tabIndex: 0,
          'aria-label': uiText('savedOutput'),
          'aria-busy': busy || undefined,
        }}
      >
        {visible.output?.length ? (
          <pre className="native-shell-output-text">
            {visible.output.map(({ start, text, style }) =>
              style ? (
                <span
                  key={start}
                  style={
                    style.backgroundColor && !style.color
                      ? { ...style, color: `contrast-color(${style.backgroundColor})` }
                      : style
                  }
                >
                  {text}
                </span>
              ) : (
                text
              ),
            )}
          </pre>
        ) : (
          output && <p className="native-shell-empty">{uiText('shellDetailNoSavedOutputYet')}</p>
        )}
      </ScrollArea>
    </section>
  );
}
