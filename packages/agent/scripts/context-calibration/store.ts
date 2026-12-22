import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import {
  emptyState as init,
  learn,
  forecast as predict,
  type CalibrationState as State,
  validState as valid,
} from '../../src/context-calibration/estimate';
import type { Measurement } from './measure';

type RecordRow = { cursor: number; data: string; digest: string };
type Observation = Measurement & { profile?: string; start: number };

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export function openCalibration(file: string, store: string, prior: readonly number[]) {
  if (prior.length !== 28 || !prior.every(Number.isFinite)) throw Error('invalid prior');
  const db = new Database(file);
  db.exec(
    'pragma busy_timeout=3000;pragma synchronous=FULL;create table if not exists calibration (key text primary key, cursor integer not null, data text not null, digest text not null)',
  );
  // One cache per Store. The opaque profile digest must cover route, upstream model
  // and the frozen provider configuration. Replay receipts in completion cursor order.
  const scope = (id?: string) =>
    store && typeof id === 'string' && /^[0-9a-f]{64}$/.test(id)
      ? hash(JSON.stringify(['adaptive-3', store, id]))
      : null;
  const select = db.prepare<RecordRow, [string]>('select * from calibration where key=?');
  const upsert = db.prepare(
    'insert into calibration values(?,?,?,?) on conflict(key) do update set cursor=excluded.cursor,data=excluded.data,digest=excluded.digest where excluded.cursor>calibration.cursor',
  );
  function read(key: string | null): { state: State; cursor: number } {
    const r = key && select.get(key);
    if (!r) return { state: init(), cursor: 0 };
    if (hash(JSON.stringify([key, r.cursor, r.data])) !== r.digest)
      throw Error('invalid calibration digest');
    const state = JSON.parse(r.data) as State;
    if (!valid(state)) throw Error('invalid calibration state');
    return { state, cursor: r.cursor };
  }
  const update = db.transaction((key: string, end: number, sample: Measurement, actual: number) => {
    const { state, cursor } = read(key);
    if (end <= cursor) return false;
    if (!learn(state, sample, actual)) return false;
    const data = JSON.stringify(state);
    upsert.run(key, end, data, hash(JSON.stringify([key, end, data])));
    return true;
  });
  function forecast(r: Observation) {
    const { profile, raw, measured, base, f, start } = r,
      key = scope(profile);
    if (
      !Number.isSafeInteger(start) ||
      start <= 0 ||
      f.length !== 24 ||
      !f.every((n) => Number.isSafeInteger(n) && n >= 0) ||
      !Number.isSafeInteger(raw) ||
      !Number.isSafeInteger(measured) ||
      measured < 0 ||
      raw < measured ||
      !Number.isSafeInteger(r.cipher) ||
      r.cipher < 0 ||
      (r.unreliable && base)
    )
      throw Error('invalid observation');
    let state: State, reason: string | undefined;
    try {
      const record = read(key);
      if (record.cursor >= start) throw Error('future state');
      state = record.state;
    } catch {
      state = init();
      reason = 'unavailable';
    }
    const { count } = state;
    const fallback = !base && (!key || count === 0 || r.unreliable);
    const { value, buffer } = predict(r, state, prior);
    return {
      value,
      buffer,
      decision: value + buffer,
      count,
      fallback,
      reason,
      settle(actual: number, end: number, verified: boolean) {
        if (
          !key ||
          reason ||
          verified !== true ||
          r.unreliable ||
          r.newImage ||
          !Number.isSafeInteger(actual) ||
          actual < 0 ||
          !Number.isSafeInteger(end) ||
          end <= start
        )
          return false;
        return update.immediate(key, end, r, actual);
      },
    };
  }
  return {
    forecast,
    close: () => {
      select.finalize();
      upsert.finalize();
      db.close(true);
    },
  };
}
