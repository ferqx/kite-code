import { frozenTokenModel } from '@kite-ai/agent/context-estimate';
import type { BackgroundExecutionItem, Run } from '@kite-ai/client';
import { nativeReasoningEffort } from '../src/native-model-preference-bridge';

/** One child session can contain several dispatches with different model settings. */
export function nativeChildModel(item: BackgroundExecutionItem, runs: ReadonlyMap<string, Run>) {
  const { childRun, execution } = item;
  const run = childRun && runs.get(childRun.id);
  if (
    !run ||
    run.sessionId !== execution.childSessionId ||
    run.originStoreId !== execution.originStoreId ||
    run.originCommandId !== `child-start-${execution.id}` ||
    (run.carrierExecutionId !== undefined && run.carrierExecutionId !== execution.id)
  )
    return;
  const model = frozenTokenModel(run.configuration);
  if (typeof model?.model !== 'string' || !model.model.trim()) return;
  const options = model.options;
  const reasoningEffort =
    options && typeof options === 'object' && !Array.isArray(options)
      ? nativeReasoningEffort(options.reasoningEffort)
      : undefined;
  return { runId: run.id, name: model.model.trim(), reasoningEffort };
}
