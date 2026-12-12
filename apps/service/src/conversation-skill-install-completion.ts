import { AgentError, type AgentRuntime, type RunConfiguration } from '@kite-ai/agent';
import type { Extension, Json } from '@kite-ai/agent/extensions';
import {
  builtinSkillInstallToolId,
  builtinSkillRegistrationExtensionId,
} from '@kite-ai/agent/permissions';
import type { RunRecord } from '@kite-ai/agent/storage';

const owner = builtinSkillRegistrationExtensionId;
const requirementId = 'skill.install.request';
const guidanceKey = 'attempt-delegated-install';

function skillInstallerTask(content: string) {
  const [task = ''] = content
    .trim()
    .replace(/^@skill-installer(?:\s+|[，,]\s*|$)/u, '')
    .split('\n\n本条消息引用：', 1);
  return task.trim();
}

/** Recognize plain recommendation requests. Leave other wording to task review. */
export function isSkillRecommendationOnly(content: string) {
  const task = skillInstallerTask(content);
  return (
    /^(?:(?:请|麻烦)\s*)?(?:你\s*)?(?:(?:给|帮)我\s*)?(?:(?:先|只|仅)\s*)?推荐|^(?:please\s+)?(?:can you\s+)?(?:(?:just|only)\s+)?(?:recommend|suggest)\b/iu.test(
      task,
    ) && !/(?:装|添加|导入|加入|加到|启用|\b(?:install|add|import|enable|set up)\b)/iu.test(task)
  );
}

export function hasDelegatedSkillInstallRequirement(run: Readonly<RunRecord>) {
  return run.requirements.some(
    (ref) =>
      ref.extensionId === owner &&
      ref.definitionVersion === '1' &&
      ref.requirementId === requirementId &&
      ref.phase === 'completion' &&
      ref.runId === run.id &&
      ref.sessionId === run.sessionId &&
      ref.originStoreId === run.originStoreId,
  );
}

function delegatesSelectionToInstall(request: Json) {
  if (
    !request ||
    typeof request !== 'object' ||
    Array.isArray(request) ||
    (request.kind !== 'run.start' && request.kind !== 'input.follow_up') ||
    typeof request.content !== 'string'
  )
    return false;
  const task = skillInstallerTask(request.content);
  return (
    /^我(?:想(?:要)?|希望|需要|要)\s*(?:安装|装上?)\s*[^，,。！？；;\n]{0,120}技能[，,。\s]+(?:你\s*)?(?:(?:给|帮)我\s*)?推荐/u.test(
      task,
    ) &&
    !/(?:只|仅|先)(?:(?:给|帮)我)?推荐|(?:不要|不用|不必|暂时?不|先不|别)(?:再|直接)?(?:安装|装)|(?:自己|自行)(?:决定|安装|装)|等我(?:选择|确认|决定)/u.test(
      task,
    )
  );
}

/** A bounded continuation for an original request to choose and install skills. */
export function createConversationSkillInstallCompletion(
  runtime: () => Pick<AgentRuntime, 'getView'>,
) {
  const initialize: NonNullable<RunConfiguration['initializeRequirements']> = async (input) => {
    if (input.session.parentSessionId || !delegatesSelectionToInstall(input.command.request))
      return [];
    const read = await input.forExtension(owner);
    const key = `run/${input.run.id}/${requirementId}`;
    const record = await read.records.create({
      key,
      contentType: requirementId,
      contentVersion: 1,
      value: { originCommandId: input.run.originCommandId },
    });
    return [
      {
        evaluationProvider: 'extension',
        extensionId: owner,
        definitionVersion: '1',
        requirementId,
        recordKey: key,
        revision: record.revision,
        phase: 'completion',
        sessionId: input.run.sessionId,
        runId: input.run.id,
      },
    ];
  };

  const extension: Pick<Extension, 'records' | 'conditions' | 'completionGovernance'> = {
    records: [
      {
        contentType: requirementId,
        contentVersion: 1,
        schema: {
          type: 'object',
          properties: { originCommandId: { type: 'string' } },
          required: ['originCommandId'],
          additionalProperties: false,
        },
      },
    ],
    conditions: {
      async evaluate(refs, phase, context) {
        if (phase !== 'completion' || !context || refs.length !== 1)
          throw new AgentError('skill_install_completion_scope_unavailable');
        const requirement = refs[0]!;
        if (requirement.requirementId !== requirementId)
          throw new AgentError('skill_install_completion_scope_unavailable');
        const read = await context.forRequirement(requirement);
        const record = await read.records.get(requirement.recordKey);
        const value = record?.value;
        if (!record || !value || typeof value !== 'object' || Array.isArray(value))
          throw new AgentError('skill_install_completion_scope_unavailable');
        const view = await runtime().getView(requirement.sessionId);
        const run = view.runs.find(
          (item) =>
            item.id === requirement.runId &&
            item.originStoreId === requirement.originStoreId &&
            item.originCommandId === value.originCommandId,
        );
        if (!run) throw new AgentError('skill_install_completion_scope_unavailable');
        const scoped = view.executions.filter(
          (item) => item.runId === run.id && item.originStoreId === run.originStoreId,
        );
        const attempted = scoped.find(
          (item) =>
            item.kind === 'tool' &&
            item.definitionId === builtinSkillInstallToolId &&
            item.definitionVersion === '1' &&
            ['succeeded', 'failed', 'cancelled'].includes(item.status),
        );
        const base = { requirement, recordRevision: record.revision };
        if (attempted)
          return [{ ...base, outcome: 'satisfied', evidence: { executionId: attempted.id } }];
        if (
          view.messages.some(
            (item) =>
              item.runId === run.id && item.role === 'user' && item.inputKind === 'input.steer',
          )
        )
          return [{ ...base, outcome: 'waived', evidence: { reason: 'later_user_input' } }];
        const sourceId = `${owner}:completion:${run.id}`;
        const guided = scoped.find(({ kind, status, decisionSource }) => {
          if (
            kind !== 'model' ||
            status !== 'succeeded' ||
            !decisionSource ||
            typeof decisionSource !== 'object' ||
            Array.isArray(decisionSource)
          )
            return false;
          return (
            decisionSource.kind === 'model_request' &&
            decisionSource.compressionId === undefined &&
            decisionSource.humanInputInterpretation === undefined &&
            Array.isArray(decisionSource.sourceIds) &&
            decisionSource.sourceIds.includes(sourceId)
          );
        });
        if (guided)
          return [{ ...base, outcome: 'waived', evidence: { guidanceExecutionId: guided.id } }];
        return [
          { ...base, outcome: 'unsatisfied', evidence: { reason: 'installation_not_attempted' } },
        ];
      },
    },
    completionGovernance: {
      async prepare({ runId, evaluations }) {
        if (
          !evaluations.some(
            ({ outcome, requirement }) =>
              outcome === 'unsatisfied' &&
              requirement.extensionId === owner &&
              requirement.requirementId === requirementId &&
              requirement.runId === runId,
          )
        )
          return null;
        return {
          kind: 'continue',
          key: guidanceKey,
          content:
            '继续完成原始用户请求。用户说「我想安装」，已经明确要求这轮安装，并请 Kite 决定选哪些技能。当前还没有安装尝试。现在核实一个合适的独立技能，使用准确的来源调用 install_skill，然后报告实际结果。原候选无法核实时，可以查找其他适合的公开来源。只有无法核实任何合适的来源时才说明具体阻碍。若用户随后调整了要求，遵循用户的新指令。',
        };
      },
    },
  };
  return { extension, initialize };
}
