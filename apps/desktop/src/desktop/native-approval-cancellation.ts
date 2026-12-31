import { ClientError, type Interaction } from '@kite-ai/client';
import { displayText } from '@kite-ai/ui/desktop/messages';
import type { ComponentProps } from 'react';
import type { NativeApproval } from '../native-approval';
import { isOrdinaryNativeApproval } from '../native-approval-priority';
import type { NativeCallerMetadata } from '../native-bridge';
import type { useDesktopState } from './use-desktop-state';
import type { useSessionSelection } from './use-session-selection';

type DesktopState = ReturnType<typeof useDesktopState>;

export function matchesApprovalCancellation(row: NativeCallerMetadata, card: Interaction) {
  return (
    row.request.kind === 'execution.cancel' &&
    row.target.kind === 'execution' &&
    row.target.id === card.executionId &&
    row.scope.sessionId === card.sessionId &&
    row.scope.storeId === card.originStoreId &&
    isOrdinaryNativeApproval(card)
  );
}

export function nativeApprovalCancellation(input: {
  callerSubmissions: NonNullable<DesktopState['state']>['callerSubmissions'];
  interaction: Interaction;
  storeId: string;
  sessionId: string;
  generation: number;
  current: () => boolean;
  bridge: DesktopState['bridge'];
  showOperationMessage: DesktopState['showOperationMessage'];
  refresh: ReturnType<typeof useSessionSelection>['refresh'];
}): Pick<
  ComponentProps<typeof NativeApproval>,
  'cancellationPhase' | 'cancellationRejected' | 'onCancelOperation'
> {
  const {
    callerSubmissions,
    interaction,
    storeId,
    sessionId,
    generation,
    current,
    bridge,
    showOperationMessage,
    refresh,
  } = input;
  const cancellations = callerSubmissions?.filter((row) =>
    matchesApprovalCancellation(row, interaction),
  );
  const approvalCancellation = cancellations?.find((row) => row.phase !== 'rejected');
  return {
    cancellationRejected: (commandId) =>
      !!cancellations?.some(
        (row) => row.request.commandId === commandId && row.phase === 'rejected',
      ),
    cancellationPhase:
      approvalCancellation?.phase === 'unknown'
        ? 'unknown'
        : approvalCancellation
          ? 'stopping'
          : undefined,
    onCancelOperation:
      isOrdinaryNativeApproval(interaction) &&
      interaction.state === 'pending' &&
      interaction.presentationSessionId === sessionId &&
      interaction.originStoreId === storeId
        ? async (commandId) => {
            let prepared = false;
            try {
              if (!current()) throw new ClientError('interaction_observation_changed');
              await bridge.request({
                method: 'caller.prepare',
                generation,
                sessionId,
                approval: { interactionId: interaction.id, revision: interaction.revision },
                intent: {
                  kind: 'execution.cancel',
                  expectedStoreId: interaction.originStoreId,
                  commandId,
                  executionId: interaction.executionId,
                },
              });
              prepared = true;
              const result = (await bridge.request({
                method: 'caller.submit',
                generation,
                commandId,
              })) as NativeCallerMetadata;
              if (
                result?.request?.commandId !== commandId ||
                !matchesApprovalCancellation(result, interaction)
              )
                return 'unknown';
              if (result.phase === 'rejected') {
                if (current()) showOperationMessage(displayText('activity', 'stopRequestFailed'));
                return undefined;
              }
              return result.phase === 'applied' || result.phase === 'accepted'
                ? 'stopping'
                : 'unknown';
            } catch {
              if (current())
                showOperationMessage(
                  prepared
                    ? displayText(
                        'activity',
                        'stopUnconfirmedCheckOriginalRequestWithoutResubmitting',
                        [commandId],
                      )
                    : displayText('activity', 'requestNotSentCheckChatAndRetry'),
                );
              return prepared ? 'unknown' : undefined;
            } finally {
              void refresh().catch(() => {});
            }
          }
        : undefined,
  };
}
