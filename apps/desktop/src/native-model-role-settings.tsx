import { ModelEffortSelector, type ModelOption, type ThinkingEffort } from '@kite-ai/ui/desktop';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  NativeModelSettingsFacts,
  NativeModelSettingsSubmission,
  NativeProviderSubmission,
  NativeReasoningEffort,
  NativeSettingsRequestPort,
  NativeSettingsSelection,
} from './native-bridge';
import { chatEffortChoices } from './native-model-preference-bridge';
import {
  NativeModelSettingsFeedback,
  type NativeModelSettingsState,
  useNativeModelSettings,
} from './native-model-settings';
import { NativeSettingsHeading } from './native-settings-heading';

type Model = NativeModelSettingsFacts['models'][number];
type Target = { model: string; reasoningEffort?: NativeReasoningEffort };
type FastValue = Target & {
  purposes?: { sessionTitle?: Target; autoApproval?: Target };
};
type Purpose = 'sessionTitle' | 'autoApproval';

const purposeLabels: Record<Purpose, string> = {
  sessionTitle: '会话标题',
  autoApproval: '自动审批',
};
const purposeDescriptions: Record<Purpose, string> = {
  sessionTitle: '覆盖用于会话标题的模型与思考强度；未覆盖时跟随快速模型或默认模型。',
  autoApproval: '覆盖用于默认自动审批的模型与思考强度；未覆盖时跟随快速模型或默认模型。',
};

function target(value: Target | undefined): Target | undefined {
  if (!value) return undefined;
  return {
    model: value.model,
    ...(value.reasoningEffort === undefined ? {} : { reasoningEffort: value.reasoningEffort }),
  };
}
function effortChoices(model: Model | undefined, facts: NativeModelSettingsFacts) {
  return model ? (chatEffortChoices(model, facts) as NativeReasoningEffort[]) : [];
}
function allowedEffort(
  model: Model | undefined,
  facts: NativeModelSettingsFacts,
  effort: NativeReasoningEffort | undefined,
) {
  return effort && model && effortChoices(model, facts).includes(effort) ? effort : undefined;
}

