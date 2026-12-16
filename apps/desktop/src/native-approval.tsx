import { approvalPolicy, type Interaction, readApprovalOptions } from '@kite-ai/client';
import {
  type InteractionAnswer,
  type InteractionSubmission,
  requiresInteractionAttachment,
} from '@kite-ai/ui';
import { Approval, type ApprovalHeaderProps } from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { nativeFileEditBatchApproval } from './native-file-edit-batch-approval';
import {
  type NativeToolExecution,
  type NativeToolMessageFact,
  nativeShellApplicationName,
  nativeShellJobMatches,
} from './tool-messages-bridge';

const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const ordinaryMcpTool = /^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/;

function plainApprovalText(value: unknown, limit: number) {
  if (typeof value !== 'string') return;
  const text = value
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!text) return;
  const points = Array.from(text.slice(0, limit * 2 + 2));
  return points.length > limit ? `${points.slice(0, limit).join('')}…` : text;
}

/** Use the original Shell tool's scoped request facts for optional display text only. */
export function nativeApplicationApprovalPurpose(
  interaction: Interaction,
  executions: readonly NativeToolExecution[],
  inputs: readonly NativeToolMessageFact[],
) {
  if (interaction.definitionId !== 'shell.command' || interaction.definitionVersion !== '1') return;
  const job = executions.find((execution) => execution.id === interaction.executionId);
  if (!job?.parentExecutionId) return;
  const original = inputs.find(
    (fact) =>
      fact.executionId === job.parentExecutionId &&
      fact.definitionId === 'shell.execute' &&
      fact.definitionVersion === '1' &&
      fact.inputSource?.storeId === interaction.originStoreId &&
      fact.inputSource?.sessionId === interaction.sessionId,
  );
  if (
    original?.inputSource &&
    nativeShellJobMatches(job, {
      executionId: original.executionId,
      jobExecutionId: interaction.executionId,
      originStoreId: interaction.originStoreId,
      sessionId: interaction.sessionId,
      runId: original.inputSource.runId,
    })
  )
    return original.shellInput?.guiPurpose;
  return undefined;
}

// Read names only from the original host-authored approval policy (or its checked fallback).
function mcpApprovalSummary(policy: unknown): string | undefined {
  const pending = [policy];
  while (pending.length) {
    const entry = object(pending.pop());
    if (!entry) continue;
    if (Array.isArray(entry.policies)) pending.push(...entry.policies);
    if (entry.kind === 'approval_after_check_timeout') pending.push(entry.originalRequest);
    const names = object(entry.mcpApprovalNames);
    const server = plainApprovalText(names?.serverName, 200);
    const tool = plainApprovalText(names?.toolName, 200);
    if (server && tool) return `${server} · ${tool}`;
  }
  return undefined;
}
function shellOnceLabel(policy: ReturnType<typeof approvalPolicy>) {
  if (policy.macosGui) return displayText('activity', 'allowGraphicalExecutionThisTimeOnly');
  if (policy.nativeWindows) return displayText('activity', 'justThisOnce');
  if (policy.ambiguous) return displayText('activity', 'approveScopeUnconfirmed');
  if (policy.scope?.outside && policy.scope.online)
    return displayText('activity', 'allowNetworkAccessAndWritesOutsideThe');
  if (policy.scope?.outside) return displayText('activity', 'allowWritesOutsideTheWorkspace');
  if (policy.scope?.online) return displayText('activity', 'allowInternetAccess');
  return policy.scope ? displayText('activity', 'allowExecution') : undefined;
}

function canonicalWebOrigin(value: unknown) {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && url.origin === value) return value;
  } catch {}
  return undefined;
}

