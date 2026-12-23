import { Box, useInput } from 'ink';
import { useEffect, useState } from 'react';
import { type TuiController, terminalText } from './controller';
import TuiOverlayFrame, { OverlayShortcutBar, OverlayStatusColumn } from './ink/OverlayFrame';
import { OverlayListRow, OverlaySection } from './ink/OverlayPrimitives';
import { useInkWindowSize } from './ink/window-size';
import { TuiPanelViewport } from './panel-viewport';
import type { TuiPermissionSnapshot } from './permissions';
import { TuiText as Text, useInkI18n, useTuiPresentation } from './presentation';

const modes = ['accept_edits', 'auto', 'full'] as const;
const modeLabels = {
  accept_edits: '请求批准',
  auto: '自动执行',
  full: '完全访问',
} as const;
type Choice =
  | { kind: 'mode'; mode: (typeof modes)[number]; makeDefault: boolean }
  | { kind: 'trust'; trusted: boolean }
  | { kind: 'clear' };
export function TuiPermissionPanel({ controller }: { controller: TuiController }) {
  const { t: originalLabel, language: inkLanguage } = useInkI18n();
  const { t, testDiagnostics } = useTuiPresentation();
  const rows = useInkWindowSize().rows;
  const compact = rows < 32;
  const state = controller.state,
    observed = state.permissions;
  const [index, setIndex] = useState(0),
    [makeDefault, setDefault] = useState(false),
    [pending, setPending] = useState<{ choice: Choice; observed: TuiPermissionSnapshot }>();
  const observedMode = observed?.mode.mode;
  useEffect(() => {
    if (observedMode) setIndex(Math.max(0, modes.indexOf(observedMode)));
  }, [observedMode]);
  useEffect(() => {
    if (
      pending &&
      (!observed ||
        JSON.stringify(pending.observed.mode) !== JSON.stringify(observed.mode) ||
        JSON.stringify(pending.observed.trust) !== JSON.stringify(observed.trust) ||
        pending.observed.grants.revision !== observed.grants.revision)
    )
      setPending(undefined);
  }, [observed, pending]);
  const descriptions = {
    accept_edits: t(
      'Workspace files are allowed. External file access and internet use require approval.',
    ),
    auto: t(
      'Verified workspace file operations run directly. External changes require your approval.',
    ),
    full: t('Access files and the network freely; extremely dangerous operations remain denied.'),
  };
  useInput((input, key) => {
    if (key.ctrl) return;
    if (key.escape) {
      if (pending) setPending(undefined);
      else controller.closePanel();
      return;
    }
    if (input === 'r') {
      setPending(undefined);
      void controller.openPermissions();
      return;
    }
    if (input === 'k') {
      void controller.lookupPermission();
      return;
    }
    if (!observed) return;
    if (pending) {
      if (key.return) {
        void controller.choosePermission(pending.choice, pending.observed);
        setPending(undefined);
      }
      return;
    }
    if (key.upArrow) setIndex((i) => (i + modes.length - 1) % modes.length);
    else if (key.downArrow) setIndex((i) => (i + 1) % modes.length);
    else if (input === 'd') setDefault((v) => !v);
    else if (input === 't' || input === 'u')
      setPending({ choice: { kind: 'trust', trusted: input === 't' }, observed });
    else if (input === 'c') setPending({ choice: { kind: 'clear' }, observed });
    else if (key.return)
      setPending({ choice: { kind: 'mode', mode: modes[index]!, makeDefault }, observed });
  });
  return (
    <TuiOverlayFrame
      compact={compact}
      title={
        <>
          {t('Permissions · original Session')}{' '}
          {testDiagnostics && terminalText(state.sessionId ?? t('unavailable'))}
        </>
      }
      meta={`${index + 1} / ${modes.length}`}
      footer={
        <OverlayShortcutBar
          shortcuts={[
            { keys: '↑↓', label: originalLabel('common.select') },
            { keys: 'Enter', label: originalLabel('common.confirm') },
            { keys: 'C', label: t('Review grant removal') },
            { keys: 'R', label: t('Refresh') },
            { keys: 'Esc', label: originalLabel('common.close') },
          ]}
        />
      }
    >
      {!observed ? (
        <Text>{t('Reading actual permission controls')}</Text>
      ) : (
        <>
          <Text>
            {t('Mode')} {modeLabels[observed.mode.mode]}{' '}
            {testDiagnostics && `(${observed.mode.mode})`}{' '}
            {testDiagnostics && (
              <>
                {t('revision')} {observed.mode.revision} {t('· scope')}{' '}
                {terminalText(observed.mode.scopeSessionId)}{' '}
              </>
            )}
            {t('· default')} {modeLabels[observed.mode.defaultMode]}{' '}
            {testDiagnostics && `(${observed.mode.defaultMode})`}{' '}
            {testDiagnostics && (
              <>
                {t('revision')} {observed.mode.defaultRevision}
              </>
            )}
          </Text>
          {modes.map((mode, i) => (
            <OverlayListRow
              key={mode}
              selected={i === index}
              primary={modeLabels[mode]}
              secondary={!compact || i === index ? descriptions[mode] : undefined}
              trailing={
                <OverlayStatusColumn
                  active={mode === observed.mode.mode}
                  label={inkLanguage === 'zh-CN' ? '当前' : 'Current'}
                />
              }
            />
          ))}
          <Text>
            {t('Future Session default:')} {makeDefault ? t('yes') : t('no')}{' '}
            {t('· D toggle · Enter review mode choice')}
          </Text>
          <Text>
            {t('Saved Session grants:')} {observed.grants.items.length}{' '}
            {testDiagnostics && (
              <>
                {t('· revision')} {observed.grants.revision} {t('· frozen upper')}{' '}
                {observed.grants.upperSeq}
              </>
            )}
          </Text>
          {pending && (
            <Text color="yellow">
              {t('Confirm original')}{' '}
              {pending.choice.kind === 'clear'
                ? t(
                    'Clear this session’s grants and all command prefixes shared across this workspace',
                  )
                : testDiagnostics
                  ? terminalText(JSON.stringify(pending.choice))
                  : pending.choice.kind === 'mode'
                    ? `${modeLabels[pending.choice.mode]} · ${t('Future Session default:')} ${t(pending.choice.makeDefault ? 'yes' : 'no')}`
                    : t(pending.choice.trusted ? 'Trust' : 'Untrust')}{' '}
              {t('· Enter explicitly submits · Esc leaves unchanged')}
            </Text>
          )}
          <TuiPanelViewport
            rows={Math.max(
              2,
              rows - (compact ? 12 : 18) - (pending ? 1 : 0) - (state.permissionOutcome ? 1 : 0),
            )}
            identity={`${state.sessionId}:${observed.mode.revision}:${observed.trust.revision}:${observed.grants.revision}`}
          >
            {compact ? (
              <Text bold>{t('Workspace trust')}</Text>
            ) : (
              <OverlaySection>{t('Workspace trust')}</OverlaySection>
            )}
            <Text>
              {t('Workspace')} {testDiagnostics && terminalText(observed.trust.workspaceId)}
              {':'} {observed.trust.status}
              {testDiagnostics && (
                <>
                  {t(', revision')} {observed.trust.revision}
                </>
              )}
            </Text>
            <Text>
              {t('Identity')} {observed.trust.canonicalIdentity}{' '}
              {testDiagnostics && !compact && (
                <>
                  {t('· read scope')} {observed.trust.externalReadScopeDigest}
                </>
              )}
            </Text>
            {observed.trust.readScopes.map((scope, i) => (
              <Text key={i}>
                {terminalText(scope.kind)}
                {':'} {terminalText(scope.description)}
              </Text>
            ))}
            <Text>
              {t('T review trust / U review untrust · trust does not approve every Tool')}
            </Text>
            {observed.grants.items.map(({ grant }) => (
              <Box key={grant.id} flexDirection="column">
                <Text>{terminalText(grant.presentation.label)}</Text>
                {grant.presentation.details.map((detail, index) => (
                  <Text key={index}>{terminalText(detail)}</Text>
                ))}
                <Text>
                  {terminalText(
                    grant.bindings
                      .map(
                        (binding) =>
                          `${binding.kind} ${binding.definitionId}@${binding.definitionVersion}`,
                      )
                      .join(' · '),
                  )}
                </Text>
                <Text dimColor>
                  {terminalText(
                    `Session ${grant.sessionId} · ${grant.ruleId} · ${JSON.stringify(grant.scope)} · Interaction ${grant.interactionId} · Execution ${grant.executionId}`,
                  )}
                </Text>
                {testDiagnostics && !compact && <Text>{terminalText(JSON.stringify(grant))}</Text>}
              </Box>
            ))}
            <Text>
              {t(
                'C clear session grants and shared workspace prefixes · R refresh · K original outcome lookup · Esc close',
              )}
            </Text>
          </TuiPanelViewport>
        </>
      )}
      {!pending && state.permissionOutcome && (
        <Text>
          {t('Original permission')}{' '}
          {testDiagnostics && terminalText(state.permissionOutcome.intent.request.commandId)}{' '}
          {state.permissionOutcome.intent.kind}
          {':'} {state.permissionOutcome.status} {t('(control saved is not dispatch success)')}
        </Text>
      )}
    </TuiOverlayFrame>
  );
}
