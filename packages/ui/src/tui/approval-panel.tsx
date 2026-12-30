import {
  approvalPolicy,
  type Interaction,
  mcpApprovalIdentity,
  readApprovalOptions,
} from '@kite-ai/client';
import { Box } from 'ink';
import { terminalText } from './controller';
import OverlayChoiceList from './ink/OverlayChoiceList';
import OverlayFrame, { OverlayShortcutBar } from './ink/OverlayFrame';
import { TuiPanelViewport } from './panel-viewport';
import { TuiText as Text, useInkI18n, useTuiPresentation } from './presentation';

/** Pure UI: Root retains the focused original identity and sole submission listener. */
export function TuiApprovalPanel({
  card,
  choices,
  selected,
  busy = false,
  error,
  rows = 22,
}: {
  card: Interaction;
  choices: readonly string[];
  selected?: number;
  busy?: boolean;
  error?: string;
  rows?: number;
}) {
  const { t } = useTuiPresentation();
  const { t: translate } = useInkI18n();
  const request = card.request;
  const input =
    request &&
    typeof request === 'object' &&
    !Array.isArray(request) &&
    request.input &&
    typeof request.input === 'object' &&
    !Array.isArray(request.input)
      ? request.input
      : undefined;
  const mcp = card.definitionId?.startsWith('mcp.');
  const identity =
    mcp &&
    request &&
    typeof request === 'object' &&
    !Array.isArray(request) &&
    request.definitionId === card.definitionId &&
    request.definitionVersion === card.definitionVersion
      ? mcpApprovalIdentity(request.policy)
      : undefined;
  const display =
    identity && (identity.toolName || identity.serverId === input?.serverId)
      ? [identity.serverName, identity.toolName, identity.actionTarget].filter(Boolean).join(' · ')
      : undefined;
  const offered = readApprovalOptions(request, card);
  const target =
    offered.find((o) => o.access)?.target ??
    (!mcp && input
      ? [input.path, input.paths, input.url, input.urls, input.query, input.app]
          .flatMap((v) => (Array.isArray(v) ? v : [v]))
          .filter((v): v is string => typeof v === 'string')
          .join(' · ')
      : undefined);
  const summary =
    request && typeof request === 'object' && !Array.isArray(request)
      ? [request.command, request.title, request.summary, request.description, input?.command].find(
          (value) => typeof value === 'string',
        )
      : undefined;
  const scope =
    card.definitionVersion === '1' &&
    ['shell.execute', 'shell.command', 'shell.launch'].includes(card.definitionId) &&
    request &&
    typeof request === 'object' &&
    !Array.isArray(request)
      ? approvalPolicy(request.policy, true)
      : undefined;
  const scopeText = scope?.nativeWindows
    ? 'Windows · 可联网、访问工作区外文件'
    : scope?.ambiguous
      ? '请核对执行权限范围'
      : scope?.worktreeTarget
        ? (scope.worktreeTarget.action === 'create' ? '创建 Git 工作树 ' : '允许编辑 ') +
          terminalText(scope.worktreeTarget.path)
        : scope?.access
          ? [
              scope.access.network === 'preview'
                ? '仅在本机提供预览'
                : scope.access.network === 'localhost'
                  ? '仅连接本机服务'
                  : scope.access.network === 'public'
                    ? '公网 HTTPS 代理'
                    : scope.access.network
                      ? '可联网'
                      : undefined,
              ...(scope.access.reads ?? []).map((path) => '读取 ' + terminalText(path)),
              ...scope.access.paths.map((path) => '新建 ' + terminalText(path)),
            ]
              .filter(Boolean)
              .join('、')
          : [scope?.scope?.online && '可联网', scope?.scope?.outside && '可写入工作区外文件']
              .filter(Boolean)
              .join('、');

  const options = choices.map((answer) => {
    const option =
      answer === 'approve'
        ? offered.find((item) => item.kind === 'once')
        : offered.find((item) => answer === `approve ${item.optionId}`);
    return {
      id: answer,
      label: option ? terminalText(option.presentation.label) : translate('approval.deny'),
      description: option
        ? terminalText(option.presentation.details.join('\n'))
        : translate('approval.denyToolDescription'),
    };
  });
  return (
    <OverlayFrame
      compact
      title={translate('approval.title', { tool: translate('approval.genericTool') })}
      footer={
        <OverlayShortcutBar
          shortcuts={[
            { keys: '↑↓', label: translate('common.navigate') },
            { keys: 'Enter', label: translate('common.confirm') },
            { keys: 'Esc', label: translate('common.cancel') },
          ]}
        />
      }
    >
      <OverlayChoiceList
        options={options.map((option) => ({ id: option.id, label: option.label }))}
        selectedId={selected === undefined ? undefined : options[selected]?.id}
        selectionBackground={false}
        compact
      />
      <TuiPanelViewport
        rows={Math.max(2, rows - options.length - 3)}
        identity={`${card.id}:${card.revision}:${selected ?? 'none'}`}
      >
        {typeof card.definitionId === 'string' && (
          <Text dimColor>{terminalText(display ?? card.definitionId)}</Text>
        )}
        {scopeText && <Text>{scopeText}</Text>}
        {target && <Text>{terminalText(target)}</Text>}
        {!mcp && typeof summary === 'string' && <Text>{terminalText(summary)}</Text>}
        {selected !== undefined && options[selected] && (
          <Box flexDirection="column" flexShrink={0}>
            {options[selected].description && <Text>{options[selected].description}</Text>}
          </Box>
        )}
        {selected === undefined && <Text dimColor>{t('none (Enter has no answer)')}</Text>}
        {busy && (
          <Text dimColor>
            {t('Original outcome pending or unknown; check original before another answer')}
          </Text>
        )}
        {error && <Text color="red">{terminalText(error)}</Text>}
      </TuiPanelViewport>
    </OverlayFrame>
  );
}
