import { expect, test } from 'bun:test';
import type { ModelMessage } from '@kite-ai/ai';
import {
  confirmedInlineImageInput,
  confirmedInlineToolImages,
} from '../../../src/compression-window';
import type { ContextTokenBaseline } from '../../../src/context-estimate';
import type { ExecutionRecord, RunRecord } from '../../../src/storage/types';

const image = { mediaType: 'image/png' as const, data: 'aGVsbG8=' };
const result: ModelMessage = {
  role: 'tool',
  content: 'image',
  toolCallId: 'call-1',
  sourceIds: ['tool-1'],
  images: [image],
};
const summary: ModelMessage = {
  role: 'user',
  content: 'Previous checkpoint',
  sourceIds: ['compression-1'],
};
const run = {
  id: 'r',
  originStoreId: 'store',
  sessionId: 's',
  contextSelectionId: 'selection',
} as RunRecord;
const prior = {
  id: 'm',
  kind: 'model',
  status: 'succeeded',
  runId: 'r',
  originStoreId: 'store',
  sessionId: 's',
  definitionId: 'model',
} as ExecutionRecord;
const baseline: ContextTokenBaseline = {
  executionId: 'm',
  inputTokens: 100,
  request: { modelId: 'model', messages: [summary, result], tools: [] },
};
test('inline tool image delivery requires exact successful current-epoch receipt, source, call and member', () => {
  const get = (
    receipt: ExecutionRecord | undefined = prior,
    active = run,
    selection = 'selection',
    summaries: readonly ModelMessage[] = [summary],
    proof: ContextTokenBaseline | undefined = baseline,
  ) => confirmedInlineImageInput(proof, receipt, active, 's', selection, summaries);
  const delivered = get();
  expect(delivered).toEqual(baseline.request.messages);
  expect(confirmedInlineToolImages(result, delivered)).toBe(true);
  expect(confirmedInlineToolImages({ ...result, sourceIds: ['tool-2'] }, delivered)).toBe(false);
  expect(confirmedInlineToolImages({ ...result, toolCallId: 'call-2' }, delivered)).toBe(false);
  expect(
    confirmedInlineToolImages(
      { ...result, images: [{ ...image, mediaType: 'image/jpeg' }] },
      delivered,
    ),
  ).toBe(false);
  expect(
    confirmedInlineToolImages({ ...result, images: [{ ...image, data: 'd29ybGQ=' }] }, delivered),
  ).toBe(false);
  expect(confirmedInlineToolImages({ ...result, images: [image, image] }, delivered)).toBe(false);
  expect(confirmedInlineToolImages({ ...result, role: 'user' }, delivered)).toBe(false);
  expect(confirmedInlineToolImages(result, [result, result])).toBe(false);
  for (const receipt of [
    { ...prior, status: 'failed' as const },
    { ...prior, status: 'cancelled' as const },
    { ...prior, runId: 'other' },
    { ...prior, originStoreId: 'other' },
    { ...prior, definitionId: 'other' },
    { ...prior, sessionId: 'other' },
  ]) {
    expect(get(receipt)).toBeUndefined();
  }
  expect(get(prior, { ...run, contextSelectionId: 'changed' })).toBeUndefined();
  expect(get(prior, run, 'selection', [])).toBeUndefined();
  expect(
    get(prior, run, 'selection', [
      { ...summary, content: 'Changed checkpoint', sourceIds: ['compression-2'] },
    ]),
  ).toBeUndefined();
  expect(
    get(prior, run, 'selection', [summary], {
      ...baseline,
      executionId: 'forged',
    }),
  ).toBeUndefined();
  expect(
    confirmedInlineImageInput(undefined, prior, run, 's', 'selection', [summary]),
  ).toBeUndefined();
  expect(confirmedInlineToolImages(result, undefined)).toBe(false);
});
