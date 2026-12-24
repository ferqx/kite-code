import { expect, test } from 'bun:test';
import type { ModelMessage } from '@kite-ai/ai';
import { shortenSummaryHistory } from '../../../src/compression-window';
import { markBudgetedToolPresentation } from '../../../src/context-estimate';
import { modelExecutionId } from '../../../src/model-identifier';
import { SessionPrefix } from '../../../src/runtime/session-prefix';
import {
  applyToolHistory,
  optimizationFits,
  optimizeToolHistory,
} from '../../../src/runtime/tool-history-optimization';

test('only adopt a batch with enough savings and headroom after the safety buffer', () => {
  expect(optimizationFits(52000, 48768, 37530, 0)).toBe(false);
  expect(optimizationFits(54000, 54000, 37801, 0)).toBe(false);
  expect(optimizationFits(54000, 54000, 37800, 0)).toBe(true);
  expect(optimizationFits(54000, 62000, 39500, 1001)).toBe(false);
  expect(optimizationFits(54000, 62000, 39500, 1000)).toBe(true);
  expect(optimizationFits(6000, 6000, 4100, 0)).toBe(false);
  expect(optimizationFits(800000, 800000, 770000, 0)).toBe(false);
  // Fractional savings round up, while available headroom rounds down.
  expect(optimizationFits(10001, 10001, 7001, 0)).toBe(false);
  expect(optimizationFits(10001, 10001, 7000, 500)).toBe(true);
  expect(optimizationFits(10001, 10001, 7000, 501)).toBe(false);
  expect(optimizationFits(6000, 6000, 3953, 0)).toBe(false);
  expect(optimizationFits(6000, 6000, 3952, 0)).toBe(true);
});

function batch(id: string, content: string): ModelMessage[] {
  return [
    { role: 'assistant', content: '', toolCalls: [{ id, name: 'fixture', arguments: '{}' }] },
    { role: 'tool', content, toolCallId: id, sourceIds: [id] },
  ];
}

test('a receipt projection can cap but never inflate the estimated token saving', () => {
  // A 10k waterline requires 3k net savings including replacement references.
  expect(optimizationFits(10000, 11000, 7000, 0, 9999)).toBe(false);
  expect(optimizationFits(10000, 11000, 7000, 0, 10000)).toBe(true);
  expect(optimizationFits(10000, 9999, 7000, 0, 11000)).toBe(false);
  expect(optimizationFits(10000, 10000, 7000, 501, 11000)).toBe(false);
  expect(optimizationFits(10000, 10000, 7000, 500, 11000)).toBe(true);
});

function read(id: string, first: number, text: string, path = 'target') {
  const last = first + text.trimEnd().split('\n').length - 1;
  return batch(
    id,
    'Read "' +
      path +
      '"; from_line=' +
      first +
      '; lines=' +
      first +
      '-' +
      last +
      '/200; next_line=' +
      (last + 1) +
      '; selected window only.\nbase_ref="base-' +
      id +
      '"\nexecution_id: "' +
      modelExecutionId(id) +
      '"\nContent (' +
      Buffer.byteLength(text) +
      ' UTF-8 bytes; starts on next line):\n' +
      text,
  );
}
const common = 'header 中文 🛠\r\n'.repeat(60);
const signal = new AbortController().signal;
const reads = new Map(['a', 'b', 'c', 'd', 'e'].map((id) => [id, 'read'] as const));

const output = Array.from({ length: 70 }, (_, n) => `src/模块-${n}.ts:1:match`).join('\r\n');
function shell(id: string, session: number, patch: Record<string, unknown> = {}) {
  return batch(
    id,
    JSON.stringify({
      execution_id: id,
      session_id: session,
      status: 'succeeded',
      terminal: true,
      exit_code: 0,
      has_more: false,
      output,
      guidance: 'complete ' + id,
      ...patch,
    }),
  );
}
const shellKinds = new Map(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => [id, 'shell'] as const));

