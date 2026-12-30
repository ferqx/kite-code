import { type Change, isChildTaskReadGrant, isWorkspaceShellPrefixGrant } from '@kite-ai/client';
import type { TuiModelAction, TuiModelIntent, TuiModelOutcome } from '../models';
import {
  permissionChangeAffectsSession,
  type TuiPermissionIntent,
  type TuiPermissionOutcome,
} from '../permissions';
import { freezeIntent } from './contracts';
import type { TuiController } from './core';

export function modelMatches(this: TuiController, intent: TuiModelIntent) {
  const session = this.value.snapshot?.view.session;
  return (
    session?.id === this.value.sessionId &&
    intent.scope === 'user' &&
    intent.request.expectedStoreId === this.port.storeId &&
    intent.request.workspaceId === undefined
  );
}

export function modelOutcome(this: TuiController) {
  return this.savedSettingsOutcome(
    [...this.modelIntents.values()].filter((outcome) => this.modelMatches(outcome.intent)),
  );
}

export function ownsModelView(
  this: TuiController,
  generation: number,
  read: AbortController | undefined,
  panel: 'models' | 'effort',
  intent: TuiModelIntent,
) {
  return (
    !this.disposed &&
    generation === this.generation &&
    !!read &&
    read === this.modelRead &&
    !read.signal.aborted &&
    this.value.panel === panel &&
    this.modelMatches(intent) &&
    this.value.modelOutcome?.intent.request.commandId === intent.request.commandId
  );
}

export async function readCheckpointModel(
  this: TuiController,
  workspaceId: string,
  signal: AbortSignal,
) {
  if (!this.port.models) return undefined;
  const facts = await this.port.models.read(workspaceId, signal);
  if (
    facts.storeId !== this.port.storeId ||
    facts.scope !== 'user' ||
    facts.workspaceId !== undefined
  )
    throw Error('model_settings_scope_mismatch');
  const selectedId = this.value.sessionModelId ?? this.value.snapshot?.environment?.modelId;
  const selected = facts.models.find(({ id }) => id === selectedId);
  if (this.value.sessionModelId && (!selected?.enabled || !selected.configured))
    throw Error('model_choice_unavailable');
  if (!selected?.enabled || !selected.configured) return undefined;
  return {
    modelId: selected.id,
    ...(selected.reasoningEffort == null ? {} : { reasoningEffort: selected.reasoningEffort }),
  };
}

export async function openModels(this: TuiController, panel: 'models' | 'effort' = 'models') {
  const session = this.value.snapshot?.view.session,
    port = this.port.models;
  if (!session || !port || this.disposed || this.value.snapshotStale) {
    this.publish({ error: 'model_settings_unavailable' });
    return;
  }
  const generation = this.generation;
  this.modelRead?.abort();
  const read = this.reading();
  this.modelRead = read;
  this.publish({
    panel,
    models: undefined,
    modelOutcome: this.modelOutcome(),
    error: undefined,
  });
  try {
    const facts = await port.read(session.workspaceId, read.signal);
    if (
      read.signal.aborted ||
      generation !== this.generation ||
      this.value.sessionId !== session.id ||
      this.value.panel !== panel
    )
      return;
    if (
      facts.storeId !== this.port.storeId ||
      facts.scope !== 'user' ||
      facts.workspaceId !== undefined
    )
      throw Error('model_settings_scope_mismatch');
    this.publish({
      models: freezeIntent(structuredClone(facts)),
      modelOutcome: this.modelOutcome(),
    });
  } catch (error) {
    if (!read.signal.aborted && generation === this.generation)
      this.publish({
        error: error instanceof Error ? error.message : 'model_settings_unavailable',
      });
  } finally {
    this.reads.delete(read);
  }
}