/** Only change how recognized existing scope options are displayed, never what can be submitted. */
function scopePresentation(
  request: Record<string, unknown> | undefined,
  options: ReturnType<typeof readApprovalOptions>,
  {
    fileEdit,
    shell,
    webFetch,
    policy,
  }: {
    fileEdit: boolean;
    shell: boolean;
    webFetch: boolean;
    policy: ReturnType<typeof approvalPolicy>;
  },
) {
  const descriptions = new Map<
    string,
    {
      label: string;
      description: string;
      title?: string;
      direct?: 'prefix' | 'session';
    }
  >();
  if (!Array.isArray(request?.options) || !options.some((option) => option.kind === 'scope'))
    return descriptions;
  for (const value of request.options) {
    const option = object(value);
    if (option?.kind !== 'scope' || typeof option.optionId !== 'string') continue;
    const scope = object(option.scope);
    if (
      shell &&
      option.ruleId === 'builtin.shell.application' &&
      option.contractId === 'builtin.shell.desktop-application' &&
      typeof scope?.app === 'string'
    ) {
      descriptions.set(option.optionId, {
        label: displayText('activity', 'allowForThisChat'),
        direct: 'session',
        description: displayText('activity', 'controlInThisChat', [
          scope.app,
          options.find((item) => item.optionId === option.optionId)?.presentation.details[0] ||
            displayText('activity', 'allowLaunchViewingClicksTextEntryOpening'),
        ]),
      });
    } else if (
      fileEdit &&
      option.ruleId === 'builtin.files.location' &&
      option.contractId === 'builtin.files.exact-location' &&
      typeof scope?.path === 'string'
    ) {
      descriptions.set(option.optionId, {
        label: displayText('activity', 'allowFutureEdits'),
        description: displayText('activity', 'onlyThisFilePathInThisChat'),
      });
    } else if (
      shell &&
      option.ruleId === 'builtin.shell.command' &&
      option.contractId === 'builtin.shell.session-command' &&
      typeof scope?.commandDigest === 'string'
    ) {
      descriptions.set(option.optionId, {
        label: displayText('activity', 'allowForThisChat'),
        direct: 'session',
        description: displayText('activity', 'onlyIdenticalCommandsEnvironmentsAndPermissionsIn'),
      });
    } else if (
      shell &&
      option.ruleId === 'builtin.shell.command' &&
      option.contractId === 'builtin.shell.persistent-prefix' &&
      typeof scope?.environmentDigest === 'string' &&
      Array.isArray(scope.prefix) &&
      scope.prefix.length === 2 &&
      scope.prefix.every((arg) => typeof arg === 'string' && arg.length > 0)
    ) {
      const prefix = scope.prefix
        .map((arg) => (/^[\p{L}\p{N}_.:/@+-]+$/u.test(arg) ? arg : JSON.stringify(arg)))
        .join(' ');
      descriptions.set(option.optionId, {
        label: displayText('activity', 'allowSimilarCommands'),
        direct: 'prefix',
        description: displayText('activity', 'mayUseDifferentArgumentsInAllChats', [prefix]),
      });
    } else if (
      shell &&
      !policy.nativeWindows &&
      option.ruleId === 'builtin.shell.command' &&
      option.contractId === 'builtin.shell.exact-command' &&
      typeof scope?.commandDigest === 'string'
    ) {
      const networkOnly = !policy.ambiguous && policy.scope?.online && !policy.scope.outside;
      const extra =
        !policy.ambiguous && policy.scope?.outside && policy.scope.online
          ? displayText('activity', 'includesInternetAccessAndWritesOutsideThe')
          : '';
      descriptions.set(option.optionId, {
        label: networkOnly
          ? displayText('activity', 'allowFutureInternetAccessForThisCommand')
          : displayText('activity', 'allowFutureRunsOfThisCommand'),
        description: displayText(
          'activity',
          'approvalOnlyIdenticalCommandsEnvironmentsAndPermissionsIn',
          [extra],
        ),
      });
    } else if (
      webFetch &&
      option.ruleId === 'builtin.web.origin' &&
      option.contractId === 'builtin.web.exact-origin'
    ) {
      const origin = canonicalWebOrigin(scope?.origin);
      if (origin)
        descriptions.set(option.optionId, {
          label: displayText('activity', 'allowFutureVisitsToThisSite'),
          description: displayText('activity', 'accessInThisChatOnly', [origin]),
          title: origin,
        });
    }
  }
  return descriptions;
}

