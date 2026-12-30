import type { AuthorizationRequest, Extension, Json, ToolDefinition } from '../extensions';
import { type GrantCandidate, grantDigest, grantScopeDigest } from '../permission-grants';
import {
  branchQuery,
  scriptRevision,
  workspaceCommand,
} from '../permissions/shell-workspace-grant';
import { parseShellCommandInput } from '../shell-input';
import type { ShellRiskPreparation } from '../shell-risk-review';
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
  readonly prepareRiskReview?: (
    request: AuthorizationRequest,
  ) => Promise<ShellRiskPreparation | null>;
}): TrustedToolBehavior[] {
  const configurationDigest = grantDigest({
    snapshot: options.snapshot as Json,
    reviewContract: null,
  });
  const result: TrustedToolBehavior[] = [];
  const parentBindings = options.extensions.flatMap((extension) =>
    (extension.tools ?? [])
      .filter((tool) => tool.version === '1' && ['shell.execute', 'shell.launch'].includes(tool.id))
      .map((tool) => ({
        kind: 'tool' as const,
        definitionId: tool.id,
        definitionVersion: tool.version,
      })),
  );
  const shellSnapshot = options.snapshot as {
    host?: unknown;
    qualification?: unknown;
    cwd?: string;
  };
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
      JSON.stringify(parsed.access) !== JSON.stringify(parentParsed.access) ||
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
        ...(parsed.access ? { access: parsed.access } : {}),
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
            async grantOffers(request, mode, describedCommandDigest): Promise<GrantCandidate[]> {
              if (mode === 'auto' || mode === 'full') return [];
              // The attached Mac Tool alone knows the full exact command identity.
              // Do not offer a less specific Job range or a detached range that cannot
              // cover both stages in Request Approval.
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
              const dependencies =
                scoped && shellSnapshot.cwd && typeof input.command === 'string'
                  ? await scriptRevision(shellSnapshot.cwd, input.command, input.workdir)
                  : {};
              if (!dependencies) return [];
              const url = typeof input.command === 'string' && branchQuery(input.command);
              // An exact or task grant must not outlive the stricter workspace proof.
              const verified =
                mode === 'accept_edits' && url && options.commandPrefix
                  ? await options.commandPrefix(request)
                  : undefined;
              if (url && scoped && !verified) return [];
              const candidate = {
                ruleId: 'builtin.shell.command',
                contractId: 'builtin.shell.exact-command',
                scope: {
                  commandDigest,
                  ...dependencies,
                  ...(verified ? { environmentDigest: verified.environmentDigest } : {}),
                },
                bindings: [capability],
                presentation: {
                  label: '本会话内相同命令',
                  details: [
                    `Session: ${request.sessionId}`,
                    // Presentation is bounded; commandDigest retains full input.
                    `Command: ${typeof input.command === 'string' ? (input.command.length > 8000 ? `${input.command.slice(0, 8000)}… [truncated]` : input.command) : '(exact frozen invocation)'}`,
                    `Tool: ${definition.id}@${definition.version}`,
                    'Only the exact command, execution directory, environment, runner/assets, timeout and filesystem/network scope. Current hard limits remain.',
                  ],
                },
              };
              const offers: GrantCandidate[] = [
                { ...candidate, scopeDigest: grantScopeDigest(candidate) },
              ];
              if (url && verified) {
                const workspace = workspaceCommand(capability, url, verified);
                if (workspace) offers.push(workspace);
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
