import { approvalPolicy, type Interaction, readApprovalOptions } from '@kite-ai/client';
import {
  type InteractionAnswer,
  type InteractionSubmission,
  requiresInteractionAttachment,
} from '@kite-ai/ui';
import { Approval, type ApprovalHeaderProps } from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { nativeFileEditBatchApproval } from './native-file-edit-batch-approval';
import { nativeMcpApprovalAction } from './native-mcp-action-label';
import { nativeKnownToolAction } from './native-tool-facts';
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

function windowsApprovalName(app: string) {
  const alias = app.toLowerCase();
  if (alias === 'calculatorapp') return displayText('activity', 'guiCalculator');
  if (['default-browser', 'default browser', 'browser', '默认浏览器', '浏览器'].includes(alias))
    return displayText('activity', 'computerDefaultBrowser');
  return browserNames.get(alias.replace(/\.exe$/, '')) ?? app;
}

const browserNames = new Map([
  ['msedge', 'Microsoft Edge'],
  ['edge', 'Microsoft Edge'],
  ['microsoft edge', 'Microsoft Edge'],
  ['chrome', 'Google Chrome'],
  ['google chrome', 'Google Chrome'],
  ['firefox', 'Mozilla Firefox'],
  ['mozilla firefox', 'Mozilla Firefox'],
  ['brave', 'Brave'],
  ['brave browser', 'Brave'],
  ['vivaldi', 'Vivaldi'],
  ['opera', 'Opera'],
  ['chromium', 'Chromium'],
]);

const browserActions = ['browser.open', 'browser.navigate'];

function browserSiteGrant(
  request: Record<string, unknown> | undefined,
  options: ReturnType<typeof readApprovalOptions>,
) {
  const once = options.find((option) => option.kind === 'once');
  if (
    !once ||
    options.length !== 3 ||
    !Array.isArray(request?.options) ||
    request.definitionVersion !== '1' ||
    !browserActions.includes(String(request.definitionId))
  )
    return;
  const url = object(request.input)?.url;
  if (typeof url !== 'string' || !URL.canParse(url)) return;
  const target = new URL(url);
  if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password) return;
  const grants = new Map<string, string>();
  for (const offer of request.options.map(object)) {
    if (offer?.kind === 'once') continue;
    if (
      offer?.ruleId !== 'builtin.browser.session' ||
      offer.contractId !== 'builtin.browser.session' ||
      !Array.isArray(offer.bindings) ||
      offer.bindings.length !== browserActions.length
    )
      return;
    const bindings = offer.bindings.map(object);
    if (
      !browserActions.every((action) =>
        bindings.some(
          (binding) =>
            binding?.kind === 'tool' &&
            binding.definitionId === action &&
            binding.definitionVersion === '1',
        ),
      )
    )
      return;
    const scope = object(offer.scope);
    if (
      !scope ||
      Object.keys(scope).length !== 1 ||
      (scope.origin !== target.origin && scope.origin !== '*')
    )
      return;
    grants.set(scope.origin, String(offer.optionId));
  }
  const site = grants.get(target.origin);
  const all = grants.get('*');
  if (!site || !all) return;
  return { origin: target.origin, once: once.optionId, site, all };
}