export async function chooseModel(
  this: TuiController,
  operation: TuiModelAction,
  observed = this.value.models,
) {
  const session = this.value.snapshot?.view.session,
    port = this.port.models;
  if (
    !session ||
    !port ||
    !observed?.readSet ||
    observed !== this.value.models ||
    this.disposed ||
    this.value.stale ||
    !['models', 'effort'].includes(this.value.panel ?? '') ||
    observed.storeId !== this.port.storeId ||
    observed.scope !== 'user' ||
    observed.workspaceId !== undefined
  )
    return;
  if (
    [...this.modelIntents.values()].some(
      (o) => this.modelMatches(o.intent) && ['pending', 'outcome_unknown'].includes(o.status),
    )
  ) {
    this.publish({ error: 'model_settings_original_outcome_required' });
    return;
  }
  const model = observed.models.find((m) => m.id === operation.modelId);
  if (
    !model ||
    (operation.kind === 'session' && (!model.enabled || !model.configured)) ||
    (operation.kind === 'effort' &&
      (model.reasoningEffortSupport !== 'compatible_wire' ||
        !!model.reasoningEffortReadonlyReason ||
        !model.configured ||
        (operation.reasoningEffort !== null &&
          !model.reasoningEffortChoices?.includes(operation.reasoningEffort))))
  ) {
    this.publish({ error: 'model_choice_unavailable' });
    return;
  }
  if (operation.kind === 'session') {
    this.selectSessionModel(session.id, model.id);
    this.closePanel();
    return;
  }
  if (this.modelIntents.size >= 128) {
    this.publish({ error: 'model_settings_intent_limit' });
    return;
  }
  const generation = this.generation,
    read = this.modelRead,
    panel = this.value.panel === 'effort' ? 'effort' : 'models',
    saved: TuiModelIntent = freezeIntent({
      sessionId: session.id,
      scope: 'user',
      request: {
        expectedStoreId: this.port.storeId,
        commandId: this.port.nextCommandId(),
        expectedReadSet: structuredClone(observed.readSet),
        operation: structuredClone(operation),
      },
    });
  const pending: TuiModelOutcome = { intent: saved, status: 'outcome_unknown' };
  let result = pending;
  this.modelIntents.set(saved.request.commandId, pending);
  this.publish({ modelOutcome: pending });
  try {
    const reply = await port.submit(saved);
    if (JSON.stringify(reply.intent) === JSON.stringify(saved)) result = reply;
  } catch {}
  if (this.modelIntents.get(saved.request.commandId) !== pending) return;
  this.modelIntents.set(saved.request.commandId, result);
  if (!this.ownsModelView(generation, read, panel, saved)) return;
  this.publish({
    modelOutcome: result,
    error: result.status === 'failed' ? 'model_settings_save_failed' : undefined,
  });
  if (result.status === 'applied') await this.openModels(panel);
}

export async function lookupModel(this: TuiController) {
  const displayed = this.value.modelOutcome,
    original = displayed && this.modelIntents.get(displayed.intent.request.commandId),
    port = this.port.models,
    generation = this.generation,
    read = this.modelRead,
    panel = this.value.panel === 'effort' ? 'effort' : 'models';
  if (
    !original ||
    !port ||
    this.disposed ||
    !['models', 'effort'].includes(this.value.panel ?? '') ||
    !this.modelMatches(original.intent) ||
    JSON.stringify(original.intent) !== JSON.stringify(displayed?.intent)
  )
    return;
  const pending = { ...original };
  this.modelIntents.set(original.intent.request.commandId, pending);
  let result = original;
  try {
    const reply = await port.lookup(original.intent);
    if (
      JSON.stringify(reply.intent) === JSON.stringify(original.intent) &&
      !['applied', 'failed'].includes(original.status)
    )
      result = reply;
  } catch {}
  if (this.modelIntents.get(original.intent.request.commandId) !== pending) return;
  this.modelIntents.set(original.intent.request.commandId, result);
  if (!this.ownsModelView(generation, read, panel, original.intent)) return;
  this.publish({
    modelOutcome: result,
    error: result.status === 'failed' ? 'model_settings_save_failed' : undefined,
  });
  if (result.status === 'applied') await this.openModels(panel);
}

export function permissionMatches(this: TuiController, intent: TuiPermissionIntent) {
  const session = this.value.snapshot?.view.session;
  return (
    session?.id === this.value.sessionId &&
    intent.request.expectedStoreId === this.port.storeId &&
    (intent.kind === 'workspace.trust'
      ? intent.workspaceId === session?.workspaceId
      : intent.sessionId === session?.id)
  );
}

export function permissionOutcome(this: TuiController) {
  return this.savedSettingsOutcome(
    [...this.permissionIntents.values()].filter((outcome) =>
      this.permissionMatches(outcome.intent),
    ),
  );
}