test('exact shell outputs retain identities, recent batches and a direct target across summary and restore', () => {
  const original = [
    ...shell('a', 1),
    ...shell('b', 2),
    ...shell('c', 3),
    ...shell('d', 4),
    ...shell('e', 5),
  ];
  const changes = optimizeToolHistory(original, shellKinds, signal);
  expect([...changes.keys()].sort()).toEqual(['a', 'b']);
  const saved = applyToolHistory(original, changes);
  for (const i of [1, 3])
    expect(JSON.parse(saved[i]!.content)).toEqual({
      ...JSON.parse(original[i]!.content),
      output: '[Identical output retained in Shell session_id=3]',
    });
  expect(saved.slice(4)).toEqual(original.slice(4));
  const prefix = new SessionPrefix();
  prefix.remember(structuredClone(saved));
  const restored = prefix.append(original, original, undefined, shellKinds, signal);
  expect(restored).toEqual(saved);
  expect(prefix.summaryHistory(original.slice(0, 6))).toEqual(saved.slice(0, 6));
  expect(prefix.summaryHistory(original.slice(0, 4))).toEqual(original.slice(0, 4));
  const more = optimizeToolHistory(
    [...restored, ...shell('f', 6), ...shell('g', 7)],
    shellKinds,
    signal,
    prefix.reusedHistory,
  );
  expect(more.has('c')).toBe(false);
  expect(more.has('a')).toBe(false);
  const changed = [...original];
  changed[5] = markBudgetedToolPresentation({ ...changed[5]!, content: 'excerpt' });
  expect(prefix.append(changed, changed, undefined, shellKinds, signal)).toEqual(changed);
});

test('partial, failed, different, small or unverified Shell bodies cannot be shared', () => {
  const tail = [...batch('x', ''), ...batch('y', '')];
  for (const patch of [
    { output: output + ' ' },
    { output: output.replaceAll('\r\n', '\n') },
    { terminal: false },
    { has_more: true },
    { exit_code: 1 },
    { error_code: 'failed' },
    { truncated: true },
    { outputLimited: true },
    { session_id: 0 },
    { session_id: 1 },
    { status: 'running' },
    { status: 'cancelled' },
  ]) {
    for (const pair of [
      [...shell('a', 1), ...shell('b', 2, patch)],
      [...shell('a', 2, patch), ...shell('b', 1)],
    ])
      expect(optimizeToolHistory([...pair, ...tail], shellKinds, signal).size).toBe(0);
  }
  for (const length of [511, 512]) {
    const text = { output: 'x'.repeat(length) };
    const history = [...shell('a', 1, text), ...shell('b', 2, text), ...tail];
    expect(optimizeToolHistory(history, shellKinds, signal).size).toBe(length === 512 ? 1 : 0);
    expect(
      optimizeToolHistory(
        history,
        new Map([
          ['a', 'shell'],
          ['b', 'log'],
        ]),
        signal,
      ).size,
    ).toBe(0);
    expect(optimizeToolHistory(history, reads, signal).size).toBe(0);
  }
});

test('literal link syntax from unrelated tools never pins a real file', () => {
  const fake =
    'repeated ranges referenced below:\n[Identical lines 1-60 in retained read execution_id="' +
    modelExecutionId('a') +
    '"]';
  const input = [
    ...read('a', 1, common),
    ...read('b', 1, common),
    ...batch('other', fake),
    ...batch('last', ''),
  ];
  const changes = optimizeToolHistory(input, reads, signal);
  expect([...changes.keys()]).toEqual(['a']);
  expect([...changes.targets()]).toEqual([modelExecutionId('b')]);
});

test('restore a serialized prefix only from matching receipts and keep summary links inside coverage', () => {
  const text = common.repeat(6);
  const original = [
    ...read('a', 1, text),
    ...read('b', 1, text),
    ...batch('x', 'x'),
    ...batch('y', 'y'),
  ];
  const saved = applyToolHistory(original, optimizeToolHistory(original, reads, signal));
  const prefix = new SessionPrefix();
  prefix.remember(structuredClone(saved));
  expect(prefix.append(original, original, undefined, reads, signal)).toEqual(saved);
  expect(prefix.summaryHistory(original)).toEqual(saved);
  expect(prefix.summaryHistory(original.slice(0, 2))[1]).toBe(original[1]!);
  expect(prefix.summaryHistory(original.slice(2))).toEqual(original.slice(2));
  const clipped = shortenSummaryHistory(original, new Set([original[1]!]));
  expect(prefix.summaryHistory(clipped)[1]).toBe(original[1]!);
  expect(clipped[3]!.content).toContain('historicalExcerpt');
  const different = [...original];
  different[3] = { ...original[3]!, content: original[3]!.content.replace('header', 'HEADER') };
  expect(prefix.append(different, different, undefined, reads, signal)[1]).toBe(original[1]!);
  expect(prefix.summaryHistory(different)).toEqual(different);
  expect(prefix.reusedHistory.targets().size).toBe(0);
  expect(original[1]!.content).toContain(text);
});

