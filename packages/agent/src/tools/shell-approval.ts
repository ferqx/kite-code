import type { AuthorizationRequest, Extension, Json, ToolDefinition } from '../extensions';
import { type GrantCandidate, grantDigest, grantScopeDigest } from '../permission-grants';
import { parseShellCommandInput } from '../shell-input';
import {
  type ShellRiskPreparation,
  shellRiskAnswer,
  shellRiskDecision,
  shellRiskInstructions,
  shellRiskReviewContractDigest,
} from '../shell-risk-review';
import type { ToolBehaviorContext, TrustedToolBehavior } from '../tool-behavior';
import { createWorktreeToolBehavior } from './git-worktree/approval';
import type { GitWorktreeConfiguration } from './git-worktree/protocol';

/** Created alongside the actual Shell definitions, not selected from caller-controlled names. */
export function createShellToolBehaviors(options: {
  readonly extensions: readonly Extension[];
  readonly snapshot: unknown;
  readonly enableReview?: boolean;
  /** Trusted, sealed Run identity used for cold recovery, not policy selection. */
  readonly savedReviewIdentity?: string;
  readonly reviewEquivalence?: boolean;
  readonly commandPrefix?: (
    request: AuthorizationRequest,
  ) => Promise<{ prefix: string[]; environmentDigest: string } | undefined>;
  readonly commandDigest: (
    request: AuthorizationRequest,
  ) => string | undefined | Promise<string | undefined>;
  readonly prepareRiskReview: (
    request: AuthorizationRequest,
  ) => Promise<ShellRiskPreparation | null>;
}): TrustedToolBehavior[] {
  const enableReview = options.enableReview !== false;
  const reviewIdentity = options.savedReviewIdentity ?? shellRiskReviewContractDigest;
  const configurationDigest = grantDigest({
    snapshot: options.snapshot as Json,
    reviewContract: enableReview ? reviewIdentity : null,
  });
  const result: TrustedToolBehavior[] = [];
  // The full snapshot is still the grant, execution and recovery identity.
  // Only the host-owned review projection omits unrelated exposed definitions.
  const reviewSnapshot = options.snapshot as Record<string, Json>;
  const { tools: _unrelatedRoster, ...riskSnapshot } = reviewSnapshot;
  const parentBindings = options.extensions.flatMap((extension) =>
    (extension.tools ?? [])
      .filter((tool) => tool.version === '1' && ['shell.execute', 'shell.launch'].includes(tool.id))
      .map((tool) => ({
        kind: 'tool' as const,
        definitionId: tool.id,
        definitionVersion: tool.version,
      })),
  );
  const shellSnapshot = options.snapshot as { host?: unknown; qualification?: unknown };
  const scoped = !!shellSnapshot.host;
  const attachedMac = scoped && shellSnapshot.qualification === 'macos_launchd_coalition_seatbelt';
  async function prepareParentProof(
    request: AuthorizationRequest,
    context?: ToolBehaviorContext,
  ): Promise<Json | null> {
    // The parent schedules this Job; it did not authorize a full-user process.
    if (
      (options.snapshot as { qualification?: unknown }).qualification ===
      'windows_original_git_bash_current_user_job'
    )
      return null;
    const parent = context?.parent;
    const parentBinding =
      parent &&
      parentBindings.find(
        (binding) =>
          binding.kind === parent.kind &&
          binding.definitionId === parent.definitionId &&
          binding.definitionVersion === parent.definitionVersion,
      );
    const parsed =
      request.kind === 'job' ? parseShellCommandInput(request.input, 'job', scoped) : undefined;
    const parentParsed =
      parentBinding &&
      parent &&
      parseShellCommandInput(
        parent.input,
        parent.definitionId === 'shell.launch' ? 'launch' : 'execute',
        scoped,
      );
    if (
      !parsed ||
      !parentParsed ||
      !parent ||
      parsed.gui ||
      parentParsed.gui ||
      parsed.command !== parentParsed.command ||
      parsed.workdir !== parentParsed.workdir ||
      parsed.executionScope.filesystem !== parentParsed.executionScope.filesystem ||
      parsed.executionScope.network !== parentParsed.executionScope.network
    )
      return null;
    return {
      operationDigest: grantDigest({
        configurationDigest,
        command: parsed.command,
        workdir: parsed.workdir ?? null,
        executionScope: scoped ? parsed.executionScope : null,
      }),
      parentBindings,
      parentExecutionId: parent.executionId,
      parentInputDigest: parent.inputDigest,
      cancelWithParent: parentParsed.cancellation !== 'detached',
    } as unknown as Json;
  }
  for (const extension of options.extensions) {
    for (const [kind, definitions] of [
      ['tool', extension.tools ?? []],
      ['job', extension.jobs ?? []],
    ] as const) {
      for (const definition of definitions) {
        const capability = {
          kind,
          definitionId: definition.id,
          definitionVersion: definition.version,
        };
        if (definition.version !== '1') continue;
        if (
          (kind === 'tool' && ['shell.execute', 'shell.launch'].includes(definition.id)) ||
          (kind === 'job' && definition.id === 'shell.command')
        ) {
          result.push({
            definition,
            capability,
            contractRef: 'builtin.shell.risk-and-command',
            configurationDigest,
            ...(options.reviewEquivalence && enableReview
              ? {
                  reviewEquivalenceBinding: {
                    capability,
                    contractRef: 'builtin.shell.risk-and-command',
                    configurationDigest: grantDigest({
                      version: 1,
                      capability,
                      riskSnapshot,
                      reviewContract: reviewIdentity,
                    }),
                  },
                }
              : {}),
            prepareParentProof,
            ...(kind === 'tool' && attachedMac
              ? {
                  async authorizeChild(request, decision, context, bridge) {
                    if (
                      request.kind !== 'job' ||
                      request.definitionId !== 'shell.command' ||
                      request.definitionVersion !== '1' ||
                      !decision.approval ||
                      decision.check
                    )
                      return null;
                    const parentProof = await prepareParentProof(request, context);
                    if (
                      !parentProof ||
                      typeof parentProof !== 'object' ||
                      Array.isArray(parentProof) ||
                      parentProof.cancelWithParent !== true
                    )
                      return null;
                    return bridge.shell({
                      ...parentProof,
                      childInputDigest: grantDigest(request.input),
                    });
                  },
                }
              : {}),
            ...(enableReview
              ? {
                  autoReview: 'check' as const,
                  grantSatisfiesDefaultCheck: true as const,
                  async prepareReview(request) {
                    const prepared = await options.prepareRiskReview(request);
                    if (!prepared) return null;
                    const commandDigest = await options.commandDigest(request);
                    const prefix = await options.commandPrefix?.(request);
                    const input =
                      request.input &&
                      typeof request.input === 'object' &&
                      !Array.isArray(request.input)
                        ? (Object.fromEntries(
                            Object.entries(request.input)
                              .filter(
                                ([name]) => !['description', 'max_output_tokens'].includes(name),
                              )
                              // The application name belongs to the user-facing approval only.
                              .map(([name, value]) => [
                                name,
                                name === 'gui' && typeof value === 'string' ? true : value,
                              ]),
                          ) as Json)
                        : request.input;
                    return {
                      ...prepared,
                      // A prior policy decision cannot authorize an undispatched
                      // effect when this restored Run now uses a new reviewer.
                      ...(reviewIdentity === shellRiskReviewContractDigest
                        ? {}
                        : {
                            fingerprint: grantDigest({
                              material: prepared.fingerprint,
                              reviewer: shellRiskReviewContractDigest,
                            }),
                          }),
                      material: {
                        purpose: 'shell_risk',
                        operation: {
                          kind: request.kind,
                          definitionId: request.definitionId,
                          definitionVersion: request.definitionVersion,
                          input,
                        },
                        material: prepared.material,
                      },
                      instructions: shellRiskInstructions,
                      evidence: {
                        ...prepared,
                        ...(commandDigest ? { commandDigest } : {}),
                        ...(prefix ? { environmentDigest: prefix.environmentDigest } : {}),
                      } as unknown as Json,
                    };
                  },
                  interpretReview(content) {
                    try {
                      const risk = shellRiskAnswer(JSON.parse(content));
                      return risk
                        ? {
                            answer: shellRiskDecision(risk),
                            evidence: {
                              risk: risk.risk,
                              authorization: risk.authorization,
                              scopeMatch: risk.scopeMatch,
                              ...(risk.uncertainty ? { uncertainty: risk.uncertainty } : {}),
                              contractDigest: shellRiskReviewContractDigest,
                            },
                          }
                        : null;
                    } catch {
                      return null;
                    }
                  },
                }
              : {}),
            async grantOffers(request, mode, describedCommandDigest): Promise<GrantCandidate[]> {
              // The attached Mac Tool alone knows the full exact command identity.
              // Do not offer a less specific Job range or a detached range that cannot
              // cover both stages in Request Approval. Auto is unchanged.
              if (
                attachedMac &&
                mode === 'accept_edits' &&
                (kind === 'job' ||
                  parseShellCommandInput(
                    request.input,
                    definition.id === 'shell.launch' ? 'launch' : 'execute',
                    scoped,
                  )?.cancellation !== 'attached')
              )
                return [];

              const commandDigest =
                describedCommandDigest ?? (await options.commandDigest(request));
              if (!commandDigest) return [];
              const input =
                request.input && typeof request.input === 'object' && !Array.isArray(request.input)
                  ? request.input
                  : {};
              const candidate = {
                ruleId: 'builtin.shell.command',
                contractId:
                  mode === 'auto' ? 'builtin.shell.session-command' : 'builtin.shell.exact-command',
                scope: { commandDigest },
                bindings: [capability],
                presentation:
                  mode === 'auto'
                    ? {
                        label: '本会话内允许此命令',
                        details: [
                          '仅限本会话中相同的命令、执行环境和权限范围。',
                          ...(typeof input.command === 'string'
                            ? [
                                input.command.length > 8000
                                  ? input.command.slice(0, 8000) + '…'
                                  : input.command,
                              ]
                            : []),
                        ],
                      }
                    : {
                        label: '本会话内相同命令',
                        details: [
                          `Session: ${request.sessionId}`,
                          // Presentation is bounded; commandDigest and the review request retain full input.
                          `Command: ${typeof input.command === 'string' ? (input.command.length > 8000 ? `${input.command.slice(0, 8000)}… [truncated]` : input.command) : '(exact frozen invocation)'}`,
                          `Tool: ${definition.id}@${definition.version}`,
                          'Only the exact command, execution directory, environment, runner/assets, timeout and filesystem/network scope. Current hard limits remain.',
                        ],
                      },
              };
              const offers: GrantCandidate[] = [
                { ...candidate, scopeDigest: grantScopeDigest(candidate) },
              ];
              const scope = mode === 'auto' ? await options.commandPrefix?.(request) : undefined;
              if (scope) {
                const persistent = {
                  ruleId: candidate.ruleId,
                  contractId: 'builtin.shell.persistent-prefix',
                  bindings: [capability],
                  scope,
                  presentation: {
                    label: '始终允许以「' + scope.prefix.join(' ') + '」开头的命令',
                    details: ['当前工作区所有会话均可使用，后续参数可能不同。可在权限设置中清除。'],
                  },
                };
                offers.push({ ...persistent, scopeDigest: grantScopeDigest(persistent) });
              }
              return offers;
            },
          });
        } else if (kind === 'tool' && definition.id === 'git.worktree') {
          const snapshot = options.snapshot as {
            assets?: { gitWorktree?: { configuration?: GitWorktreeConfiguration } };
          };
          const configuration = snapshot.assets?.gitWorktree?.configuration;
          if (configuration)
            result.push(
              createWorktreeToolBehavior({
                definition: definition as ToolDefinition,
                configuration,
                configurationDigest,
              }),
            );
        } else if (
          kind === 'tool' &&
          ['shell.read', 'shell.wait', 'shell.stop'].includes(definition.id)
        ) {
          result.push({
            definition,
            capability,
            contractRef: 'builtin.shell.observe',
            configurationDigest,
            autoReview: 'none',
          });
        }
      }
    }
  }
  return result;
}
