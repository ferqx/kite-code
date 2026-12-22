import { displayText } from '@kite-ai/ui/desktop/messages';

import type { NativeBridge, NativeSelection } from './native-bridge';
import { nativeTextIntent } from './native-input';
import type { NativeModelChoice } from './native-model-picker';
import type { LocalOfficeRequest, OfficeRequestOutcome } from './output-files-bridge';

/** Main resolves the frozen request and original path; renderer cannot supply either. */
export async function submitLocalOfficeRequest(options: {
  bridge: NativeBridge;
  generation: number;
  selection: NativeSelection;
  request: LocalOfficeRequest;
  isCurrent: () => boolean;
  modelReady: boolean;
  plan?: boolean;
  modelChoice?: NativeModelChoice;
}): Promise<OfficeRequestOutcome> {
  let dispatched = false;
  try {
    if (!options.isCurrent()) throw Error('native_selection_changed');
    const intent = nativeTextIntent(
      options.selection,
      crypto.randomUUID(),
      displayText('activity', 'fileChangeRequest'),
      options.plan,
      options.modelChoice,
    );
    if (intent.kind !== 'input.steer' && !options.modelReady)
      throw Error('model_selection_unavailable');
    dispatched = true;
    const result = await options.bridge.request({
      method: 'localPreview.submit',
      generation: options.generation,
      sessionId: options.selection.session.id,
      intent,
      ...options.request,
    });
    const phase = result && 'phase' in result ? result.phase : 'unknown';
    if (['accepted', 'applied', 'terminal'].includes(phase)) return { status: 'accepted' };
    if (['failed', 'rejected'].includes(phase))
      return { status: 'failed', message: displayText('activity', 'requestFailedCheckChatStatus') };
    return {
      status: 'unknown',
      message: displayText('activity', 'deliveryUnconfirmedCheckTheChatBeforeResending'),
    };
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String(error.code)
        : error instanceof Error
          ? error.message
          : '';
    if (code === 'local_preview_selection_unavailable')
      return {
        status: 'failed',
        message: displayText('activity', 'cannotCaptureSelectionNotSubmittedSelectAgain'),
      };
    if (
      [
        'local_preview_changed',
        'local_preview_released',
        'local_preview_replaced',
        'local_preview_request_replaced',
      ].includes(code)
    )
      return {
        status: 'failed',
        message: displayText('activity', 'fileOrPreviewChangedNotSubmittedReopen'),
      };
    return dispatched
      ? {
          status: 'unknown',
          message: displayText('activity', 'deliveryUnconfirmedCheckTheChatBeforeResending'),
        }
      : { status: 'failed', message: displayText('activity', 'requestNotSentCheckTheModelFiles') };
  }
}
