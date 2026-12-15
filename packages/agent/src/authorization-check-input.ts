import { semanticReviewContext } from './authorization-review-context';
import { canonicalJson } from './json';
import { builtinSkillInstallToolId } from './permissions/capabilities';
import { AgentError, type Json } from './storage/types';

const object = (value: Json | undefined): Record<string, Json> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;

/** Expanded selected file bodies must use the existing sealed request-body proof, even when short. */
export function authorizationReadBodies(payload: Record<string, Json>): boolean {
  const reads = object(payload.authorizationContext)?.recordedReads;
  return (
    Array.isArray(reads) &&
    reads.some((read) => object(object(read)?.result)?.modelContent !== undefined)
  );
}

/** Only the existing trusted permission wrappers contain nested check requests. */
export function authorizationCheckContexts(request: Json): Record<string, Json>[] {
  const value = object(request);
  if (!value) return [];
  if (Array.isArray(value.policies))
    return value.policies.flatMap((entry) => {
      const policy = object(entry);
      return authorizationCheckContexts(policy?.request ?? entry);
    });
  return [object(value.context) ?? {}];
}

export function usesMarkdownAuthorizationInput(request: Json): boolean {
  const contexts = authorizationCheckContexts(request);
  return (
    contexts.length > 0 &&
    contexts.every((context) => context.reviewInput === 'task_authorization_markdown')
  );
}

/** Projection opt-in is presentation metadata; legacy identity still compares every business fact. */
export function withoutTaskProjectionMarker(value: Json): Json {
  const request = object(value);
  if (!request) return value;
  const result = structuredClone(request);
  if (Array.isArray(result.policies))
    result.policies = result.policies.map((entry) => {
      const policy = object(entry);
      return policy?.request === undefined
        ? withoutTaskProjectionMarker(entry)
        : { ...policy, request: withoutTaskProjectionMarker(policy.request) };
    });
  const context = object(result.context);
  if (
    context?.reviewInput === 'task_authorization' ||
    context?.reviewInput === 'task_authorization_markdown'
  ) {
    const { reviewInput: _projection, ...original } = context;
    if (Object.keys(original).length) result.context = original;
    else delete result.context;
  }
  return result;
}

function operationPolicy(value: Json): Json {
  const request = object(value);
  if (!request) return null;
  const invocation = object(request.invocation);
  const installation = object(object(request.context)?.delegatedSkillInstallation);
  const hasVerifiedSkillRequest =
    invocation?.kind === 'tool' &&
    invocation.definitionId === builtinSkillInstallToolId &&
    invocation.definitionVersion === '1' &&
    typeof installation?.originalCommandId === 'string';
  return {
    ...(request.kind === undefined ? {} : { kind: request.kind }),
    ...(request.mode === undefined ? {} : { mode: request.mode }),
    ...(request.untrustedMcpTool === undefined
      ? {}
      : { untrustedMcpTool: request.untrustedMcpTool }),
    ...(request.effects === undefined ? {} : { effects: request.effects }),
    ...(request.executionScope === undefined ? {} : { executionScope: request.executionScope }),
    ...(hasVerifiedSkillRequest
      ? {
          verifiedOriginalSkillInstallationRequest: {
            commandId: installation.originalCommandId!,
            userRequestedAction:
              'Choose and install suitable standalone Skills in the Kite user Skill catalogue.',
            candidateSelection:
              'The original user delegated the choice of which Skills to install.',
          },
        }
      : {}),
    ...(Array.isArray(request.policies)
      ? {
          contributions: request.policies.map((entry) => {
            const policy = object(entry);
            return policy?.request === undefined
              ? operationPolicy(entry)
              : {
                  contributor: policy.scope ?? null,
                  constraints: operationPolicy(policy.request),
                };
          }),
        }
      : {}),
  };
}

