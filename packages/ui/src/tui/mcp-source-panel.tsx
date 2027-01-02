import { useInput } from 'ink';
import { useEffect, useState } from 'react';
import { type TuiController, terminalText } from './controller';
import TuiOverlayFrame, { OverlayShortcutBar } from './ink/OverlayFrame';
import { OverlayListRow, OverlaySection } from './ink/OverlayPrimitives';
import { TuiMcpAuthPanel } from './mcp-auth-panel';
import { TuiText as Text, useInkI18n, useTuiPresentation } from './presentation';

/** Host supplies a complete snapshot; Ink renders only a finite local page. */
export function TuiMcpSourcePanel({ controller }: { controller: TuiController }) {
  const { t: originalLabel } = useInkI18n();
  const { t, testDiagnostics } = useTuiPresentation(),
    state = controller.state,
    facts = state.mcpSource?.facts;
  const [index, setIndex] = useState(0),
    [page, setPage] = useState(0),
    [detail, setDetail] = useState<string>();
  const rows = facts?.items ?? [],
    server = rows.find((row) => row.id === detail);
  type Choice =
    | { kind: 'server'; id: string }
    | {
        kind: 'auth' | 'authHistory' | 'refresh' | 'next' | 'previous' | 'back' | 'main';
      };
  const actions: Choice[] = [
    ...(server
      ? []
      : rows
          .slice(page * 25, (page + 1) * 25)
          .map((row) => ({ kind: 'server' as const, id: row.id }))),
    ...(controller.hasMcpAuth && server?.transport === 'http' ? [{ kind: 'auth' as const }] : []),
    ...(!server && controller.hasMcpAuth ? [{ kind: 'authHistory' as const }] : []),
    ...(!server && page > 0 ? [{ kind: 'previous' as const }] : []),
    ...(!server && (page + 1) * 25 < rows.length ? [{ kind: 'next' as const }] : []),
    { kind: 'refresh' },
    { kind: server ? 'back' : 'main' },
    ...(server ? [{ kind: 'main' as const }] : []),
  ];
  // biome-ignore lint/correctness/useExhaustiveDependencies: Changed observations invalidate local navigation and confirmation.
  useEffect(() => {
    setIndex(0);
    setPage(0);
    setDetail(undefined);
  }, [facts]);
  useInput((input, key) => {
    if (state.mcpAuthOpen) return;
    if (key.ctrl && input === 'c') {
      controller.closePanel();
      return;
    }
    if (key.ctrl || key.meta) return;
    if (key.escape) {
      if (detail) {
        setDetail(undefined);
        setIndex(0);
      } else controller.closeMcpSources();
      return;
    }
    if (key.upArrow) setIndex((i) => Math.max(0, i - 1));
    else if (key.downArrow) setIndex((i) => Math.min(actions.length - 1, i + 1));
    else if (key.return) {
      const choice = actions[index];
      if (!choice) return;
      if (choice.kind === 'auth') void controller.openMcpAuth(server?.id);
      else if (choice.kind === 'authHistory') void controller.openMcpAuth();
      else if (choice.kind === 'server') {
        setDetail(choice.id);
        setIndex(0);
      } else if (choice.kind === 'refresh') void controller.openMcpSources();
      else if (choice.kind === 'next' || choice.kind === 'previous') {
        setPage((p) => p + (choice.kind === 'next' ? 1 : -1));
        setIndex(0);
      } else if (choice.kind === 'back') {
        setDetail(undefined);
        setIndex(0);
      } else if (choice.kind === 'main') controller.closePanel();
    }
  });
  const label = (choice: Choice) => {
    if (choice.kind === 'server') {
      const row = rows.find((r) => r.id === choice.id);
      return row
        ? `${testDiagnostics ? `${terminalText(row.id)} · ` : ''}${terminalText(row.name)}`
        : '';
    }
    return t(
      (
        {
          auth: 'Authentication',
          authHistory: 'Original authentication requests',
          refresh: 'Refresh project sources',
          next: 'Next project sources',
          previous: 'Previous project sources',
          back: 'Back',
          main: 'Return to pending requests',
        } as const
      )[choice.kind],
    );
  };
  const offset = Math.max(0, Math.min(index - 2, actions.length - 5));
  if (state.mcpAuthOpen) return <TuiMcpAuthPanel controller={controller} />;
  return (
    <TuiOverlayFrame
      title={
        <>
          {t('Project sources')}{' '}
          {testDiagnostics && terminalText(state.snapshot?.view.session.workspaceId ?? '')}
        </>
      }
      meta={`${index + 1} / ${actions.length}`}
      footer={
        <OverlayShortcutBar
          shortcuts={[
            { keys: '↑↓', label: originalLabel('common.select') },
            { keys: 'Enter', label: originalLabel('common.confirm') },
            { keys: 'Esc', label: originalLabel('common.back') },
          ]}
        />
      }
    >
      <Text>
        {t(
          state.mcpSource?.read === 'ready'
            ? 'Source list ready'
            : state.mcpSource?.read === 'reading'
              ? 'Reading project sources'
              : 'Source list unavailable',
        )}
      </Text>
      {!rows.length && <Text>{t('No project sources in this observation')}</Text>}
      {server && (
        <>
          <Text>
            {t('Server:')} {testDiagnostics && <>{terminalText(server.id)} · </>}
            {terminalText(server.name)}
          </Text>
          <Text>
            {t('Source:')} {terminalText(server.source.kind)} ·{' '}
            {server.transport ?? t('unavailable')}
          </Text>
          <Text>
            {t(server.admitted ? 'admitted' : 'not admitted')} ·{' '}
            {t(server.enabled ? 'enabled' : 'disabled')}
          </Text>
          {server.reason && <Text>{terminalText(server.reason)}</Text>}
        </>
      )}
      <OverlaySection>{t('Actions')}</OverlaySection>
      {actions.slice(offset, offset + 5).map((choice, i) => (
        <OverlayListRow
          key={'id' in choice ? `${choice.kind}:${choice.id}` : `${choice.kind}:${offset + i}`}
          selected={index === offset + i}
          primary={label(choice)}
          content={testDiagnostics ? <Text>{label(choice)}</Text> : undefined}
        />
      ))}
      <Text>{t('↑/↓ choose · Enter select · Esc back')}</Text>
      {state.error && (
        <Text color="red">
          {t('Error:')} {terminalText(state.error)}
        </Text>
      )}
    </TuiOverlayFrame>
  );
}
