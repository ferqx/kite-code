import { expect, test } from 'bun:test';
import { observeOwnerCheck } from '../../../src/storage/sqlite/owner-check';
import {
  isStorageRequestSettled,
  markStorageRequestSettled,
} from '../../../src/storage/transaction-state';
import { AgentError } from '../../../src/storage/types';
import {
  deserializeStorageError,
  isStorageTransactionUnconfirmed,
  markStorageTransactionUnconfirmed,
  serializeStorageError,
} from '../../../src/storage/worker/error';

test('Worker errors retain original code and both business/rollback causes as structured errors', () => {
  const business = new AgentError('business_failed', 'business');
  const rollback = new AgentError('rollback_failed', 'rollback');
  const original = Object.assign(
    new AggregateError([business, rollback], 'transaction', { cause: business }),
    { code: 'storage_transaction_unconfirmed' },
  );
  const decoded = deserializeStorageError(structuredClone(serializeStorageError(original)));
  expect(decoded).toBeInstanceOf(AggregateError);
  expect(decoded).toMatchObject({
    code: 'storage_transaction_unconfirmed',
    message: 'transaction',
    cause: { code: 'business_failed' },
    errors: [{ code: 'business_failed' }, { code: 'rollback_failed' }],
  });
  expect(deserializeStorageError(serializeStorageError(business))).toMatchObject({
    code: 'business_failed',
    message: 'business',
  });
});

test('Worker error serialization and decoding bound cycles, depth and aggregate fanout', () => {
  const cycle = new Error('cycle');
  cycle.cause = cycle;
  expect(serializeStorageError(cycle).cause?.code).toBe('storage_error_detail_limit');
  let deep: Error = new Error('leaf');
  for (let index = 0; index < 1000; index++) deep = new Error('level', { cause: deep });
  expect(JSON.stringify(serializeStorageError(deep)).length).toBeLessThan(2000);
  const wide = serializeStorageError(
    new AggregateError(
      Array.from({ length: 10000 }, () => new Error('child')),
      'wide',
    ),
  );
  expect(wide.errors!.length).toBeLessThanOrEqual(64);
  expect(wide.errors!.at(-1)?.code).toBe('storage_error_detail_limit');
  const record = {
    code: 'cyclic',
    message: 'record',
    cause: undefined as unknown as ReturnType<typeof serializeStorageError>,
  };
  record.cause = record;
  expect(deserializeStorageError(record).cause).toMatchObject({
    code: 'storage_error_detail_limit',
  });
});

test('only a genuine branded transaction fact survives Worker decoding as strict-close eligibility', () => {
  const fake = Object.assign(new AgentError('storage_transaction_unconfirmed'), {
    transactionUnconfirmed: true,
  });
  expect(isStorageTransactionUnconfirmed(fake)).toBe(false);
  expect(
    isStorageTransactionUnconfirmed(deserializeStorageError(serializeStorageError(fake))),
  ).toBe(false);
  const actual = markStorageTransactionUnconfirmed(
    new AgentError('storage_transaction_unconfirmed'),
  );
  expect(
    isStorageTransactionUnconfirmed(
      deserializeStorageError(structuredClone(serializeStorageError(actual))),
    ),
  ).toBe(true);
  const otherCleanup = new AggregateError(
    [actual, new Error('external cleanup unknown')],
    'cleanup',
  );
  expect(
    isStorageTransactionUnconfirmed(deserializeStorageError(serializeStorageError(otherCleanup))),
  ).toBe(false);
});

test('original request lifetime evidence survives Worker transfer without trusting an error property', () => {
  const fake = Object.assign(new AgentError('SQLITE_CONSTRAINT_TRIGGER'), { requestSettled: true });
  expect(isStorageRequestSettled(deserializeStorageError(serializeStorageError(fake)))).toBe(false);
  const ended = markStorageRequestSettled(new AgentError('SQLITE_CONSTRAINT_TRIGGER'));
  const decoded = deserializeStorageError(structuredClone(serializeStorageError(ended)));
  expect(decoded.code).toBe('SQLITE_CONSTRAINT_TRIGGER');
  expect(isStorageRequestSettled(decoded)).toBe(true);
  expect(isStorageTransactionUnconfirmed(decoded)).toBe(false);
  expect(
    isStorageRequestSettled(
      deserializeStorageError(serializeStorageError(new AggregateError([ended], 'outer failure'))),
    ),
  ).toBe(false);
});

test('SQLite owner mismatch keeps its exact denial and a path-free site across the Worker', () => {
  const mismatch = new Error('windows_acl_owner_mismatch');
  const denial = new Error('windows_path_security_denied', { cause: mismatch });
  let observed: unknown;
  try {
    observeOwnerCheck('format-publish', 'marker-temp', () => {
      throw denial;
    });
  } catch (error) {
    observed = error;
  }
  expect(observed).toBe(denial);
  const revived = deserializeStorageError(structuredClone(serializeStorageError(observed)));
  expect(revived).toMatchObject({
    message: 'windows_path_security_denied',
    cause: {
      message: 'windows_acl_owner_mismatch',
      cause: { message: 'sqlite_owner_check stage=format-publish object=marker-temp' },
    },
  });
  const unrelated = new Error('windows_path_security_denied', {
    cause: new Error('windows_other'),
  });
  expect(() =>
    observeOwnerCheck('after-open', 'wal', () => {
      throw unrelated;
    }),
  ).toThrow();
  expect((unrelated.cause as Error).cause).toBeUndefined();
});

test('SQLite diagnostic cannot replace a denial with an immutable cause', () => {
  const mismatch = new Error('windows_acl_owner_mismatch');
  Object.defineProperty(mismatch, 'cause', { value: undefined });
  const denial = new Error('windows_path_security_denied', { cause: mismatch });
  let observed: unknown;
  try {
    observeOwnerCheck('after-open', 'wal', () => {
      throw denial;
    });
  } catch (error) {
    observed = error;
  }
  expect(observed).toBe(denial);
});
