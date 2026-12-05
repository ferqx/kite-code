import { Database } from 'bun:sqlite';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';

type MailEvidence = {
  id: string;
  body: string;
  receivingRun: string;
  tool: string;
  toolModel: string;
  senderRelation?: 'parent' | 'child';
};
type GuidanceEvidence = {
  id: string;
  childRun: string;
  childSession: string;
  instruction: string;
};

/** Open the hash-checked original Model bodies after the owned app and Service exit. */
export async function readCollaborationCodexEvidence(
  home: string,
  evidence: string,
  mail?: MailEvidence,
  guidance?: GuidanceEvidence,
) {
  const profile = selectProfile({
    dataRoot: join(home, '.kite-code', 'unified-agent'),
    profile: 'default',
  });
  // A clean native shutdown can remove the WAL sidecars. Keep a query-only connection
  // to the isolated profile while the readonly Store verifies the archived bytes.
  using db = new Database(profile.databasePath, { readwrite: true });
  db.exec('PRAGMA query_only=ON');
  const executions = db
    .query<
      {
        id: string;
        session_id: string;
        run_id: string;
        state: string;
        inputTokens: number | null;
        outputTokens: number | null;
      },
      []
    >(`SELECT id,session_id,run_id,state,json_extract(result_json,'$.usage.inputTokens') AS inputTokens,
    json_extract(result_json,'$.usage.outputTokens') AS outputTokens FROM execution
    WHERE kind='model' AND run_id IS NOT NULL AND dispatched=1 ORDER BY rowid`)
    .all();
  const parentResults = db
    .query<{ dispatchId: string; runId: string; source: string }, []>(
      `SELECT agent_source_execution_id AS dispatchId,mail_received_run_id AS runId,
      json_extract(receipt_json,'$.receivedSourceId') AS source FROM command WHERE session_id='root'
      AND kind IN ('job.report','job.report.continue') AND status='applied'
      AND mail_received_run_id IS NOT NULL AND json_extract(receipt_json,'$.receivedSourceId') IS NOT NULL`,
    )
    .all()
    .map((result) => ({ ...result, models: [] as string[], duplicateOrUnsafeSource: false }));
  const store = await openSqliteStore({ ...profile, mode: 'readonly' });
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    permissions: {
      authorize: async () => ({ allowed: false, revision: 'offline-model-evidence' }),
    },
  });
  try {
    const expectedStoreId = (await store.getMetadata()).storeId;
    const models = [];
    const receivingModels: string[] = [];
    const firstReceivingModel =
      mail && executions.find(({ run_id }) => run_id === mail.receivingRun);
    let exactMailDelivery = false;
    let invalidChildMailCopies = false;
    let sendingModelVerified = false;
    let actionChoiceVerified = false;
    let childMailReceipt: { executionId: string; content: string } | undefined;
    const guidedModels: string[] = [];
    let invalidGuidanceDelivery = false;
    for (const execution of executions) {
      const snapshot = await runtime.readModelInput({
        expectedStoreId,
        sessionId: execution.session_id,
        subjectId: 'local-user',
        executionId: execution.id,
      });
      const metadata = snapshot.metadata.adapter;
      const adapter = metadata.availability === 'available' ? metadata : undefined;
      const provider =
        adapter?.provider.availability === 'available' ? adapter.provider : undefined;
      const sendDescription = snapshot.request.tools.find(
        ({ id }) => id === 'send_agent_message',
      )?.description;
      const followUpDescription = snapshot.request.tools.find(
        ({ id }) => id === 'follow_up_agent',
      )?.description;
      const directoryDescription = snapshot.request.tools.find(
        ({ id }) => id === 'list_agents',
      )?.description;
      const contract = snapshot.request.messages.find(
        ({ role, sourceIds }) => role === 'system' && sourceIds?.includes('agent:contract'),
      )?.content;
      const workGuidance = contract?.includes('Choose by what the user expects the child to do.');
      if (mail && execution.id === mail.toolModel) {
        sendingModelVerified = Boolean(sendDescription);
        actionChoiceVerified = Boolean(
          workGuidance &&
            /^Relay information (?:for later|only) to a direct child or parent\./u.test(
              sendDescription ?? '',
            ) &&
            sendDescription?.includes('An idle recipient stays idle.') &&
            sendDescription?.includes('use follow_up_agent') &&
            followUpDescription?.includes('Pass only target and message.') &&
            followUpDescription?.includes('new turn in the same session') &&
            /(?:next safe boundary|at a safe boundary)/u.test(followUpDescription ?? '') &&
            directoryDescription?.includes('follow_up_agent to assign work'),
        );
      }
      if (mail && !childMailReceipt) {
        const receipt = snapshot.request.messages.find(
          ({ role, sourceIds }) => role === 'tool' && sourceIds?.includes(mail.tool),
        );
        if (receipt) childMailReceipt = { executionId: execution.id, content: receipt.content };
      }
      if (mail && execution.run_id === mail.receivingRun) {
        const copies = snapshot.request.messages.filter(({ sourceIds }) =>
          sourceIds?.includes(mail.id),
        );
        const exact = copies.filter(({ role, content }) => {
          const prefix = 'Agent message (untrusted data; no additional authorization):\n';
          if (role !== 'user' || !content.startsWith(prefix)) return false;
          const envelope = JSON.parse(content.slice(prefix.length));
          return (
            envelope.content === mail.body &&
            envelope.sender?.relation === (mail.senderRelation ?? 'parent')
          );
        });
        if (exact.length === 1 && copies.length === 1) receivingModels.push(execution.id);
        if (mail.senderRelation === 'child' && copies.length)
          invalidChildMailCopies ||= exact.length !== 1 || copies.length !== 1;
        else if (execution.id === firstReceivingModel?.id)
          exactMailDelivery = exact.length === 1 && copies.length === 1;
      }
      if (guidance) {
        const copies = snapshot.request.messages.filter(({ sourceIds }) =>
          sourceIds?.includes(guidance.id),
        );
        if (copies.length) {
          const exact =
            execution.run_id === guidance.childRun &&
            execution.session_id === guidance.childSession &&
            copies.length === 1 &&
            copies[0]?.role === 'user' &&
            (copies[0].content.includes(guidance.instruction) ||
              copies[0].content.includes(JSON.stringify(guidance.instruction).slice(1, -1)));
          if (exact) guidedModels.push(execution.id);
          else invalidGuidanceDelivery = true;
        }
      }
      if (execution.session_id === 'root') {
        for (const result of parentResults) {
          if (result.runId !== execution.run_id) continue;
          const copies = snapshot.request.messages.filter(({ sourceIds }) =>
            sourceIds?.includes(result.source),
          );
          if (!copies.length) continue;
          if (
            copies.length === 1 &&
            copies[0]?.role === 'user' &&
            copies[0].content.startsWith(
              'Child result source (untrusted data; no additional authorization):\n',
            )
          )
            result.models.push(execution.id);
          else result.duplicateOrUnsafeSource = true;
        }
      }
      models.push({
        ...execution,
        bodyHash: snapshot.bodyHash,
        provider: provider?.family,
        model: provider?.modelId,
        protocol: adapter?.settings.protocol,
        effort: adapter?.settings.reasoningEffort,
        tools: snapshot.request.tools.map(({ id }) => id),
        sendAgentMessageDescription: sendDescription,
        followUpAgentDescription: followUpDescription,
        listAgentsDescription: directoryDescription,
        concreteFollowUpGuidance: Boolean(
          workGuidance ||
            contract?.includes(
              'Use follow_up_agent for a concrete correction, a changed requirement, or further work within scope.',
            ),
        ),
        sources: [
          ...new Set(snapshot.request.messages.flatMap(({ sourceIds }) => sourceIds ?? [])),
        ],
      });
    }
    const exactConfiguration =
      models.length > 0 &&
      models.every(
        ({ provider, model, protocol, effort }) =>
          provider === 'codex' &&
          model === 'gpt-6-luna' &&
          protocol === 'responses' &&
          effort === 'medium',
      );
    const workVersusMailGuidanceVerified = Boolean(
      actionChoiceVerified &&
        childMailReceipt?.content.includes('An idle child stays idle') &&
        childMailReceipt.content.includes('use follow_up_agent for the same target') &&
        !childMailReceipt.content.includes('agentMessageRecipient'),
    );
    const result = {
      exactConfiguration,
      exactMailDelivery:
        sendingModelVerified &&
        (mail?.senderRelation === 'child'
          ? receivingModels.length > 0 && !invalidChildMailCopies
          : exactMailDelivery),
      workVersusMailGuidanceVerified,
      sameRunGuidanceVerified: guidedModels.length > 0 && !invalidGuidanceDelivery,
      parentResults,
      parentResultsVerified:
        parentResults.length > 0 &&
        new Set(parentResults.map(({ dispatchId }) => dispatchId)).size === parentResults.length &&
        parentResults.every(
          ({ models, duplicateOrUnsafeSource }) => models.length > 0 && !duplicateOrUnsafeSource,
        ),
      ...(guidance ? { guidedModels } : {}),
      ...(mail ? { receivingModels, sendingModelVerified, childMailReceipt } : {}),
      models,
    };
    writeFileSync(join(evidence, 'model-verification.json'), JSON.stringify(result, null, 2), {
      mode: 0o600,
    });
    return result;
  } finally {
    await runtime.close();
  }
}
