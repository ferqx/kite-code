import { useState } from 'react';
import type { NativeProviderOperation } from './native-bridge';
import { chatEffortLevels } from './native-model-preference-bridge';
import type { NativeModelSettingsState } from './native-model-settings';

type Change = NonNullable<NativeProviderOperation['modelChanges']>[number];
type Choices = NativeProviderOperation['effortChoices'];

export function useConnectionDraft() {
  const [changes, setChanges] = useState<Change[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const [effort, setEffort] = useState<Choices>();

  const [adding, setAdding] = useState(false);
  const [epoch, setEpoch] = useState(0);
  function reset() {
    setChanges([]);
    setRemoved([]);
    setEffort(undefined);
    setAdding(false);
    setEpoch((n) => n + 1);
  }
  function update(modelId: string, apply: (patch: Change) => void) {
    setChanges((previous) => {
      const patch = { ...previous.find((p) => p.modelId === modelId), modelId };
      apply(patch);
      const rest = previous.filter((p) => p.modelId !== modelId);
      return patch.enabled === undefined &&
        patch.contextWindowTokens === undefined &&
        patch.newName === undefined &&
        patch.alias === undefined
        ? rest
        : [...rest, patch];
    });
  }
  function rename(modelId: string, alias: string | undefined, original: string | undefined) {
    update(modelId, (patch) => {
      if (alias === original) delete patch.alias;
      else patch.alias = alias ?? null;
    });
  }
  function project(
    source: NativeModelSettingsState,
    connectionId: string,
    enabled: boolean,
  ): NativeModelSettingsState {
    const facts = source.facts;
    const canToggle = enabled && source.canToggle;
    return {
      ...source,
      canToggle,
      facts: facts && {
        ...facts,
        models: facts.models.map((model) => {
          const patch = changes.find((c) => c.modelId === model.id);
          if (!patch) return model;
          return {
            ...model,
            alias: patch.alias === undefined ? model.alias : (patch.alias ?? undefined),
            enabled: patch.enabled ?? model.enabled,
            contextWindowTokens:
              patch.contextWindowTokens === undefined
                ? model.contextWindowTokens
                : (patch.contextWindowTokens ?? model.contextWindowDefaultTokens),
          };
        }),
        providerEfforts: facts.providerEfforts?.map((p) =>
          p.connectionId === connectionId && effort !== undefined ? { ...p, choices: effort } : p,
        ),
      },
      write(input) {
        if (!canToggle || !facts) return false;
        if (input.method === 'settings.models.providerEfforts') {
          const base = facts.providerEfforts?.find((p) => p.connectionId === connectionId);
          if (!base || input.connectionId !== connectionId) return false;
          const next = input.choices;
          setEffort(
            (base.choices ?? chatEffortLevels).join() === (next ?? chatEffortLevels).join()
              ? undefined
              : next,
          );
          return true;
        }
        if (
          input.method !== 'settings.models.enabled' &&
          input.method !== 'settings.models.contextWindow'
        )
          return false;
        const original = facts.models.find((m) => m.id === input.modelId);
        if (!original) return false;
        update(original.id, (patch) => {
          if (input.method === 'settings.models.enabled') {
            if (input.enabled === original.enabled) delete patch.enabled;
            else patch.enabled = input.enabled;
          } else if (
            (input.contextWindowTokens ?? original.contextWindowDefaultTokens) ===
            (original.contextWindowTokens ?? original.contextWindowDefaultTokens)
          )
            delete patch.contextWindowTokens;
          else patch.contextWindowTokens = input.contextWindowTokens;
        });
        return true;
      },
    };
  }
  function remove(name: string, id: string) {
    setRemoved((prev) => [...new Set([...prev, name])]);
    setChanges((prev) => prev.filter((p) => p.modelId !== id));
  }
  return {
    epoch,
    reset,
    project,
    rename,
    changeId(modelId: string, name: string, original: string) {
      update(modelId, (patch) => {
        if (name === original) delete patch.newName;
        else patch.newName = name;
      });
    },
    changes,
    adding,
    setAdding,
    removed,
    remove,
    dirty: !!(changes.length || removed.length || effort !== undefined),
    patch: {
      ...(changes.length ? { modelChanges: changes } : {}),
      ...(removed.length ? { removeModelNames: removed } : {}),
      ...(effort !== undefined ? { effortChoices: effort } : {}),
    },
  };
}