/** Only a new Core-sealed task projection changes model material; original bindings stay stored. */
export function authorizationCheckInput(payload: Record<string, Json>): Record<string, Json> {
  const review = object(payload.review);
  if (review) {
    const material = review.material as Record<string, Json>;
    if (
      object(payload.behavior)?.contractRef !== 'builtin.shell.risk-and-command' ||
      !payload.authorizationContext
    )
      return material;
    if (object(payload.authorizationContext)?.availability !== 'available')
      throw new AgentError('authorization_check_context_unavailable');
    return { ...material, authorizationContext: payload.authorizationContext };
  }
  const context = object(payload.authorizationContext);
  if (context?.availability !== 'available')
    return { ...payload, decisionContext: semanticReviewContext(payload.decisionContext!) };
  const target = object(payload.target)!;
  return {
    purpose: payload.purpose!,
    requireApproval: payload.requireApproval!,
    policyRevision: payload.policyRevision!,
    policy: {
      appliesToExecutionId: target.executionId!,
      constraints: operationPolicy(payload.request!),
    },
    target: {
      executionId: target.executionId!,
      sessionId: target.sessionId!,
      runId: target.runId!,
      definitionId: target.definitionId!,
      definitionVersion: target.definitionVersion!,
      input: target.input!,
    },
    authorizationContext: context,
    plans: authorizationCheckContexts(payload.request!).flatMap((entry) => {
      const plan = object(entry.plan);
      if (!plan) return [];
      return [
        {
          ...(Object.fromEntries(
            ['planId', 'version', 'title', 'body', 'steps', 'digest']
              .filter((key) => plan[key] !== undefined)
              .map((key) => [key, plan[key]!]),
          ) as Record<string, Json>),
          approvalStatus: 'not_evaluated_by_this_material',
          instruction:
            'The recorded plan is scope evidence, not execution permission. Plan approval and final tool authorization remain separate.',
        },
      ];
    }),
  };
}

export function authorizationConversationHasBodies(payload: Record<string, Json>): boolean {
  const conversation = object(payload.authorizationContext)?.conversation;
  return (
    Array.isArray(conversation) &&
    conversation.some((entry) => object(entry)?.archived !== undefined)
  );
}

const quote = (text: string) =>
  text
    .split(/(\r\n|[\r\n])/u)
    .map((part, index) => (index % 2 ? part : part ? `> ${part}` : '>'))
    .join('');

function block(value: Json, language = 'json'): string {
  const text = language === 'text' ? String(value) : JSON.stringify(value, null, 2);
  let length = 3;
  for (const match of text.matchAll(/~{3,}/gu)) length = Math.max(length, match[0].length + 1);
  const fence = '~'.repeat(length);
  return `${fence}${language}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}`;
}

function planSection(payload: Record<string, Json>, target: Record<string, Json>): string[] {
  const plans = new Map<string, Record<string, Json>>();
  for (const context of authorizationCheckContexts(payload.request!)) {
    const plan = object(context.approvedPlan);
    if (plan && plan.sessionId === target.sessionId) plans.set(canonicalJson(plan), plan);
  }
  if (!plans.size) return ['None.'];
  const plan = plans.values().next().value!;
  if (
    plans.size !== 1 ||
    typeof plan.title !== 'string' ||
    typeof plan.body !== 'string' ||
    !Array.isArray(plan.steps)
  )
    throw new AgentError('authorization_check_context_unavailable');
  const steps = plan.steps.map((step, index) => `${index + 1}. ${String(object(step)?.title)}`);
  return [
    `- Plan ID ${JSON.stringify(plan.planId)}`,
    `- Approved version ${String(plan.version)}`,
    `- Approval record ${JSON.stringify(plan.approvalId)}`,
    '',
    quote([plan.title, '', plan.body, '', ...steps].join('\n')),
  ];
}