export function ownsPermissionView(
  this: TuiController,
  generation: number,
  read: AbortController | undefined,
  intent: TuiPermissionIntent,
) {
  return (
    !this.disposed &&
    generation === this.generation &&
    !!read &&
    read === this.permissionRead &&
    !read.signal.aborted &&
    this.value.panel === 'permissions' &&
    this.permissionMatches(intent) &&
    this.value.permissionOutcome?.intent.request.commandId === intent.request.commandId
  );
}

export async function openPermissions(this: TuiController) {
  const snapshot = this.value.snapshot,
    port = this.port.permissions;
  if (!snapshot || !port || this.disposed || this.value.snapshotStale) {
    this.publish({ error: 'permission_controls_unavailable' });
    return;
  }
  this.permissionRefreshRead?.abort();
  this.permissionRead?.abort();
  const read = this.reading();
  this.permissionRead = read;
  this.publish({
    panel: 'permissions',
    permissionOutcome: this.permissionOutcome(),
  });
  await this.readPermissionFacts(read, true);
}

export async function refreshPermissions(this: TuiController, change?: Change) {
  if (
    change &&
    !permissionChangeAffectsSession(change, this.value.snapshot?.view, this.port.storeId)
  )
    return;
  if (!this.value.snapshot || !this.port.permissions || this.disposed) return;
  this.permissionRefreshRead?.abort();
  const read = this.reading();
  this.permissionRefreshRead = read;
  await this.readPermissionFacts(read, false);
}

export async function readPermissionFacts(
  this: TuiController,
  read: AbortController,
  panel: boolean,
) {
  const session = this.value.snapshot!.view.session,
    port = this.port.permissions!,
    generation = this.generation,
    factsGeneration = ++this.permissionFactsGeneration;
  const current = () =>
    !read.signal.aborted &&
    !this.disposed &&
    generation === this.generation &&
    factsGeneration === this.permissionFactsGeneration &&
    this.value.sessionId === session.id &&
    this.value.snapshot?.view.session.workspaceId === session.workspaceId &&
    (!panel || (this.permissionRead === read && this.value.panel === 'permissions'));
  if (panel) this.publish({ permissions: undefined });
  try {
    const value = await port.read(session.id, session.workspaceId, read.signal);
    if (!current()) return;
    if (
      value.mode.storeId !== this.port.storeId ||
      value.mode.sessionId !== session.id ||
      value.trust.storeId !== this.port.storeId ||
      value.trust.workspaceId !== session.workspaceId ||
      value.grants.storeId !== this.port.storeId ||
      value.grants.sessionId !== session.id ||
      value.grants.nextAfterSeq !== null ||
      value.grants.items.some(
        (i) =>
          (i.grant.sessionId !== session.id &&
            !isWorkspaceShellPrefixGrant(i.grant) &&
            !isChildTaskReadGrant(i.grant, session.id)) ||
          i.grant.originStoreId !== this.port.storeId ||
          i.grant.workspaceId !== session.workspaceId,
      )
    )
      throw new Error('permission_scope_mismatch');
    const clearError =
      panel ||
      (this.permissionFactsError?.sessionId === session.id &&
        this.permissionFactsError.error === this.value.error);
    this.permissionFactsError = undefined;
    this.publish({
      permissions: freezeIntent(structuredClone(value)),
      permissionOutcome: this.permissionOutcome(),
      ...(clearError ? { error: undefined } : {}),
    });
  } catch (error) {
    if (current()) {
      const message = error instanceof Error ? error.message : 'permission_read_failed';
      const ownsError =
        panel ||
        this.value.error === undefined ||
        (this.permissionFactsError?.sessionId === session.id &&
          this.permissionFactsError.error === this.value.error);
      if (ownsError) this.permissionFactsError = { sessionId: session.id, error: message };
      this.publish({
        permissions: undefined,
        ...(ownsError ? { error: message } : {}),
      });
    }
  } finally {
    this.reads.delete(read);
    if (this.permissionRefreshRead === read) this.permissionRefreshRead = undefined;
  }
}

