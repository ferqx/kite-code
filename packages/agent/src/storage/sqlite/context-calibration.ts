import { createHash } from 'node:crypto';
import {
  type CalibrationSample,
  type CalibrationState,
  emptyState,
  recordReceipt,
  validState,
} from '../../context-calibration/estimate';
import type { Json } from '../types';
import type { SqliteOperations } from './operations/core';

const checksum = (key: string, data: string) =>
  createHash('sha256').update(key).update(data).digest('hex');

export function readCalibration(db: SqliteOperations, key: string): CalibrationState | undefined {
  if (!/^[a-f0-9]{64}$/.test(key)) return;
  const row = db.row(
    'SELECT state_json,checksum FROM context_calibration WHERE profile_digest=?',
    key,
  );
  if (
    !row ||
    typeof row.state_json !== 'string' ||
    row.state_json.length > 65536 ||
    checksum(key, row.state_json) !== row.checksum
  )
    return;
  try {
    const state = JSON.parse(row.state_json) as CalibrationState;
    return validState(state) ? state : undefined;
  } catch {
    return;
  }
}

// finishExecution already fences duplicate, stale and cancelled results in its write transaction.
export function learnAtSettlement(
  db: SqliteOperations,
  { key, measurement }: CalibrationSample,
  result: Json,
) {
  const actual = (result as { usage?: { inputTokens?: number } } | null)?.usage?.inputTokens;
  if (!/^[a-f0-9]{64}$/.test(key)) return;
  const state = readCalibration(db, key) ?? emptyState();
  if (!recordReceipt(state, measurement, actual) || !validState(state)) return;
  const data = JSON.stringify(state);
  db.run(
    'INSERT INTO context_calibration(profile_digest,state_json,checksum) VALUES(?,?,?) ON CONFLICT(profile_digest) DO UPDATE SET state_json=excluded.state_json,checksum=excluded.checksum',
    key,
    data,
    checksum(key, data),
  );
}