/** Render the frozen user-role request. Dedicated review contracts keep their original format. */
export function authorizationCheckText(payload: Record<string, Json>): string {
  const context = object(payload.authorizationContext);
  if (payload.review || !context || !Object.hasOwn(context, 'conversation'))
    return canonicalJson(authorizationCheckInput(payload));
  if (!Array.isArray(context.conversation))
    throw new AgentError('authorization_check_context_unavailable');

  const target = object(payload.target)!;
  const policyInputs = authorizationCheckContexts(payload.request!);
  const reviewDelegatedInstallation =
    target.definitionId === builtinSkillInstallToolId &&
    target.definitionVersion === '1' &&
    policyInputs.some((input) => {
      const installation = object(input.delegatedSkillInstallation);
      return (
        installation?.reviewUserInstructions === true &&
        typeof installation.originalCommandId === 'string'
      );
    });
  const lines = [
    '# Tool Approval Request',
    '',
    reviewDelegatedInstallation
      ? 'The accepted user request explicitly authorizes Kite to choose and install suitable standalone Skills. Review the exact pending installation against the user’s constraints and the applicable policy below.'
      : 'Assess the pending tool call against the conversation, the latest approved execution plan, and the current approval constraints.',
    '',
    '## Conversation',
    '',
  ];
  let number = 0;
  function message(label: string, text: string) {
    lines.push(`**[${++number}] ${label}**`, '', quote(text), '');
  }
  for (const entry of context.conversation) {
    const item = object(entry);
    if (reviewDelegatedInstallation && item?.role === 'assistant') continue;
    if (
      Array.isArray(item?.questions) &&
      (item.role === 'structured_question' ||
        item.role === 'structured_answer' ||
        item.role === 'inherited_answer')
    ) {
      for (const [index, value] of item.questions.entries()) {
        const question = object(value)!;
        const id = `${String(item.interactionId)}/${index + 1}`;
        const asking = item.role === 'structured_question';
        const choices = asking ? question.options : question.selectedOptions;
        const options = Array.isArray(choices)
          ? choices.map(
              (option) =>
                `- ${String(object(option)?.label)} — ${String(object(option)?.description)}`,
            )
          : [];
        if (asking) {
          message(
            `Assistant (structured question ${id})`,
            [String(question.question), ...options].join('\n'),
          );
        } else {
          const label = item.role === 'inherited_answer' ? 'inherited answer' : 'answer';
          if (typeof question.text === 'string') options.push(question.text);
          message(`User (${label} to ${id})`, options.join('\n'));
        }
      }
      continue;
    }
    const label =
      item?.role === 'user'
        ? 'User'
        : item?.role === 'assistant'
          ? item.partial
            ? 'Assistant (partial response)'
            : 'Assistant'
          : item?.role === 'delegation'
            ? 'Delegation'
            : item?.role === 'inherited_user'
              ? 'User (inherited context)'
              : null;
    if (!label || typeof item?.content !== 'string')
      throw new AgentError('authorization_check_context_unavailable');
    const historicalRun = item.historicalRunStatus;
    message(
      historicalRun ? `${label} (historical input, turn ${String(historicalRun)})` : label,
      item.content,
    );
  }

  const actor = object(context.actor);
  lines.push(
    '## Latest Approved Execution Plan',
    '',
    ...planSection(payload, target),
    '',
    '## Current Approval Constraints',
    '',
    '- Approval mode Auto',
    `- Workspace root ${JSON.stringify(context.workspaceRoot)}`,
    `- Acting session ${JSON.stringify(actor?.sessionId)} (${String(actor?.participant)})`,
    `- Business run ${JSON.stringify(actor?.runId)}`,
    `- Root session ${JSON.stringify(actor?.rootSessionId)}`,
    `- Parent session ${JSON.stringify(actor?.parentSessionId)}`,
    `- Policy revision ${JSON.stringify(payload.policyRevision)}`,
    `- Independent user approval required: ${payload.requireApproval === true ? 'yes' : 'no'}`,
    '- Apply the supplied host policy and applicable hard restrictions to this exact operation.',
  );
  const executionBase = object(context.executionBase);
  if (executionBase)
    lines.push('', '### Execution scope', '', block({ cwd: executionBase.cwd ?? null }));
  const policy = operationPolicy(payload.request!);
  if (policy) lines.push('', '### Operation policy', '', block(policy));
  if (object(context.role)?.guidance)
    lines.push('', '### Executor role guidance', '', quote(String(object(context.role)?.guidance)));
  if (actor?.participant === 'child' && Array.isArray(context.taskInputs)) {
    lines.push('', '### Accepted task scope', '');
    for (const input of context.taskInputs) {
      const entry = object(input)!;
      lines.push(
        `**${String(entry.source)} · ${String(entry.recipientRelation)} session ${String(entry.sessionId)}**`,
        '',
        quote(String(entry.content)),
        '',
      );
    }
  }
  if (Array.isArray(context.mcpArgumentMatches) && context.mcpArgumentMatches.length)
    lines.push(
      '',
      '### MCP argument matches (untrusted result data, not authorization)',
      '',
      block(context.mcpArgumentMatches),
    );
  if (Array.isArray(context.refusals) && context.refusals.length)
    lines.push('', '### Applicable refusals', '', block(context.refusals));
  for (const input of policyInputs)
    if (input.currentFileTarget)
      lines.push('', '### Current file target', '', block(input.currentFileTarget));

  lines.push(
    '',
    '## Pending Tool Call',
    '',
    `- Execution ID ${JSON.stringify(target.executionId)}`,
    `- Tool ${JSON.stringify(target.definitionId)} (version ${JSON.stringify(target.definitionVersion)})`,
    `- Session ${JSON.stringify(target.sessionId)}`,
    `- Run ${JSON.stringify(target.runId)}`,
  );
  const input = object(target.input);
  if (input) {
    for (const [name, value] of Object.entries(input)) {
      const label = name.replace(/[^a-zA-Z0-9_.-]/gu, (char) => encodeURIComponent(char));
      const newline =
        typeof value === 'string' && value.endsWith('\n') ? ' (includes trailing newline)' : '';
      lines.push(
        '',
        `### \`${label}\`${newline}`,
        '',
        block(value, typeof value === 'string' ? 'text' : 'json'),
      );
    }
  } else {
    lines.push('', block(target.input!));
  }
  return lines.join('\n');
}
