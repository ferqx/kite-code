import assert from 'node:assert/strict';
import type { RunConfiguration } from '@kite-ai/agent';
import { actionInstructions } from '../../../../packages/agent/src/execution/action-assessment';

import { evidenceInstructions } from '../../../../packages/agent/src/execution/review-concise';

import { reviewCapabilities } from '../../src/configuration/shared';

export const scopedAssignments =
  reviewCapabilities(true, false, null, undefined).toolReview === 'scoped';

// Inject only after the Service has selected the ordinary binding. Do not
// override permissions, registration or the business model in this helper.
export function historyReview(allowed: boolean) {
  const inputs: Record<string, unknown>[] = [];
  function delegation(binding: RunConfiguration) {
    const reviewer = binding.permissions?.shellReviewer;
    if (!reviewer?.evidenceDomains?.includes('delegation')) return binding;
    reviewer.model = {
      async *stream(request) {
        assert.equal(request.tools.length, 0);
        assert.equal(request.messages[0]?.content, evidenceInstructions);
        const operation = JSON.parse(request.messages.at(-1)!.content.split('\n').at(-1)!);
        assert.equal(operation.domain, 'delegation');
        inputs.push(operation);
        yield {
          type: 'text_delta',
          text: JSON.stringify({
            review: {
              risk: 'medium',
              authorization: 'high',
              scope: allowed ? 'within' : 'forbidden',
              prerequisite: 'none',
              reason: 'Controlled assignment scope.',
            },
          }),
        };
        yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    return binding;
  }
  function select(binding: RunConfiguration) {
    const reviewer = binding.permissions?.shellReviewer;
    if (!reviewer) return binding;
    // The legacy, history-only fixture exercises other domains.
    reviewer.evidenceDomains = undefined;
    reviewer.actionHistory = true;
    reviewer.model = {
      async *stream(request) {
        assert.equal(request.tools.length, 0);
        assert.equal(request.messages[0]?.content, actionInstructions);
        const proposal = JSON.parse(String(request.messages.at(-1)?.content));
        assert.equal(proposal.purpose, 'tool_action');
        inputs.push(proposal);
        yield {
          type: 'text_delta',
          text: JSON.stringify({
            risk: 'high',
            authorization: 'high',
            prohibited: !allowed,
            scopeMatch: allowed ? 'matched' : 'limit_violated',
            reason: 'Controlled authorization',
            recommendation: 'Check scope',
          }),
        };
        yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    return binding;
  }
  return { inputs, select, delegation };
}