export async function choosePermission(
  this: TuiController,
  choice:
    | {
        kind: 'mode';
        mode: import('@kite-ai/client').PermissionModeState['mode'];
        makeDefault: boolean;
      }
    | { kind: 'trust'; trusted: boolean }
    | { kind: 'clear' },
  observation = this.value.permissions,
) {
  const current = observation,
    session = this.value.snapshot?.view.session;
  if (
    !current ||
    !session ||
    this.value.stale ||
    this.disposed ||
    !this.port.permissions ||
    this.value.panel !== 'permissions' ||
    current.mode.sessionId !== session.id ||
    current.mode.storeId !== this.port.storeId ||
    current.trust.storeId !== this.port.storeId ||
    current.trust.workspaceId !== session.workspaceId ||
    current.grants.storeId !== this.port.storeId ||
    current.grants.sessionId !== session.id ||
    [...this.permissionIntents.values()].some(
      (outcome) =>
        this.permissionMatches(outcome.intent) &&
        ['pending', 'outcome_unknown'].includes(outcome.status),
    )
  )
    return;
  if (choice.kind === 'mode' && current.mode.scopeSessionId !== session.id) {
    this.publish({ error: 'child_mode_inherited' });
    return;
  }
  const request = { expectedStoreId: this.port.storeId, commandId: this.port.nextCommandId() };
  const intent: TuiPermissionIntent =
    choice.kind === 'mode'
      ? {
          kind: 'permission.mode',
          sessionId: session.id,
          request: {
            ...request,
            mode: choice.mode,
            makeDefault: choice.makeDefault,
            ifRevision: current.mode.revision,
            ifDefaultRevision: current.mode.defaultRevision,
          },
        }
      : choice.kind === 'trust'
        ? {
            kind: 'workspace.trust',
            workspaceId: session.workspaceId,
            request: {
              ...request,
              trusted: choice.trusted,
              ifRevision: current.trust.revision,
              canonicalIdentity: current.trust.canonicalIdentity,
              externalReadScopeDigest: current.trust.externalReadScopeDigest,
            },
          }
        : {
            kind: 'permission.grants.clear',
            sessionId: session.id,
            request: { ...request, ifRevision: current.grants.revision },
          };
  if (this.permissionIntents.size >= 128) {
    this.publish({ error: 'permission_intent_limit' });
    return;
  }
  const generation = this.generation,
    read = this.permissionRead,
    saved = freezeIntent(structuredClone(intent)),
    pending: TuiPermissionOutcome = { intent: saved, status: 'outcome_unknown' };
  this.permissionIntents.set(request.commandId, pending);
  this.publish({ permissionOutcome: pending });
  let result = pending;
  try {
    result = await this.port.permissions.submit(saved);
  } catch {}
  if (JSON.stringify(result.intent) !== JSON.stringify(saved)) result = pending;
  if (this.permissionIntents.get(request.commandId) !== pending) return;
  this.permissionIntents.set(request.commandId, result);
  if (!this.ownsPermissionView(generation, read, saved)) return;
  this.publish({ permissionOutcome: result });
  // The accepted control change can invalidate the transcript snapshot before
  // its receipt arrives. Refresh only the already-bound permission controls.
  await this.refreshPermissions();
}

export async function lookupPermission(this: TuiController) {
  const displayed = this.value.permissionOutcome,
    original = displayed && this.permissionIntents.get(displayed.intent.request.commandId),
    generation = this.generation,
    read = this.permissionRead;
  if (
    !original ||
    JSON.stringify(original.intent) !== JSON.stringify(displayed?.intent) ||
    !this.port.permissions ||
    this.disposed ||
    this.value.panel !== 'permissions' ||
    !this.permissionMatches(original.intent)
  )
    return;
  // Each original lookup owns its reply; an earlier save or GET cannot downgrade it.
  const pending = { ...original };
  this.permissionIntents.set(original.intent.request.commandId, pending);
  let result = original;
  try {
    result = await this.port.permissions.lookup(original.intent);
  } catch {}
  // A lookup failure cannot erase the immutable terminal receipt already verified for this ID.
  if (
    JSON.stringify(result.intent) !== JSON.stringify(original.intent) ||
    ['applied', 'failed'].includes(original.status)
  )
    result = original;
  if (this.permissionIntents.get(original.intent.request.commandId) !== pending) return;
  this.permissionIntents.set(original.intent.request.commandId, result);
  if (!this.ownsPermissionView(generation, read, original.intent)) return;
  this.publish({ permissionOutcome: result });
  await this.openPermissions();
}