function guiSessionGrant(
  request: Record<string, unknown> | undefined,
  options: ReturnType<typeof readApprovalOptions>,
) {
  if (options.length !== 2 || !Array.isArray(request?.options) || request.definitionVersion !== '1')
    return;
  const offer = request.options.map(object).find((item) => item?.kind === 'scope');
  if (
    offer?.ruleId !== 'builtin.gui.session' ||
    offer.contractId !== 'builtin.gui.session' ||
    !Array.isArray(offer.bindings) ||
    offer.bindings.length !== 1
  )
    return;
  const binding = object(offer.bindings[0]);
  const scope = object(offer.scope);
  const job = request.definitionId === 'shell.command';
  if (job && scope?.tool === 'shell.command') {
    const input = object(request.input);
    if (
      binding?.kind !== 'job' ||
      binding.definitionId !== request.definitionId ||
      binding.definitionVersion !== '1' ||
      typeof scope.commandDigest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(scope.commandDigest) ||
      !input ||
      scope.gui !== input.gui ||
      typeof input.command !== 'string' ||
      !input.command
    )
      return;
    const name = nativeShellApplicationName(input.gui);
    if (!name) return;
    return { optionId: String(offer.optionId), name, browser: false, shellCommand: input.command };
  }
  if (
    !scope ||
    (scope.tool !== 'computer.execute' && scope.tool !== 'browser.execute') ||
    scope.tool !== (job ? 'computer.execute' : request.definitionId) ||
    binding?.kind !== (job ? 'job' : 'tool') ||
    binding.definitionId !== request.definitionId ||
    binding.definitionVersion !== request.definitionVersion
  )
    return;
  const browser = scope.tool === 'browser.execute';
  if (Object.keys(scope).length !== 1) {
    const input = object(request.input);
    const target = object(object(request.policy)?.guiTarget);
    if (
      browser ||
      Object.keys(scope).length !== 3 ||
      typeof scope.app !== 'string' ||
      !scope.app.trim() ||
      /[\p{Cc}\p{Cf}]/u.test(scope.app) ||
      typeof scope.identity !== 'string' ||
      !/^[a-f0-9]{64}$/.test(scope.identity) ||
      (target
        ? job ||
          typeof input?.app !== 'string' ||
          target.requestedApp !== input.app ||
          target.app !== scope.app ||
          target.identity !== scope.identity
        : scope.app !== (job ? input?.gui : input?.app))
    )
      return;
    const name = job ? scope.app : windowsApprovalName(scope.app);
    return {
      optionId: String(offer.optionId),
      name,
      browser: false,
    };
  }
  return {
    optionId: String(offer.optionId),
    browser,
    name: displayText('activity', browser ? 'guiBrowser' : 'guiComputer'),
  };
}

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
const mcpSourceLabels = {
  user: 'approvalSourcePersonal',
  workspace: 'approvalSourceWorkspace',
  managed_plugin: 'fromPlugins',
  programmatic: 'approvalSourceBuiltIn',
} as const;

function mcpConnectionApprovalSummary(
  policy: unknown,
  definitionId: string,
  definitionVersion: string,
  input: Record<string, unknown> | undefined,
): string | undefined {
  const serverId = input?.serverId;
  if (typeof serverId !== 'string' || !serverId) return;
  const builtin = definitionId === 'mcp.connect' || definitionId === 'mcp.source.connection';
  const staticConnection =
    /^[a-f0-9]{64}$/u.test(definitionVersion) &&
    input?.configDigest === definitionVersion &&
    definitionId === `mcp.connection.${serverId}`;
  if (!(builtin && definitionVersion === '1') && !staticConnection) return;
  const pending = [policy];
  while (pending.length) {
    const entry = object(pending.pop());
    if (!entry) continue;
    if (Array.isArray(entry.policies)) pending.push(...entry.policies);
    if (entry.kind === 'approval_after_check_timeout') pending.push(entry.originalRequest);
    const fact = object(entry.mcpConnectionApproval);
    const name = plainApprovalText(fact?.serverName, 200);
    const source = fact?.sourceKind;
    if (
      fact?.serverId === serverId &&
      name &&
      typeof source === 'string' &&
      Object.hasOwn(mcpSourceLabels, source)
    )
      return `${name} · ${displayText('settings', mcpSourceLabels[source as keyof typeof mcpSourceLabels])}`;
  }
  return undefined;
}