/** Original form; the enclosing InteractionCard owns attachment proof and answer authority. */
export function NativeApproval({
  interaction,
  disabled,
  onAnswer,
  completeContent,
  submission,
  attachment,
  header,
  applicationPurpose,
  embedded = false,
}: {
  embedded?: boolean;
  header?: ApprovalHeaderProps;
  applicationPurpose?: string;
  interaction: Interaction;
  disabled: boolean;
  onAnswer?: (interaction: Interaction, answer: InteractionAnswer) => void | Promise<void>;
  completeContent?: string;
  submission?: InteractionSubmission;
  attachment?: { phase: 'idle' | 'loading' | 'failed' | 'loaded'; retry?: () => void };
}) {
  const uiText = useTranslation('activity');

  let request = object(interaction.request);
  if (requiresInteractionAttachment(interaction)) {
    request = undefined;
    if (completeContent !== undefined) {
      try {
        request = object(JSON.parse(completeContent));
      } catch {}
    }
  }
  const exact =
    request?.definitionId === interaction.definitionId &&
    request?.definitionVersion === interaction.definitionVersion;
  const input = object(request?.input),
    policy = object(request?.policy);
  const hasFileEditBatch = request !== undefined && Object.hasOwn(request, 'fileEditBatch');
  const batch =
    hasFileEditBatch &&
    exact &&
    interaction.definitionId === 'files.edit' &&
    interaction.definitionVersion === '2'
      ? nativeFileEditBatchApproval(request?.fileEditBatch, input)
      : undefined;
  const options =
    exact && (!hasFileEditBatch || batch !== undefined)
      ? readApprovalOptions(request).filter((option) => !batch || option.kind === 'once')
      : [];
  const shell = ['shell.execute', 'shell.launch', 'shell.command'].includes(
    interaction.definitionId,
  );
  const command =
    exact && shell && interaction.definitionVersion === '1' && typeof input?.command === 'string'
      ? input.command
      : undefined;
  const tool = `${interaction.definitionId}@${interaction.definitionVersion}`;
  const fileEdit =
    exact &&
    typeof input?.path === 'string' &&
    (tool === 'files.write@3' || tool === 'files.edit@2');
  const fileRead = exact && typeof input?.path === 'string' && tool === 'files.read@5';
  const guiApplicationName =
    exact && tool === 'shell.command@1' ? nativeShellApplicationName(input?.gui) : undefined;
  const graphicalRequest =
    tool === 'shell.command@1' && (input?.gui === true || guiApplicationName !== undefined);
  const verifiedPolicy = approvalPolicy(
    exact ? policy : undefined,
    fileRead || graphicalRequest || command !== undefined,
  );
  const application =
    command !== undefined && graphicalRequest && verifiedPolicy.macosGui
      ? { name: guiApplicationName, purpose: applicationPurpose }
      : undefined;
  const webFetch = exact && tool === 'web_fetch@1' && verifiedPolicy.network;
  const webTarget = webFetch
    ? typeof input?.url === 'string'
      ? input.url
      : Array.isArray(input?.urls) &&
          input.urls.length > 0 &&
          input.urls.length <= 5 &&
          input.urls.every((url) => typeof url === 'string')
        ? input.urls.join(' · ')
        : undefined
    : undefined;
  const search = interaction.definitionId === 'web.search';
  const generation = exact && tool === 'image.generate@1';
  const imagePrompt =
    generation && input && Object.keys(input).length === 1
      ? plainApprovalText(input.prompt, 1024)
      : undefined;
  const worktree = interaction.definitionId === 'git.worktree';
  const worktreeAction = exact && tool === 'git.worktree@1' ? input?.action : undefined;
  const worktreeCopy =
    worktreeAction === 'create'
      ? { label: uiText('createGitWorktree'), once: uiText('allowCreation') }
      : worktreeAction === 'remove'
        ? { label: uiText('removeGitWorktree'), once: uiText('allowRemoval') }
        : undefined;
  const worktreeTarget = worktreeCopy
    ? typeof input?.path === 'string' && input.path.trim()
      ? input.path
      : worktreeAction === 'create' && input && !Object.hasOwn(input, 'path')
        ? uiText('defaultLocation')
        : uiText('targetPathUnverified')
    : undefined;
  const ordinaryMcp = ordinaryMcpTool.test(interaction.definitionId);
  const mcp =
    interaction.definitionId.startsWith('mcp.') ||
    interaction.definitionId.startsWith('builtin.mcp/');
  const searchQuery =
    exact && tool === 'web.search@1' && input && Object.keys(input).length === 1
      ? plainApprovalText(input.query, 1024)
      : undefined;
  const mcpSummary = exact && ordinaryMcp ? mcpApprovalSummary(policy) : undefined;
  const unavailableSummary =
    attachment?.phase === 'failed'
      ? uiText('couldNotVerifyFullApprovalDetails')
      : attachment?.phase === 'loading'
        ? uiText('verifyingFullApprovalDetails')
        : uiText('fullApprovalDetailsUnavailable');
  const onceLabel =
    worktreeCopy?.once ??
    (imagePrompt ? uiText('allowGeneration') : undefined) ??
    (command !== undefined
      ? shellOnceLabel(verifiedPolicy)
      : webFetch
        ? uiText('allowInternetAccess')
        : searchQuery
          ? uiText('allowSearch')
          : mcpSummary
            ? uiText('allowCall')
            : batch || (verifiedPolicy.external && fileEdit)
              ? uiText('allowEditing')
              : verifiedPolicy.external && fileRead
                ? uiText('allowReading')
                : undefined);
  const elevated =
    command !== undefined &&
    !application &&
    !verifiedPolicy.nativeWindows &&
    (verifiedPolicy.scope?.outside || verifiedPolicy.scope?.online || verifiedPolicy.ambiguous) &&
    (object(interaction.request)?.approvalPresentation === 'reviewer_handoff' ||
      (request &&
        Array.isArray(request.options) &&
        request.options.some((item) =>
          ['builtin.shell.session-command', 'builtin.shell.persistent-prefix'].includes(
            String(object(item)?.contractId),
          ),
        )));
  const summary =
    imagePrompt ??
    (search
      ? (searchQuery ?? (exact ? uiText('couldNotVerifySearch') : unavailableSummary))
      : mcp
        ? (mcpSummary ??
          (exact ? (ordinaryMcp ? uiText('toolUnavailable') : '') : unavailableSummary))
        : worktree
          ? (worktreeTarget ??
            (exact ? uiText('couldNotVerifyWorktreeAction') : unavailableSummary))
          : (webTarget ??
            (request
              ? typeof input?.path === 'string'
                ? input.path
                : typeof policy?.reason === 'string'
                  ? policy.reason
                  : JSON.stringify(input ?? request)
              : unavailableSummary)));
  const toolLabel = generation
    ? uiText('generateImage')
    : search
      ? uiText('webSearch')
      : mcp
        ? ordinaryMcp
          ? uiText('mcpTools')
          : uiText('mcpAction')
        : shell
          ? 'Shell'
          : worktree
            ? (worktreeCopy?.label ?? uiText('gitWorktree'))
            : webFetch
              ? uiText('readWebPage')
              : verifiedPolicy.external && fileEdit
                ? uiText('editFile')
                : verifiedPolicy.external && fileRead
                  ? uiText('readFile')
                  : interaction.definitionId;
  const tooltipText =
    search || mcp || generation
      ? (searchQuery ??
        mcpSummary ??
        (imagePrompt ? plainApprovalText(input?.prompt, 32000) : undefined))
      : worktree
        ? exact && request
          ? JSON.stringify(request, null, 2)
          : undefined
        : shell
          ? command
          : request
            ? JSON.stringify(request, null, 2)
            : summary;
  return (
    <article aria-label={`approval ${interaction.id}`}>
      <Approval
        embedded={embedded}
        header={header}
        application={application}
        nativeWindows={verifiedPolicy.nativeWindows}
        reviewerHandoff={
          command !== undefined &&
          object(interaction.request)?.approvalPresentation === 'reviewer_handoff'
        }
        scopeNote={
          generation
            ? uiText('sendTheImageDescriptionToTheCurrent')
            : command !== undefined && verifiedPolicy.nativeWindows
              ? uiText('thisCommandRunsAsTheCurrentWindows')
              : elevated
                ? shellOnceLabel(verifiedPolicy)
                : undefined
        }
        command={application ? undefined : command}
        summary={batch ? undefined : summary}
        toolLabel={toolLabel}
        editRows={batch}
        tooltipText={batch || application ? undefined : tooltipText}
        attachment={attachment}
        status={
          submission
            ? submission.phase === 'unknown'
              ? uiText('approvalOutcomeUnknownCheckOriginalSubmission')
              : submission.phase === 'failed'
                ? uiText('approvalSubmissionFailedCheckOriginalSubmission')
                : undefined
            : undefined
        }
        options={ordinaryMcp && !mcpSummary ? [] : options}
        onceLabel={onceLabel}
        scopePresentation={scopePresentation(request, options, {
          fileEdit,
          shell: command !== undefined,
          webFetch,
          policy: verifiedPolicy,
        })}
        disabled={disabled || !onAnswer}
        onDecide={(decision) => {
          if (
            disabled ||
            !onAnswer ||
            (decision !== null &&
              ((ordinaryMcp && !mcpSummary) ||
                !options.some((option) => option.optionId === decision)))
          )
            return;
          void onAnswer(
            interaction,
            decision === null
              ? { kind: 'approval', decision: 'deny' }
              : { kind: 'approval', decision: 'approve', optionId: decision },
          );
        }}
      />
    </article>
  );
}