test('an old log fold survives a summary without a file target and fabricated changes are rejected', () => {
  const log = JSON.stringify({
    status: 'succeeded',
    terminal: true,
    has_more: false,
    exit_code: 0,
    output: 'done\n'.repeat(200),
  });
  const input = [...batch('a', log), ...batch('b', ''), ...batch('c', ''), ...batch('d', '')];
  const kinds = new Map([['a', 'log'] as const]);
  const saved = applyToolHistory(input, optimizeToolHistory(input, kinds, signal));
  const prefix = new SessionPrefix();
  prefix.remember(saved);
  prefix.append(input, input, undefined, kinds, signal);
  expect(prefix.summaryHistory(input.slice(0, 2))[1]!.content).toContain('repeated 199 more times');
  prefix.remember(
    saved.map((m) => (m === saved[1] ? { ...m, content: m.content.replace('199', '198') } : m)),
  );
  expect(prefix.append(input, input, undefined, kinds, signal)[1]).toBe(input[1]!);
  expect(prefix.summaryHistory(input)[1]).toBe(input[1]!);
});

test('cancelling a partially scanned batch leaves evidence and the next attempt intact', () => {
  const input = [...reads.keys()].flatMap((id) => read(id, 1, common));
  const original = structuredClone(input);
  const controller = new AbortController();
  const reason = new Error('cancelled during optimization');
  const visited: string[] = [];
  // The scan runs synchronously. Interrupt on lookup of the oldest receipt,
  // after the fourth newest receipt has already qualified for replacement.
  class InterruptingReads extends Map<string, 'read'> {
    override get(id: string) {
      visited.push(id);
      if (id === 'a') controller.abort(reason);
      return super.get(id);
    }
  }
  expect(() => optimizeToolHistory(input, new InterruptingReads(reads), controller.signal)).toThrow(
    reason,
  );
  expect(visited).toEqual(['e', 'd', 'c', 'b', 'a']);
  expect(input).toEqual(original);
  expect(() => optimizeToolHistory(input, reads, controller.signal)).toThrow(reason);
  const retry = optimizeToolHistory(input, reads, new AbortController().signal);
  expect([...retry.keys()].sort()).toEqual(['a', 'b']);
  expect(retry).toEqual(optimizeToolHistory(original, reads, signal));
  const applied = applyToolHistory(input, retry);
  expect(optimizeToolHistory(applied, reads, signal).size).toBe(0);
  expect(input).toEqual(original);
});

test('three complete parallel batches retain all results, calls, steering and tool identities', () => {
  const kinds = new Map<string, 'read' | 'log'>();
  const input: ModelMessage[] = [{ role: 'system', content: 'retain the original system text' }];
  const log = JSON.stringify({
    status: 'succeeded',
    terminal: true,
    has_more: false,
    exit_code: 0,
    output: 'progress\n'.repeat(120),
  });
  for (const id of ['a', 'b', 'c', 'd']) {
    kinds.set(id, 'read');
    kinds.set(`log-${id}`, 'log');
    const file = read(id, 1, common);
    const shell = batch(`log-${id}`, log);
    input.push(
      {
        role: 'assistant',
        content: 'parallel step',
        toolCalls: [...file[0]!.toolCalls!, ...shell[0]!.toolCalls!],
      },
      file[1]!,
      shell[1]!,
      { role: 'user', content: `steer-${id}`, sourceIds: [id] },
      { role: 'assistant', content: 'no tool calls' },
    );
  }
  const changes = optimizeToolHistory(input, kinds, signal);
  expect([...changes.keys()].sort()).toEqual(['a', 'log-a']);
  const result = applyToolHistory(input, changes);
  expect(result).toHaveLength(input.length);
  for (const [index, message] of input.entries()) {
    if (index === 2 || index === 3) {
      expect(result[index]).toEqual({ ...message, content: changes.get(message.sourceIds![0]!)! });
    } else expect(result[index]).toBe(message);
  }
});

