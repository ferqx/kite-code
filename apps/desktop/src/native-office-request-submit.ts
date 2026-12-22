import type { OutputFileSummary } from '@kite-ai/client';
import { fitsPromptBudget } from '@kite-ai/trajectory';
import { exceedsMessageTokens } from '@kite-ai/ui/desktop';
import { displayText } from '@kite-ai/ui/desktop/messages';

import { composeDirectOffice } from './browser-annotation-content';
import type { NativeBridge, NativeSelection } from './native-bridge';
import { nativeTextIntent } from './native-input';
import type { NativeModelChoice } from './native-model-picker';
import type { OfficeEditContext, OfficeRequestOutcome } from './output-files-bridge';

/** One invocation owns one command; transport ambiguity must never trigger a retry. */
export async function submitOfficeRequest(options: {
  bridge: NativeBridge;
  generation: number;
  selection: NativeSelection;
  file: OutputFileSummary;
  context: OfficeEditContext;
  prompt: string;
  isCurrent: () => boolean;
  modelReady: boolean;
  modelChoice?: NativeModelChoice;
  plan?: boolean;
}): Promise<OfficeRequestOutcome> {
  const { bridge, generation, selection, file, isCurrent } = options;
  if (!isCurrent() || file.storeId !== selection.storeId)
    return {
      status: 'failed',
      message: displayText('activity', 'chatChangedOrRequestEmptySelectAgain'),
    };
  const id = crypto.randomUUID();
  const commandId = crypto.randomUUID();
  const target = {
    storeId: file.storeId,
    sessionId: file.sessionId,
    fileId: file.fileId,
    locator: file.locator,
  };
  const officeDocument = {
    content: options.prompt,
    outputFiles: [
      {
        id,
        name: file.name,
        ownerRunId: file.ownerRunId,
        target,
        context: options.context,
      },
    ],
  };
  let dispatched = false;
  let preparationAttempted = false;
  try {
    const content = composeDirectOffice(officeDocument);
    if (!fitsPromptBudget(options.prompt))
      return { status: 'failed', message: displayText('activity', 'promptAndCommentsTooLong') };
    if (await exceedsMessageTokens(content))
      return { status: 'failed', message: displayText('activity', 'messageEnvelopeTooLong') };
    if (!isCurrent()) throw Error('native_selection_changed');
    const intent = nativeTextIntent(
      selection,
      commandId,
      content,
      options.plan,
      options.modelChoice,
    );
    if (intent.kind !== 'input.steer' && !options.modelReady)
      throw Error('model_selection_unavailable');
    // Main verifies the original output belongs to the selected parent's authorized
    // tree. The source stays unchanged; submission targets the selected parent.
    preparationAttempted = true;
    await bridge.request({
      method: 'input.files.fromOutput',
      generation,
      id,
      target,
      context: options.context,
    });
    if (!isCurrent()) throw Error('native_selection_changed');
    dispatched = true;
    const result = await bridge.request({
      method: 'submit',
      generation,
      sessionId: selection.session.id,
      intent,
      fileIds: [id],
      officeDocument,
    });
    const phase = result && 'phase' in result ? result.phase : 'unknown';
    if (['accepted', 'applied', 'terminal'].includes(phase)) return { status: 'accepted' };
    if (['failed', 'rejected'].includes(phase))
      return {
        status: 'failed',
        message: displayText('activity', 'requestNotSentCheckChatAndRetry'),
      };
    return {
      status: 'unknown',
      message: displayText('activity', 'deliveryUnconfirmedCheckTheChatBeforeResending'),
    };
  } catch {
    return dispatched
      ? {
          status: 'unknown',
          message: displayText('activity', 'deliveryUnconfirmedCheckTheChatBeforeResending'),
        }
      : {
          status: 'failed',
          message: displayText('activity', 'requestNotSentCheckTheModelFiles'),
        };
  } finally {
    // This id belongs only to the inline request. Imported files and caller journal
    // references are durable and are not removed by releasing local staging.
    if (preparationAttempted)
      await bridge.request({ method: 'input.files.release', generation, id }).catch(() => {});
  }
}