export function NativeModelRoleSettings({ state }: { state: NativeModelSettingsState }) {
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const bindSection = useCallback((node: HTMLElement | null) => {
    setContainer(
      node
        ? (node.closest<HTMLElement>('[role="dialog"]') ??
            node.closest<HTMLElement>('.kite-client') ??
            null)
        : null,
    );
  }, []);
  const { facts, selectableModels, canToggle } = state;
  if (!facts) return null;
  const fast = facts.modelRoles?.fast as FastValue | undefined;
  const findModel = (id: string | undefined) =>
    id === undefined ? undefined : facts.models.find((model) => model.id === id);
  const selectable = (id: string | undefined) =>
    id === undefined || selectableModels.some((model) => model.id === id);
  const modelSelectorOption = (model: Model, name = model.model ?? model.id): ModelOption => ({
    id: model.id,
    provider: model.provider ?? '其他',
    name,
    ...(model.reasoningEffort ? { reasoningEffort: model.reasoningEffort } : {}),
    reasoningEffortChoices: effortChoices(model, facts),
  });
  const modelOptions = (current: string | undefined): ModelOption[] => {
    const options = selectableModels.map((model) => modelSelectorOption(model));
    if (current && !options.some((option) => option.id === current)) {
      const model = findModel(current);
      options.push(
        model
          ? modelSelectorOption(model, `${model.model ?? model.id}（当前不可用）`)
          : {
              id: current,
              provider: '其他',
              name: `${current}（当前不可用）`,
              reasoningEffortChoices: [],
            },
      );
    }
    return options;
  };
  const commit = (value: FastValue | null) => {
    if (!canToggle) return;
    state.write(
      {
        method: 'settings.models.role',
        generation: state.generation,
        observationId: facts.observationId,
        role: 'fast',
        value,
      },
      facts,
    );
  };
  const commitTarget = (base: FastValue, purpose: Purpose, next: Target | undefined) => {
    const purposes = { ...(base.purposes ?? {}) };
    if (next) purposes[purpose] = next;
    else delete purposes[purpose];
    const cleaned = {
      model: base.model,
      ...(base.reasoningEffort === undefined ? {} : { reasoningEffort: base.reasoningEffort }),
      ...(Object.keys(purposes).length ? { purposes } : {}),
    };
    commit(cleaned);
  };
  const changeBaseModel = (modelId: string) => {
    const model = findModel(modelId);
    const effort = allowedEffort(model, facts, fast?.reasoningEffort);
    commit({
      model: modelId,
      ...(effort === undefined ? {} : { reasoningEffort: effort }),
      ...(fast?.purposes && Object.keys(fast.purposes).length
        ? { purposes: structuredClone(fast.purposes) }
        : {}),
    });
  };
  const changeBaseEffort = (effort: ThinkingEffort) => {
    if (!fast) return;
    commit({
      model: fast.model,
      reasoningEffort: effort,
      ...(fast.purposes && Object.keys(fast.purposes).length
        ? { purposes: structuredClone(fast.purposes) }
        : {}),
    });
  };
  const fastOptions = modelOptions(fast?.model);
  const fastModel = fast?.model
    ? fastOptions.find((option) => option.id === fast.model)
    : undefined;
  return (
    <section ref={bindSection} className="settings-card settings-model-role" aria-label="模型角色">
      <div className="settings-row">
        <span>
          <strong>快速模型</strong>
          <small>用于会话标题与默认自动审批；未配置时跟随会话所选默认模型。</small>
        </span>
        <div className="settings-model-role-controls">
          <ModelEffortSelector
            label="快速模型"
            mode="combined"
            side="bottom"
            container={container}
            model={fastModel}
            models={fastOptions}
            reasoningEffort={fast?.reasoningEffort}
            disabled={!canToggle}
            inherit={{
              label: '跟随默认模型',
              selected: !fast,
              onSelect: () => {
                if (fast) commit(null);
              },
            }}
            onModelChange={(_provider, _name, id) => {
              if (id !== undefined) changeBaseModel(id);
            }}
            onReasoningEffortChange={selectable(fast?.model) ? changeBaseEffort : undefined}
          />
        </div>
      </div>
      {(['sessionTitle', 'autoApproval'] as const).map((purpose) => {
        const override = target(fast?.purposes?.[purpose]);
        const overrideOptions = modelOptions(override?.model);
        const overrideModel = override?.model
          ? overrideOptions.find((option) => option.id === override.model)
          : undefined;
        const changeModel = (modelId: string) => {
          if (!fast) return;
          const model = findModel(modelId);
          const effort = allowedEffort(model, facts, override?.reasoningEffort);
          commitTarget(fast, purpose, {
            model: modelId,
            ...(effort === undefined ? {} : { reasoningEffort: effort }),
          });
        };
        const changeEffort = (effort: ThinkingEffort) => {
          if (!fast || !override) return;
          commitTarget(fast, purpose, { model: override.model, reasoningEffort: effort });
        };
        return (
          <div className="settings-row" key={purpose}>
            <span>
              <strong>{purposeLabels[purpose]}</strong>
              <small>{purposeDescriptions[purpose]}</small>
            </span>
            <div className="settings-model-role-controls">
              <ModelEffortSelector
                label={`${purposeLabels[purpose]}模型`}
                mode="combined"
                side="bottom"
                container={container}
                model={overrideModel}
                models={overrideOptions}
                reasoningEffort={override?.reasoningEffort}
                disabled={!canToggle || !fast}
                inherit={{
                  label: fast ? '跟随快速模型' : '跟随默认模型',
                  selected: !override,
                  onSelect: () => {
                    if (fast && override) commitTarget(fast, purpose, undefined);
                  },
                }}
                onModelChange={(_provider, _name, id) => {
                  if (id !== undefined) changeModel(id);
                }}
                onReasoningEffortChange={selectable(override?.model) ? changeEffort : undefined}
              />
            </div>
          </div>
        );
      })}
    </section>
  );
}

export function NativeModelRoleSettingsPage({
  bridge,
  generation,
  selection,
  storeId = selection?.storeId,
  modelSubmissions,
  providerSubmissions,
  onSaved,
  onModelWritingChange,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  selection?: NativeSettingsSelection;
  storeId?: string;
  modelSubmissions: readonly NativeModelSettingsSubmission[];
  providerSubmissions: readonly NativeProviderSubmission[];
  onSaved?: () => void | Promise<void>;
  onModelWritingChange?: (writing: boolean) => void;
}) {
  const providerPending = providerSubmissions.some(
    (submission) =>
      (!storeId || submission.storeId === storeId) &&
      ['submitting', 'unknown'].includes(submission.phase),
  );
  const scope = `${generation}/${storeId}/${selection?.session.id}/${selection?.viewSelection}`;
  const blocked = useRef(providerPending);
  blocked.current = providerPending;
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const acquireWrite = useMemo(() => {
    let held = false;
    return () => {
      if (held || blocked.current || currentScope.current !== scope) return undefined;
      held = true;
      return () => {
        held = false;
      };
    };
  }, [scope]);
  const models = useNativeModelSettings({
    bridge,
    generation,
    selection,
    submissions: modelSubmissions,
    blocked: providerPending,
    hardBlocked: providerPending,
    acquireWrite,
    onSaved,
  });
  useLayoutEffect(() => {
    onModelWritingChange?.(models.writing);
  }, [models.writing, onModelWritingChange]);
  return (
    <section
      className="general-settings"
      aria-label="模型角色设置"
      aria-busy={models.reading || undefined}
    >
      <NativeSettingsHeading title="模型角色" />
      <div>
        <NativeModelRoleSettings state={models} />
        <NativeModelSettingsFeedback state={models} />
      </div>
    </section>
  );
}
