import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { existsSync, rmdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { measure } from '../../scripts/context-calibration/measure';
import { fit } from '../../scripts/context-calibration/prior';
import { openCalibration } from '../../scripts/context-calibration/store';

const request = {
  modelId: 'custom',
  tools: [],
  messages: [{ role: 'user' as const, content: '示例 text_123, '.repeat(500) }],
};
const sample = measure({ request });
const input = { ...sample, profile: 'a'.repeat(64), start: 1 };
const prior = fit([{ ...sample, root: 1, actual: sample.raw }]);
test('a missing usage stream discards even supplied history measurements', () => {
  const baseline = { executionId: 'x', inputTokens: 123456, request };
  const request2 = {
    ...request,
    messages: [
      ...request.messages,
      { role: 'assistant' as const, sourceIds: ['x'], content: 'ok' },
    ],
  };
  const options = { request: request2, baseline, measuredOutputs: new Map([['x', 55555]]) };
  expect(measure(options).measured).toBe(123456);
  expect(measure(options, true)).toEqual(measure({ request: request2 }, true));
});
test('calibration survives reopen, deduplicates receipts and separates stores and profiles', () => {
  const root = temporaryDirectory('kite-calibration-');
  try {
    const path = join(root, 'state.sqlite');
    let db = openCalibration(path, 's', prior);
    const first = db.forecast(input);
    expect(first.fallback).toBe(true);
    expect(first.settle(sample.raw + 150, 2, true)).toBe(true);
    expect(first.settle(sample.raw + 150, 2, true)).toBe(false);
    const next = { ...input, start: 3 };
    const value = db.forecast(next).value;
    db.close();
    db = openCalibration(path, 's', prior);
    try {
      const after = db.forecast(next);
      expect(after.count).toBe(1);
      expect(after.value).toBe(value);
      expect(after.decision).toBe(value + after.buffer);
      expect(after.buffer).toBeGreaterThan(0);
      expect(db.forecast(input).reason).toBe('unavailable');
      expect(db.forecast({ ...next, profile: 'b'.repeat(64) }).count).toBe(0);
      expect(db.forecast({ ...next, profile: undefined }).settle(sample.raw, 4, true)).toBe(false);
      expect(db.forecast({ ...next, unreliable: true }).settle(sample.raw, 4, true)).toBe(false);
      expect(after.settle(sample.raw, 4, false)).toBe(false);
      expect(after.settle(NaN, 4, true)).toBe(false);
      expect(after.settle(sample.raw, 3, true)).toBe(false);
      expect(db.forecast({ ...next, newImage: true }).settle(sample.raw, 4, true)).toBe(false);
    } finally {
      db.close();
    }
    const other = openCalibration(path, 'other', prior);
    expect(other.forecast(next).count).toBe(0);
    other.close();
    const raw = new Database(path);
    const query = raw.prepare('select * from calibration');
    const payload = JSON.stringify(query.all());
    query.finalize();
    expect(payload).not.toContain('示例');
    expect(payload).not.toContain(input.profile);
    raw.exec("update calibration set data='{}'");
    raw.close();
    const broken = openCalibration(path, 's', prior);
    const safe = broken.forecast(next);
    expect(safe.fallback).toBe(true);
    expect(safe.reason).toBe('unavailable');
    expect(safe.settle(sample.raw, 4, true)).toBe(false);
    broken.close();
  } finally {
    const database = join(root, 'state.sqlite');
    if (existsSync(database)) unlinkSync(database);
    rmdirSync(root);
  }
});
test('repeated chunks contribute the same features as equally shaped distinct chunks', () => {
  const project = (unique: boolean) =>
    measure({
      request: {
        ...request,
        messages: [
          {
            role: 'user',
            content: Array.from(
              { length: 1000 },
              (_, i) =>
                'word '.repeat(204) +
                (unique
                  ? String.fromCharCode(
                      97 + Math.floor(i / 676),
                      97 + (Math.floor(i / 26) % 26),
                      97 + (i % 26),
                      100,
                    )
                  : 'abcd'),
            ).join(''),
          },
        ],
      },
    });
  const repeated = project(false);
  expect(repeated.f[0]).toBe(820000);
  expect(repeated).toEqual(project(true));
});
