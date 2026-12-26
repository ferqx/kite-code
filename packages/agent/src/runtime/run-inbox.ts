import { AgentError, type CommandRecord, type OwnerRef, type RunRecord } from '../storage/types';
import type { RunBinding } from './contracts';
import type { AgentRuntime } from './core';

/** Owned Run inbox: user replies and child mail participate in safe model boundaries. */
export function createRunInbox(
  runtime: AgentRuntime,
  input: {
    command: CommandRecord;
    owner: OwnerRef;
    signal: AbortSignal;
    getRun: () => RunRecord;
    getBinding: () => RunBinding;
    canReceiveQuestions: () => boolean;
    onQuestionReply: () => void;
    onMail: () => void;
  },
) {
  const { command, owner, signal, getRun, getBinding } = input;
  const receiveAsyncQuestions = async (park?: true) => {
    if (!input.canReceiveQuestions()) return { received: 0, pending: false };
    signal.throwIfAborted();
    const result = await runtime.options.store.receiveAsyncQuestions({
      expectedStoreId: getRun().originStoreId,
      owner,
      runId: getRun().id,
      ...(park ? { park } : {}),
    });
    if (result.received) input.onQuestionReply();
    return result;
  };
  let observedMailSeq = '0';
  const receiveMail = async () => {
    let receivedAny = false;
    let receivedSeq = '0';
    let afterSeq = '0';
    let upperSeq: string | undefined;
    for (let batch = 0; batch < 4; batch++) {
      const page = await runtime.options.store.listAgentMessages({
        expectedStoreId: getRun().originStoreId,
        sessionId: getRun().sessionId,
        subjectId: command.subjectId,
        runId: getRun().id,
        pendingOnly: true,
        afterSeq,
        ...(upperSeq === undefined ? {} : { upperSeq }),
        limit: 50,
      });
      upperSeq ??= page.upperSeq;
      receivedSeq = page.receivedSeq;
      const pending = page.items.filter((mail) => mail.state === 'accepted');
      for (let index = 0; index < pending.length; ) {
        const mail = pending[index++]!;
        if (mail.kind === 'message') {
          const messageIds = [mail.id];
          while (pending[index]?.kind === 'message') messageIds.push(pending[index++]!.id);
          await runtime.options.store.receiveAgentMessages({
            expectedStoreId: getRun().originStoreId,
            owner,
            runId: getRun().id,
            messageIds,
          });
          receivedAny = true;
          continue;
        }
        const command = await runtime.options.store.getCommand(mail.id);
        const carrier = await runtime.options.store.getExecution(mail.result.executionId);
        if (!command || !carrier) throw new AgentError('agent_message_unverifiable');
        const carriedMessageIds = await runtime.carriedAgentMessageIds(command, carrier, signal);
        const input = {
          expectedStoreId: getRun().originStoreId,
          owner,
          commandId: mail.id,
          carriedMessageIds,
        };
        let received = await runtime.receiveResultWithReceipt(
          { ...input, authorization: null, activeOnly: true },
          getRun().id,
        );
        if (
          received.command.status === 'accepted' &&
          (received.command.receipt as { reason?: string }).reason ===
            'linked_report_authorization_required'
        ) {
          const { parentRunId } = command.request as { parentRunId: string };
          const dispatch = await runtime.options.store.getRun(parentRunId);
          const retained = runtime.transferContinuedReportBinding(command);
          const authorization = dispatch
            ? await runtime.authorizeJobReport(
                command,
                carrier,
                dispatch,
                retained?.binding ?? getBinding(),
                signal,
              )
            : null;
          received = await runtime.receiveResultWithReceipt(
            { ...input, authorization },
            getRun().id,
          );
        }
        runtime.transferContinuedReportBinding(received.command);
        if (received.command.status === 'accepted') runtime.watchDeferredReport(received.command);
        else await runtime.releaseReportBinding(mail.id);
        receivedAny ||= received.command.status === 'applied';
      }
      if (!page.nextAfterSeq) break;
      afterSeq = page.nextAfterSeq;
    }
    const observed = receivedAny
      ? await runtime.options.store.listAgentMessages({
          expectedStoreId: getRun().originStoreId,
          sessionId: getRun().sessionId,
          subjectId: command.subjectId,
          runId: getRun().id,
          limit: 1,
        })
      : { receivedSeq };
    if (observed.receivedSeq !== observedMailSeq) {
      observedMailSeq = observed.receivedSeq;
      input.onMail();
      return 1;
    }
    return 0;
  };

  async function questionsAtCompletion(
    cursor: string,
    receivePendingInputs: () => Promise<{ applied: number }>,
  ): Promise<'ready' | 'continue-run' | 'recheck'> {
    // The completion loop captures the cursor before we inspect the durable question.
    const questions = await receiveAsyncQuestions(true);
    if (questions.received) return 'continue-run';
    if (!questions.pending) return 'ready';

    // No Model call or Tool lease remains open while the user decides.
    await runtime.changeWaits.wait(
      cursor,
      signal,
      Math.max(0, Math.min(30000, (getRun().deadlineAt ?? Number.MAX_SAFE_INTEGER) - Date.now())),
    );
    return (await receivePendingInputs()).applied > 0 ? 'continue-run' : 'recheck';
  }

  return { receiveAsyncQuestions, receiveMail, questionsAtCompletion };
}
