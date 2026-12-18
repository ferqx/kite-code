import { createHash } from 'node:crypto';
import type { AgentRuntime } from '@kite-ai/agent';
import type { ToolContext, ToolResult } from '@kite-ai/agent/extensions';
import {
  type createMcpLifecycle,
  type McpSkillSource,
  type RemoteSkill,
  UnconfirmedSkillRead,
} from '@kite-ai/agent/mcp';

type Binding = {
  serverId: string;
  identity: string;
  listingId: string;
  skill: RemoteSkill;
  id: string;
  file?: string;
};
const hash = (...values: string[]) =>
  createHash('sha256').update(JSON.stringify(values)).digest('hex');
const failed = (content: string): ToolResult => ({
  outcome: 'failed',
  content,
  details: { code: content },
});

/** Live Run only. No remote instructions or descriptors in frozen model sources or Tool schemas. */
export function createMcpSkills(
  invoke: ReturnType<typeof createMcpLifecycle>['invokeSkillAction'],
) {
  let sources = new Map<string, McpSkillSource>();
  let owner:
    | {
        runId: string;
        sessionId: string;
        storeId: string;
        subjectId: string;
        runtime: AgentRuntime;
      }
    | undefined;
  const choices = new Map<string, Binding>();
  // Re-listing withdraws removed entries without silently rebinding the same ID to new bytes.
  const pinned = new Map<string, string>();
  let sequence = 0;
  const latest = new Map<string, { order: number; versions: Map<string, string> }>();
  const fingerprint = (binding: Binding) => hash(binding.identity, binding.skill.version);
  function live(binding: Binding) {
    return (
      sources.get(binding.serverId)?.identity === binding.identity &&
      latest.get(binding.serverId)?.versions.get(binding.id) === fingerprint(binding)
    );
  }
  function current(context: ToolContext) {
    if (!owner || context.sessionId !== owner.sessionId || context.runId !== owner.runId)
      throw Error('mcp_skill_scope_invalid');
    context.signal.throwIfAborted();
    return owner;
  }
  async function action(source: McpSkillSource, context: ToolContext, binding?: Binding) {
    const scope = current(context);
    const parentExecutionId = context.executionId;
    await source.assertFresh();
    return invoke(source, { ...scope, parentExecutionId }, binding, async (actionId, input) => {
      context.signal.throwIfAborted();
      const commandId = `skill-${hash(parentExecutionId, source.identity, actionId)}`;
      const command = await scope.runtime.invokeActionFromTool({
        expectedStoreId: scope.storeId,
        subjectId: scope.subjectId,
        sessionId: scope.sessionId,
        parentExecutionId,
        commandId,
        request: {
          kind: 'extension.invoke',
          extensionId: 'builtin.mcp',
          actionId,
          definitionVersion: '1',
          input,
        },
      });
      const receipt = command.receipt;
      const id =
        receipt && typeof receipt === 'object' && !Array.isArray(receipt) && receipt.executionId;
      const child = typeof id === 'string' ? await scope.runtime.getExecution(id) : null;
      if (
        child?.status === 'succeeded' &&
        child.parentExecutionId === parentExecutionId &&
        child.originCommandId === commandId &&
        child.definitionId === `builtin.mcp/${actionId}`
      )
        return child.id;
      return undefined;
    });
  }
  return {
    bind(next: NonNullable<typeof owner>, available: Map<string, McpSkillSource>) {
      if (
        owner &&
        (owner.sessionId !== next.sessionId ||
          owner.runId !== next.runId ||
          owner.storeId !== next.storeId)
      ) {
        choices.clear();
        pinned.clear();
        latest.clear();
      }
      owner = next;
      sources = available;
    },
    async list(context: ToolContext) {
      const scope = current(context);
      const order = ++sequence;
      const candidates = new Map<string, Binding>();
      const entries: {
        id: string;
        name: string;
        description: string;
        version: string;
        source: 'mcp';
        server: string;
        dynamic: boolean;
      }[] = [];
      const unavailable: string[] = [];
      for (const source of sources.values()) {
        context.signal.throwIfAborted();
        try {
          const { result, executionId } = await action(source, context);
          if (!Array.isArray(result)) throw Error('mcp_skill_unavailable');
          current(context);
          if (
            scope.storeId !== owner?.storeId ||
            sources.get(source.serverId)?.identity !== source.identity
          )
            throw Error('mcp_skill_source_changed');
          const versions = new Map<string, string>();
          for (const skill of result) {
            const id = `mcp-skill.${hash(source.serverId, skill.uri)}`;
            const candidate = {
              id,
              listingId: executionId,
              identity: source.identity,
              serverId: source.serverId,
              skill,
            };
            const version = fingerprint(candidate);
            versions.set(id, version);
            if (pinned.has(id) && pinned.get(id) !== version) continue;
            candidates.set(id, candidate);
            entries.push({
              id,
              name: skill.name,
              description: skill.description,
              dynamic: skill.dynamic,
              source: 'mcp',
              server: source.label,
              version: skill.version,
            });
          }
          if ((latest.get(source.serverId)?.order ?? 0) < order) {
            latest.set(source.serverId, { order, versions });
            for (const [id, binding] of choices)
              if (binding.serverId === source.serverId && !live(binding)) choices.delete(id);
          }
        } catch (error) {
          if (error instanceof UnconfirmedSkillRead) throw error;
          context.signal.throwIfAborted();
          unavailable.push(source.label);
        }
      }
      return {
        entries,
        unavailable,
        publish(ids: string[]) {
          current(context);
          const selected = ids.map((id) => candidates.get(id));
          if (
            selected.some(
              (binding) =>
                !binding ||
                !live(binding) ||
                (pinned.has(binding.id) && pinned.get(binding.id) !== fingerprint(binding)),
            )
          )
            return false;
          for (const binding of selected) {
            if (!binding) continue;
            pinned.set(binding.id, fingerprint(binding));
            choices.set(binding.id, binding);
          }
          return true;
        },
      };
    },
    async load(
      id: string,
      context: ToolContext,
      refusal?: (id: string) => Promise<ToolResult | undefined>,
    ): Promise<ToolResult> {
      const binding = choices.get(id);
      if (!binding) return failed('mcp_skill_search_required');
      const source = sources.get(binding.serverId);
      if (!source || binding.identity !== source.identity)
        return failed('mcp_skill_source_changed');
      try {
        const denied = await refusal?.(binding.id);
        if (denied) return denied;
        const { result } = await action(source, context, binding);
        if (
          Array.isArray(result) ||
          !choices.has(id) ||
          sources.get(binding.serverId)?.identity !== source.identity
        )
          return failed('mcp_skill_unavailable');
        const blocked = await refusal?.(binding.id);
        if (blocked) return blocked;
        const resources = result.resources.map((file) => {
          const skillId = `mcp-file.${hash(binding.id, binding.skill.version, file)}`;
          choices.set(skillId, { ...binding, file });
          return { uri: file, skill_id: skillId };
        });
        const content = JSON.stringify({
          source: 'external_mcp_data',
          server: source.label,
          uri: result.uri,
          verified: result.verified,
          ...(resources.length
            ? {
                resources,
                read: 'Use load_skill with the listed skill_id to read a supporting text file.',
              }
            : {}),
          body: result.text,
        });
        return {
          outcome: 'succeeded',
          content,
          details: {
            source: 'mcp',
            serverId: source.serverId,
            skillId: id,
            version: binding.skill.version,
            verified: result.verified,
          },
        };
      } catch (error) {
        if (error instanceof UnconfirmedSkillRead) return error.result;
        return context.signal.aborted
          ? { outcome: 'cancelled', content: 'cancelled_skill_read' }
          : failed('mcp_skill_unavailable');
      }
    },
  };
}
export type McpSkills = ReturnType<typeof createMcpSkills>;
