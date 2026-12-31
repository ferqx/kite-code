import { ClientError, type Interaction } from '@kite-ai/client';
import { displayText } from '@kite-ai/ui/desktop/messages';
import type { ComponentProps } from 'react';
import type { NativeApproval } from '../native-approval';
import { isOrdinaryNativeApproval } from '../native-approval-priority';
import type { useDesktopState } from './use-desktop-state';
import type { useSessionSelection } from './use-session-selection';

type DesktopState = ReturnType<typeof useDesktopState>;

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
}): Pick<ComponentProps<typeof NativeApproval>, 'cancellationPhase' | 'onCancelOperation'> {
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
  const approvalCancellation = callerSubmissions?.find(
    (row) =>
      row.request.kind === 'execution.cancel' &&
      row.target.kind === 'execution' &&
      row.target.id === interaction.executionId &&
      row.scope.sessionId === interaction.sessionId &&
      row.scope.storeId === interaction.originStoreId &&
      row.phase !== 'rejected',
  );
  return {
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
        ? async () => {
            const commandId = crypto.randomUUID();
            let prepared = false;
            try {
              if (!current()) throw new ClientError('interaction_observation_changed');
              await bridge.request({
                method: 'caller.prepare',
                generation,
                sessionId,
                intent: {
                  kind: 'execution.cancel',
                  expectedStoreId: interaction.originStoreId,
                  commandId,
                  executionId: interaction.executionId,
                },
              });
              prepared = true;
              const result = await bridge.request({
                method: 'caller.submit',
                generation,
                commandId,
              });
              if (result && 'phase' in result && result.phase === 'rejected') {
                showOperationMessage(
                  displayText('activity', 'stopNotSubmittedStateOrPermissionsChanged'),
                );
                return undefined;
              }
              return result && 'phase' in result && result.phase === 'unknown'
                ? 'unknown'
                : 'stopping';
            } catch {
              showOperationMessage(
                prepared
                  ? displayText(
                      'activity',
                      'stopUnconfirmedCheckOriginalRequestWithoutResubmitting',
                      [commandId],
                    )
                  : displayText('activity', 'stopNotSubmittedStateOrPermissionsChanged'),
              );
              return prepared ? 'unknown' : undefined;
            } finally {
              void refresh().catch(() => {});
            }
          }
        : undefined,
  };
}
