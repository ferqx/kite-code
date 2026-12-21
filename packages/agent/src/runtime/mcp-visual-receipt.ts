import { createHash } from 'node:crypto';
import type { ModelMessage } from '@kite-ai/ai';
import type { RunRecord } from '../storage/types';

export const mcpVisualContextNotice = (executionId: string, refs: readonly { id: string }[]) =>
  `\nMCP visual history context budget: ${refs.length} original image artifact(s) remain available with read_mcp_result, execution_id=${executionId}, artifact_id: ${refs.map((ref) => ref.id).join(', ')}. Remote operation was not repeated.`;

export interface McpVisualDelivered {
  toolCallId?: string;
  images: readonly { hash: string; mediaType: string; size: string }[];
  omitted?: string;
  contentDigest: string;
}
export function deliveredMcpVisuals(
  messages: readonly ModelMessage[],
): ReadonlyMap<string, McpVisualDelivered> {
  const facts = new Map<string, McpVisualDelivered>();
  for (const message of messages) {
    if (message.role !== 'tool' || message.sourceIds?.length !== 1) continue;
    const images = (message.images ?? []).map((image) => {
      const bytes = Buffer.from(image.data, 'base64');
      return {
        hash: createHash('sha256').update(bytes).digest('hex'),
        mediaType: image.mediaType,
        size: String(bytes.length),
      };
    });
    const omittedAt = message.content.lastIndexOf('\nMCP visual history context budget:');
    const omitted = omittedAt < 0 ? undefined : message.content.slice(omittedAt);
    if (!images.length && !omitted) continue;
    facts.set(message.sourceIds[0]!, {
      toolCallId: message.toolCallId,
      images,
      contentDigest: createHash('sha256').update(message.content).digest('hex'),
      ...(omitted ? { omitted } : {}),
    });
  }
  return facts;
}
export interface McpVisualReceiptState {
  last?: {
    executionId: string;
    runId: string;
    sessionId: string;
    storeId: string;
    selectionId: string;
    summaryDigest: string;
    visuals: ReadonlyMap<string, McpVisualDelivered>;
  };
}
/** At one successful Model boundary only. Retain numeric/digest evidence, not another image body. */
export function mcpVisualSummaryDigest(messages: readonly ModelMessage[]) {
  return createHash('sha256')
    .update(
      JSON.stringify(
        messages
          .filter(
            (m) =>
              m.role === 'user' &&
              m.sourceIds?.length === 1 &&
              m.sourceIds[0]!.startsWith('compression-'),
          )
          .map((m) => [m.sourceIds, m.content]),
      ),
    )
    .digest('hex');
}
export function rememberMcpVisualReceipt(
  state: McpVisualReceiptState | undefined,
  run: RunRecord,
  executionId: string,
  messages: readonly ModelMessage[],
) {
  if (!state) return;
  state.last = {
    executionId,
    runId: run.id,
    sessionId: run.sessionId,
    storeId: run.originStoreId,
    selectionId: run.contextSelectionId,
    summaryDigest: mcpVisualSummaryDigest(messages),
    visuals: deliveredMcpVisuals(messages),
  };
}