function shellOnceLabel(policy: ReturnType<typeof approvalPolicy>) {
  if (policy.macosGui) return displayText('activity', 'allowGraphicalExecutionThisTimeOnly');
  if (policy.nativeWindows) return displayText('activity', 'justThisOnce');
  if (policy.ambiguous) return displayText('activity', 'approveScopeUnconfirmed');
  if (
    policy.access?.network === 'preview' ||
    policy.access?.network === 'localhost' ||
    policy.access?.network === 'public'
  )
    return displayText('activity', 'justThisOnce');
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
function mcpSessionOption(request: Record<string, unknown>, option: Record<string, unknown>) {
  const binding =
    Array.isArray(option.bindings) && option.bindings.length === 1
      ? object(option.bindings[0])
      : undefined;
  const scope = object(option.scope);
  return (
    option.ruleId === 'builtin.mcp.tool' &&
    option.contractId === 'builtin.mcp.session-tool' &&
    binding?.kind === 'tool' &&
    binding.definitionId === request.definitionId &&
    binding.definitionVersion === request.definitionVersion &&
    !!scope &&
    Object.keys(scope).length === 2 &&
    [scope.registration, scope.boundary].every(
      (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v),
    )
  );
}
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
    if (mcpSessionOption(request, option)) {
      descriptions.set(option.optionId, {
        label: displayText('activity', 'allowMcpToolInSession'),
        description: displayText('activity', 'mcpToolSessionScope'),
      });
    } else if (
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
  presentationPhase,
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
  presentationPhase?: 'submitting' | 'unknown' | 'failed';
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
  const offered =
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
  const restore =
    exact &&
    tool === 'builtin.files/files.checkpoint.restore@1' &&
    policy?.reason === 'owner_execution_confirmation' &&
    object(policy.confirmation)?.reason === 'explicit_file_restore';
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
  const guiSession = guiSessionGrant(request, offered);
  const invalidGui =
    !guiSession &&
    Array.isArray(request?.options) &&
    request.options.some(
      (item) =>
        object(item)?.ruleId === 'builtin.gui.session' ||
        object(item)?.contractId === 'builtin.gui.session',
    );
  const browserSite = browserSiteGrant(request, offered);
  const invalidSite =
    !browserSite &&
    Array.isArray(request?.options) &&
    request.options.some(
      (item) =>
        object(item)?.ruleId === 'builtin.browser.session' ||
        object(item)?.contractId === 'builtin.browser.session',
    );
  const options = invalidGui || invalidSite ? [] : offered;
  const application =
    guiSession ??
    (command !== undefined && graphicalRequest && verifiedPolicy.macosGui
      ? { name: guiApplicationName, purpose: applicationPurpose }
      : undefined);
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
  const fileOperation = batch
    ? 'fileEdit'
    : verifiedPolicy.external && fileRead
      ? 'fileRead'
      : verifiedPolicy.external && fileEdit
        ? tool === 'files.write@3'
          ? 'fileWrite'
          : 'fileEdit'
        : undefined;
  const treeOperation =
    worktreeAction === 'exit' && input && Object.keys(input).length === 1
      ? 'exit'
      : worktreeCopy && worktreeTarget !== uiText('targetPathUnverified')
        ? worktreeAction === 'create'
          ? 'create'
          : 'remove'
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
  const mcpConnectionSummary = exact
    ? mcpConnectionApprovalSummary(
        policy,
        interaction.definitionId,
        interaction.definitionVersion,
        input,
      )
    : undefined;
  const allowedOptions = ordinaryMcp
    ? options.filter(
        (o) =>
          mcpSummary &&
          (o.kind === 'once' ||
            (request &&
              Array.isArray(request.options) &&
              request.options.some((raw) => {
                const candidate = object(raw);
                return candidate?.optionId === o.optionId && mcpSessionOption(request, candidate);
              }))),
      )
    : options;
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
  const access = command !== undefined ? verifiedPolicy.access : undefined;
  const accessNote = verifiedPolicy.worktreeTarget
    ? uiText(
        verifiedPolicy.worktreeTarget.action === 'create' ? 'createGitWorktree' : 'allowEditing',
      ) +
      ' ' +
      verifiedPolicy.worktreeTarget.path
    : access
      ? [
          access.network === 'preview'
            ? uiText('shellPreviewOnly')
            : access.network === 'localhost'
              ? uiText('shellLocalConnections')
              : access.network === 'public'
                ? uiText('shellPublicHttps')
                : access.network
                  ? uiText('allowInternetAccess')
                  : undefined,
          ...(access.reads ?? []).map((path) => uiText('allowReading') + ' ' + path),
          ...access.paths.map((path) => uiText('allowEditing') + ' ' + path),
        ]
          .filter(Boolean)
          .join(' · ')
      : undefined;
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
  const target = restore
    ? displayText('recovery', 'restoreApproval')
    : (webTarget ??
      (typeof input?.path === 'string'
        ? input.path
        : typeof policy?.reason === 'string'
          ? policy.reason
          : undefined));
  const summary =
    imagePrompt ??
    (search
      ? (searchQuery ?? (exact ? uiText('couldNotVerifySearch') : unavailableSummary))
      : mcp
        ? (mcpSummary ??
          mcpConnectionSummary ??
          (exact ? (ordinaryMcp ? uiText('toolUnavailable') : '') : unavailableSummary))
        : worktree
          ? treeOperation === 'exit'
            ? uiText('originalWorkspaceConsent')
            : (worktreeTarget ??
              (exact ? uiText('couldNotVerifyWorktreeAction') : unavailableSummary))
          : (target ?? (request ? JSON.stringify(input ?? request) : unavailableSummary)));
  // Existing special file labels represent a verified external action, not just
  // a definition name. Preserve their fail-closed fallback on mismatched scope.
  const knownFallback =
    exact && !['files.read', 'files.write', 'files.edit'].includes(interaction.definitionId)
      ? nativeKnownToolAction(interaction.definitionId)?.[1]
      : undefined;
  const toolLabel = generation
    ? uiText('generateImage')
    : search
      ? uiText('webSearch')
      : mcp
        ? (nativeMcpApprovalAction(
            interaction.definitionId,
            interaction.definitionVersion,
            exact ? input : undefined,
          ) ?? uiText('mcpAction'))
        : shell
          ? 'Shell'
          : worktree
            ? (worktreeCopy?.label ?? uiText('gitWorktree'))
            : webFetch
              ? uiText('readWebPage')
              : fileOperation === 'fileWrite'
                ? uiText('writeFile')
                : fileOperation === 'fileEdit'
                  ? uiText('editFile')
                  : fileOperation === 'fileRead'
                    ? uiText('readFile')
                    : (knownFallback ?? interaction.definitionId);
  const tooltipText =
    search || mcp || generation
      ? (searchQuery ??
        mcpSummary ??
        mcpConnectionSummary ??
        (imagePrompt ? plainApprovalText(input?.prompt, 32000) : undefined))
      : worktree
        ? worktreeTarget
        : shell
          ? command
          : target;
  return (
    <article aria-label={`approval ${interaction.id}`}>
      <Approval
        embedded={embedded}
        header={header}
        application={application}
        guiSession={guiSession}
        browserSite={browserSite}
        nativeWindows={verifiedPolicy.nativeWindows}
        reviewerHandoff={
          !guiSession &&
          command !== undefined &&
          object(interaction.request)?.approvalPresentation === 'reviewer_handoff'
        }
        scopeNote={
          guiSession
            ? undefined
            : generation
              ? uiText('sendTheImageDescriptionToTheCurrent')
              : command !== undefined && verifiedPolicy.nativeWindows
                ? uiText('thisCommandRunsAsTheCurrentWindows')
                : (accessNote ?? (elevated ? shellOnceLabel(verifiedPolicy) : undefined))
        }
        operationKind={
          searchQuery
            ? 'search'
            : webTarget
              ? 'read'
              : mcpSummary
                ? 'mcp'
                : (fileOperation ?? treeOperation)
        }
        terminal={
          command !== undefined && !application && !graphicalRequest
            ? { purpose: applicationPurpose ?? plainApprovalText(input?.description, 512) }
            : undefined
        }
        command={application ? undefined : command}
        summary={batch ? undefined : summary}
        toolLabel={restore ? displayText('content', 'restoreFileCheckpoint') : toolLabel}
        editRows={batch}
        tooltipText={batch || application ? undefined : tooltipText}
        attachment={attachment}
        status={
          (presentationPhase ?? submission?.phase) === 'unknown'
            ? uiText('approvalOutcomeUnknownCheckOriginalSubmission')
            : (presentationPhase ?? submission?.phase) === 'failed'
              ? uiText('approvalSubmissionFailedCheckOriginalSubmission')
              : presentationPhase === 'submitting'
                ? displayText('interaction', 'submittingAnswer')
                : undefined
        }
        options={allowedOptions}
        onceLabel={onceLabel}
        scopePresentation={scopePresentation(request, options, {
          fileEdit,
          shell: command !== undefined,
          webFetch,
          policy: verifiedPolicy,
        })}
        disabled={disabled || !!presentationPhase || !onAnswer}
        onDecide={(decision) => {
          if (
            disabled ||
            presentationPhase ||
            !onAnswer ||
            (decision !== null &&
              ((ordinaryMcp && !mcpSummary) ||
                !allowedOptions.some((option) => option.optionId === decision)))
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
