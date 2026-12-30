import { expect, test } from 'bun:test';
import type { CommandRecord, MessageRecord } from '@kite-ai/agent/storage';
import { publicCommand } from '../../src/http/server/shared';
import { messageResponse } from '../../src/message-response';

test('public history rejects retired processing commands and decisions rather than projecting them as ordinary input', () => {
  const original = {
    id: 'request',
    originStoreId: 'store',
    sessionId: 's',
    subjectId: 'owner',
    status: 'applied',
    request: { kind: 'run.start', content: 'ordinary input' },
    receipt: { runId: 'run' },
  };
  for (const kind of [
    'human.input',
    'human.input.decision',
    'job.report.continue',
    'job.report.qualification',
  ]) {
    const command = { ...original, kind } as unknown as CommandRecord;
    expect(() => publicCommand(command)).toThrow('input_processing_removed');
  }
  for (const kind of ['run.start', 'input.steer', 'input.follow_up']) {
    for (const field of [
      'inputCommandId',
      'humanInputCommandId',
      'decisionCommandId',
      'businessCommandId',
      'continuationRunId',
    ]) {
      const command = {
        ...original,
        kind,
        receipt: { ...original.receipt, [field]: 'legacy' },
      } as unknown as CommandRecord;
      expect(() => publicCommand(command)).toThrow('input_processing_removed');
      expect(command.receipt).toEqual({ runId: 'run', [field]: 'legacy' });
    }
  }
});

test('old input metadata cannot be projected as an ordinary message', () => {
  const message = {
    id: 'message',
    role: 'user',
    content: 'input',
    humanInput: { inputCommandId: 'raw' },
  } as unknown as MessageRecord;
  expect(() => messageResponse(message)).toThrow('input_processing_removed');
});