test('old differences survive two independent retained ranges and a later excerpt of either target', () => {
  const tail = '第二段内容\n'.repeat(100);
  const original = [
    ...read('a', 1, `${common}old value\n${tail}`),
    ...read('b', 1, `${common}new value\n`),
    ...read('c', 62, tail),
    ...batch('other', 'unrelated'),
  ];
  const changes = optimizeToolHistory(original, reads, signal);
  const compact = applyToolHistory(original, changes);
  expect(changes.references.get('a')).toEqual([
    { target: modelExecutionId('b'), first: 1, last: 60 },
    { target: modelExecutionId('c'), first: 62, last: 161 },
  ]);
  expect(compact[1]!.content).toContain('old value\n');
  expect(compact[1]!.content).not.toContain('new value');
  expect(compact[3]!.content).toContain('new value');
  const summaryPrefix = new SessionPrefix();
  summaryPrefix.remember(compact);
  summaryPrefix.append(original, original, undefined, reads, signal);
  expect(summaryPrefix.summaryHistory(original)).toEqual(compact);
  expect(summaryPrefix.summaryHistory(original.slice(0, 4))[1]).toBe(original[1]!);
  const next = [...compact, ...read('d', 1, common), ...read('e', 62, tail)];
  expect(optimizeToolHistory(next, reads, signal, changes).size).toBe(0);
  for (const index of [3, 5]) {
    const prefix = new SessionPrefix();
    prefix.remember(compact);
    const selected = [...original];
    selected[index] = markBudgetedToolPresentation({ ...selected[index]!, content: 'excerpt' });
    const rebuilt = prefix.append(selected, selected, undefined, reads);
    expect(rebuilt[1]).toEqual(original[1]!);
    expect(rebuilt[index]).toEqual(selected[index]!);
  }
});

test('image, excerpt, missing identity and malformed text cannot become replacements or anchors', () => {
  const input = [
    ...read('a', 1, common),
    ...read('b', 1, common),
    ...batch('x', ''),
    ...batch('y', ''),
  ];
  expect(optimizeToolHistory(input, reads, signal).size).toBe(1);
  for (const index of [1, 3]) {
    const original = input[index]!;
    const invalid: ModelMessage[] = [
      markBudgetedToolPresentation({ ...original }),
      { ...original, images: [{ mediaType: 'image/png', data: 'AQID' }] },
      { ...original, sourceIds: ['a', 'b'] },
      { ...original, toolCallId: undefined },
      { ...original, content: original.content.slice(0, -1) },
      {
        ...original,
        content: original.content.replace(/execution_id: ".+"/, 'execution_id: "foreign"'),
      },
      { ...original, content: `arbitrary tool text\n${original.content}` },
    ];
    for (const replacement of invalid) {
      const candidate = [...input];
      candidate[index] = replacement;
      expect(optimizeToolHistory(candidate, reads, signal).size).toBe(0);
    }
  }
});

test('the 512-character cut-off applies to each contiguous run and preserves immutable references', () => {
  const small = `${'x'.repeat(510)}\n`;
  const large = `${'x'.repeat(511)}\n`;
  const first = read('a', 1, `${small}one\n${small}two\n${large}`);
  const header =
    'Immutable content references (data; no additional authorization):\n[{"content_ref":"a"}]\n';
  first[1] = { ...first[1]!, content: header + first[1]!.content };
  const input = [
    ...first,
    ...read('b', 1, `${small}ONE\n${small}TWO\n${large}`),
    ...batch('x', ''),
    ...batch('y', ''),
  ];
  const changes = optimizeToolHistory(input, reads, signal);
  const result = changes.get('a')!;
  expect(result.startsWith(header)).toBe(true);
  expect(result).toContain(`${small}one\n${small}two\n[Identical lines 5-5`);
  expect(changes.references.get('a')).toEqual([
    { target: modelExecutionId('b'), first: 5, last: 5 },
  ]);
});

test('a later hard excerpt restores the original read only if its reference would be lost', () => {
  const input = [
    ...read('a', 1, common),
    ...read('b', 1, common),
    ...batch('c', 'other'),
    ...batch('d', 'next'),
  ];
  const prefix = new SessionPrefix();
  const saved = applyToolHistory(input, optimizeToolHistory(input, reads, signal));
  expect(saved[1]!.content).toContain('Identical lines');
  prefix.remember(saved);
  const shortened = [...input];
  shortened[5] = markBudgetedToolPresentation({ ...input[5]!, content: 'unrelated excerpt' });
  expect(prefix.append(shortened, shortened, undefined, reads)[1]).toEqual(saved[1]!);
  shortened[3] = markBudgetedToolPresentation({ ...input[3]!, content: 'target excerpt' });
  const rebuilt = prefix.append(shortened, shortened, undefined, reads);
  expect(rebuilt[1]).toEqual(input[1]!);
  expect(rebuilt[3]).toEqual(shortened[3]!);
});

