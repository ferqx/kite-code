import { expect, test } from 'bun:test';
import { traceEventViewSchema, trajectoryDiagnosticSchema } from '@kite-ai/trajectory';
import type { SqliteOperations } from '../../../src/storage/sqlite/operations';
import { jobDiagnostic } from '../../../src/storage/sqlite/trajectory-diagnostics';

function capture(payload: unknown, verified = true, gap = false) {
  const db = {
    rows: () => [{ body: JSON.stringify(payload), is_gap: gap ? 1 : 0 }],
  } as unknown as SqliteOperations;
  const capability = verified
    ? { kind: 'job', desktopApplication: 'private-bundle', macosGuiShell: true }
    : {};
  return jobDiagnostic(db, {
    id: 'original',
    adapter_id: 'shell.command',
    state: 'failed',
    output_seq: 1,
    intent_json: JSON.stringify({ command: '"$KITE_AGENT_DESKTOP" click --app private' }),
    dispatch_authorization_json: JSON.stringify({
      grant: { grantId: 'private-grant' },
      snapshot: { data: { current: { data: { mode: 'auto', capability } } } },
    }),
    result_json: JSON.stringify({ details: { exitCode: 1 } }),
  });
}
test('desktop receipts distinguish actual failure boundaries without copying text', () => {
  for (const [reason, stage] of [
    ['editor_content_changed', 'verify'],
    ['file_metadata_changed', 'validate'],
    ['interface_changed', 'validate'],
    ['native_save_unconfirmed', 'verify'],
    ['window_changed', 'target'],
  ] as const) {
    const diagnostic = capture({
      reason,
      attempted: false,
      advice: 'private-body',
      window: 'private-name',
    });
    expect(diagnostic).toMatchObject({
      stage,
      reason,
      attempted: false,
      adapter: 'desktop',
      authorization: 'reused',
      exitCode: 1,
    });
    expect(JSON.stringify(diagnostic)).not.toContain('private');
    expect(trajectoryDiagnosticSchema.safeParse(diagnostic).success).toBe(true);
  }
  const counts = capture({ buttons: ['private text'], fields: [{ value: 'private value' }] });
  expect(counts).toMatchObject({ buttons: 1, fields: 1 });
  expect(JSON.stringify(counts)).not.toContain('private');
  expect(capture({ reason: 'private reason' })?.reason).toBeUndefined();
  expect(capture({ reason: 'interface_changed' }, false)?.reason).toBeUndefined();
  expect(capture({ error: { code: 'INVALID_ARGS', message: 'private' } }, false)?.reason).toBe(
    'invalid_arguments',
  );
  expect(capture({ reason: 'interface_changed' }, true, true)?.reason).toBe('missing_output');
  expect(capture({ reason: 'interface_changed', message: 'x'.repeat(35000) })?.reason).toBe(
    'missing_output',
  );
  expect(trajectoryDiagnosticSchema.safeParse({ ...capture({}), body: 'private' }).success).toBe(
    false,
  );
  expect(
    traceEventViewSchema.options.find((item) => item.shape.kind.value === 'job')!.shape.attributes
      .shape,
  ).not.toHaveProperty('diagnostic');
});
test('native operation failures preserve only bounded recovery evidence', () => {
  const job = capture({
    reason: 'stale_reference',
    operation: 'click',
    retry: 'safe',
    delivery: 'not_delivered',
    message: 'private',
  });
  expect(job).toMatchObject({
    stage: 'target',
    operation: 'click',
    retry: 'safe',
    delivery: 'not_delivered',
  });
  expect(JSON.stringify(job)).not.toContain('private');
  expect(capture({ reason: 'saved_content_mismatch' })).toMatchObject({
    stage: 'verify',
    verification: 'unconfirmed',
  });
  expect(capture({ retry: 'private', operation: 'private' })?.operation).toBeUndefined();
});
