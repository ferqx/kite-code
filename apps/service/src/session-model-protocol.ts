import { AgentError, type AgentRuntime } from '@kite-ai/agent';
import { createConfigurationSnapshot } from '@kite-ai/agent/config';
import type { Json } from '@kite-ai/agent/extensions';
import type { RunRecord } from '@kite-ai/agent/storage';
import { isSupportedModelProvider, type ModelProtocol, modelProtocol } from './model-providers';

const object = (value: Json | undefined): value is Record<string, Json> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Read the original selected model only; current settings cannot complete old history. */
export function runModelProtocol(
  run: Pick<RunRecord, 'configuration'>,
  currentChildTurn = false,
): ModelProtocol {
  try {
    const manifest = run.configuration;
    if (!object(manifest) || typeof manifest.modelId !== 'string') throw Error();
    let snapshot = manifest.snapshot;
    if (object(snapshot) && snapshot.kind === 'human_input_processing')
      snapshot = snapshot.originalConfiguration;
    const childMarker =
      object(snapshot) &&
      typeof snapshot.roleId === 'string' &&
      typeof snapshot.roleVersion === 'string';
    if (childMarker) snapshot = (snapshot as Record<string, Json>).configuration;
    if (
      !object(snapshot) ||
      !object(snapshot.configuration) ||
      // Fresh child turns read only the historical protocol, never the old
      // configuration's executable authority. Current serializer/version
      // checks remain part of exact Run recovery and ordinary legacy reads.
      (!(currentChildTurn && childMarker) &&
        (snapshot.version !== 1 ||
          typeof snapshot.digest !== 'string' ||
          createConfigurationSnapshot(snapshot.configuration).digest !== snapshot.digest)) ||
      !Array.isArray(snapshot.configuration.models)
    )
      throw Error();
    const selected = snapshot.configuration.models.filter(
      (model) => object(model) && model.id === manifest.modelId,
    );
    if (
      selected.length !== 1 ||
      !object(selected[0]) ||
      !isSupportedModelProvider(selected[0].provider)
    )
      throw Error();
    return modelProtocol(selected[0].provider, selected[0].protocol);
  } catch {
    throw new AgentError('session_model_protocol_unavailable');
  }
}

/** Store keeps original allocation order, including after cold reconstruction. */
export async function assertSessionModelProtocol(
  runtime: Pick<AgentRuntime, 'getMetadata' | 'readFirstSessionRun'> | undefined,
  sessionId: string,
  protocol: ModelProtocol,
  currentChildTurn = false,
): Promise<void> {
  if (!runtime) throw new AgentError('execution_scope_unavailable');
  const metadata = await runtime.getMetadata();
  const view = await runtime.readFirstSessionRun({ expectedStoreId: metadata.storeId, sessionId });
  if (view.storeId !== metadata.storeId || view.session.id !== sessionId)
    throw new AgentError('session_model_protocol_unavailable');
  const first = view.run;
  if (!first) return;
  // Restored Runs retain their original Store identity; the current Store view owns this read.
  if (first.sessionId !== sessionId) throw new AgentError('session_model_protocol_unavailable');
  if (runModelProtocol(first, currentChildTurn) !== protocol)
    throw new AgentError('session_model_protocol_locked');
}