test('only equal aligned ranges reference a retained read, keeping edits, provenance and the last three batches', () => {
  const input = [
    ...read('a', 1, `old\n${common}old tail\n`),
    ...read('b', 2, `${common}changed\n`),
    ...read('c', 2, `${common}changed\n`),
    ...read('d', 2, `${common}changed\n`),
  ];
  const changes = optimizeToolHistory(input, reads, signal);
  expect([...changes.keys()]).toEqual(['a']);
  const result = applyToolHistory(input, changes);
  expect(result[1]!.content).toContain('base_ref="base-a"');
  expect(result[1]!.content).toContain('old\n[Identical lines 2-61');
  expect(result[1]!.content).toContain('old tail\n');
  expect(result[1]!.content).toContain(modelExecutionId('b'));
  expect(result.slice(2)).toEqual(input.slice(2));
  expect(input[1]!.content).toContain(common);
  const more = optimizeToolHistory([...result, ...read('e', 2, common)], reads, signal, changes);
  expect(more.has('b')).toBe(false);
  expect(more.has('a')).toBe(false);
});

test('different paths, non-overlapping ranges and unverified tools never supply matching evidence', () => {
  const input = [
    ...read('a', 1, common),
    ...read('b', 61, common),
    ...read('c', 1, common, 'elsewhere'),
    ...read('unknown', 1, common),
  ];
  expect(optimizeToolHistory(input, reads, signal).size).toBe(0);
});

test('only completed successful logs fold repeated lines and retain distinct output and exit details', () => {
  const log = {
    status: 'succeeded',
    terminal: true,
    has_more: false,
    exit_code: 0,
    session_id: 7,
    output: `${'progress\n'.repeat(150)}done\n`,
  };
  const tail = [...batch('b', ''), ...batch('c', ''), ...batch('d', '')];
  const changes = (value: typeof log) =>
    optimizeToolHistory(
      [...batch('a', JSON.stringify(value)), ...tail],
      new Map([['a', 'log']]),
      signal,
    );
  expect(JSON.parse(changes(log).get('a')!)).toEqual({
    ...log,
    output: 'progress\n[Previous output line repeated 149 more times]\ndone\n',
  });
  for (const patch of [
    { exit_code: 1 },
    { has_more: true },
    { terminal: false },
    { status: 'failed' },
    { status: 'cancelled' },
    { status: 'outcome_unknown' },
    { error_code: 'stopped' },
  ])
    expect(changes({ ...log, ...patch }).size).toBe(0);
});

test('log folding counts exact contiguous repetitions, keeps metadata and is stable on replay', () => {
  const receipt = {
    status: 'succeeded',
    terminal: true,
    has_more: false,
    exit_code: 0,
    session_id: 19,
    execution_id: 'shell-19',
    guidance: 'All retained output has been delivered.',
    output: `${'x\n'.repeat(256)}warning\r\n${'x\n'.repeat(257)}x`,
  };
  const input = [
    ...batch('log', JSON.stringify(receipt)),
    ...batch('b', ''),
    ...batch('c', ''),
    ...batch('d', ''),
  ];
  const kinds = new Map([['log', 'log'] as const]);
  const result = applyToolHistory(input, optimizeToolHistory(input, kinds, signal));
  expect(JSON.parse(result[1]!.content)).toEqual({
    ...receipt,
    output: `${'x\n'.repeat(256)}warning\r\nx\n[Previous output line repeated 256 more times]\nx`,
  });
  expect(optimizeToolHistory(result, kinds, signal).size).toBe(0);
  const malformed = [...input];
  malformed[1] = { ...input[1]!, content: input[1]!.content.slice(0, -1) };
  expect(optimizeToolHistory(malformed, kinds, signal).size).toBe(0);
  expect(optimizeToolHistory(input, new Map([['log', 'read']]), signal).size).toBe(0);
});
