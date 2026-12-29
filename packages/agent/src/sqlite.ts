import { createHash } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { canonicalJson } from './json';
import {
  acquireExistingSharedFileLock,
  acquireFileLock,
  type FileLock,
  LockBusyError,
} from './platform/locks';
import { NodeWorker } from './platform/process/node-worker';
import { createOwnedWorker, ownedWorkerAssets } from './platform/process/owned-worker';
import { acquireProfileAccess, acquireSessionLock, type ProfileOptions } from './platform/profile';
import { initializeDefaultSqliteEngine } from './sqlite-engine';
import type { ConversationReadLanes, ModelPartialLane, Store } from './storage/port';
import {
  AgentError,
  type JobRecoveryLease,
  type Json,
  type OwnerRef,
  type RunResumeLease,
} from './storage/types';
import { deserializeStorageError, isStorageTransactionUnconfirmed } from './storage/worker/error';
import { storeMethods } from './storage/worker/protocol';
import { createReadHost, remoteReader } from './storage/worker/read-host';

import type { DbTiming } from './storage/worker/timing';

export type { ReaderAttachment } from './storage/worker/read-host';
export { remoteReader };
export function createDesktopReadHost() {
  return createReadHost(sqliteStorageAssets().worker.href);
}

export { shouldCheckpointModel } from './model-checkpoint';
export type { StorePublicationIdleMcpCarrier } from './storage/sqlite/store-publication';
export { storeEventNotificationName } from './storage/worker/event-notification';
export type { DbTiming } from './storage/worker/timing';
export interface OpenSqliteStoreOptions extends ProfileOptions {
  mode?: 'readwrite' | 'readonly';
  /** Trusted host storage policy; does not change live output or authorization. */
  compactApprovalInputHistory?: true;
  compactDesktopHistory?: true;
  leanHistory?: true;
  onTiming?: (observation: DbTiming) => void;
}
export type SqliteStorePreflight = import('./storage/sqlite/connection').StorePreflight;

async function waitForRead<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  try {
    return await Promise.race([work, cancelled.promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

/** Dedicated Windows event host only. The main Service never opens this connection. */
export function createSqliteEventLane(profile: ProfileOptions, expected: string) {
  if (process.platform !== 'win32' || process.versions.bun)
    return createSqliteReadLane(profile, expected);
  let reader:
    | ReturnType<typeof import('./storage/sqlite/native-events').nativeEventReader>
    | undefined;
  let tail = Promise.resolve();
  let closed = false;
  let count = 0;
  let bytes = 0;
  async function enqueue(signal?: AbortSignal, input?: Parameters<Store['getChanges']>[0]) {
    signal?.throwIfAborted();
    if (closed) throw new AgentError('store_closed');
    const cost = input ? Buffer.byteLength(JSON.stringify(input)) : 0;
    if (count >= 128 || bytes + cost > 14 * 1024 * 1024)
      throw new AgentError('storage_queue_full', 'Database request exceeds queue capacity.', true);
    const request = input && structuredClone(input);
    count++;
    bytes += cost;
    const work = tail
      .then(async () => {
        signal?.throwIfAborted();
        reader ??= (await import('./storage/sqlite/native-events')).nativeEventReader(
          profile,
          expected,
          sqliteStorageAssets().baseline,
        );
        signal?.throwIfAborted();
        return reader.read(signal, request);
      })
      .finally(() => {
        count--;
        bytes -= cost;
      });
    // Cancellation detaches the caller, never the native operation or its profile lease.
    tail = work.then(
      () => {},
      () => {},
    );
    return waitForRead(work, signal);
  }
  const store: Pick<Store, 'getMetadata' | 'getChanges' | 'close'> = {
    async getMetadata(signal) {
      return (await enqueue(signal)).metadata;
    },
    getChanges(input, signal) {
      return enqueue(signal, input);
    },
    async close() {
      closed = true;
      await tail;
      reader?.release();
    },
  };
  return {
    store,
    async warm() {
      await store.getMetadata();
    },
  };
}

/** A fixed read lane can replace its connection after confirmed thread cleanup. */
export function createSqliteReadLane(
  options: Omit<OpenSqliteStoreOptions, 'mode'>,
  expectedStoreId?: string,
  onExistingChild?: () => void,
  policy?: {
    host?: ReturnType<typeof remoteReader>;
    native?: boolean;
    idleMs?: number;
    verifyIdentity?: (id: string) => void;
  },
) {
  const idleMs = policy?.idleMs;
  const host =
    policy?.host ??
    (policy?.native && process.platform === 'win32' && !process.versions.bun
      ? createReadHost(sqliteStorageAssets().worker.href)
      : undefined);
  type Generation = { store: Promise<Store>; lost: boolean; retirement?: Promise<void> };
  let current: Generation | undefined;
  let closed = false;
  let storeId = expectedStoreId;
  let users = 0;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let pending = () => false;
  function detach(reader: Generation) {
    if (current === reader) {
      current = undefined;
      pending = () => false;
    }
  }
  function scheduleIdle() {
    if (!idleMs || closed || users || !current || current.retirement) return;
    clearTimeout(idle);
    idle = setTimeout(() => {
      const reader = current;
      if (!reader || closed || users || reader.retirement) return;
      // A cancelled caller may have detached before the database acknowledged the read.
      if (pending()) return scheduleIdle();
      void retire(reader).then(
        () => {
          detach(reader);
        },
        () => {
          // Keep the generation and its lease fenced until cleanup succeeds on retry.
          reader.lost = true;
        },
      );
    }, idleMs);
    idle.unref();
  }

  async function use<T>(work: () => Promise<T>): Promise<T> {
    clearTimeout(idle);
    users++;
    try {
      return await work();
    } finally {
      users--;
      scheduleIdle();
    }
  }

  function retire(reader: Generation): Promise<void> {
    if (reader.retirement) return reader.retirement;
    const retirement = reader.store.then(
      (store) => store.close(),
      (error: { retryCleanup?: () => Promise<void> } | null) => error?.retryCleanup?.(),
    );
    reader.retirement = retirement;
    void retirement.catch(() => {
      if (reader.retirement === retirement) reader.retirement = undefined;
    });
    return retirement;
  }

  async function acquire(signal?: AbortSignal): Promise<Generation> {
    signal?.throwIfAborted();
    const prior = current;
    if (prior?.lost || prior?.retirement) {
      await waitForRead(retire(prior), signal);
      detach(prior);
    }
    if (closed) throw new AgentError('store_closed');
    if (!current) {
      const opened: Generation = {
        store: connectSqliteStore(
          { ...options, mode: 'readonly' },
          {
            host,
            onExistingChild,
            observePending(check) {
              pending = check;
            },
            unavailable() {
              opened.lost = true;
            },
            opened(actual) {
              if (storeId !== undefined && storeId !== actual)
                throw new AgentError('store_changed');
              policy?.verifyIdentity?.(actual);
              storeId = actual;
            },
          },
        ),
        lost: false,
      };
      current = opened;
      void opened.store.catch((error: { retryCleanup?: unknown } | null) => {
        if (!error?.retryCleanup) detach(opened);
        else opened.lost = true;
      });
    }
    return current;
  }

  const store = new Proxy<Pick<Store, 'close'>>(
    {
      async close() {
        closed = true;
        clearTimeout(idle);
        if (current) {
          const reader = current;
          await retire(reader);
          detach(reader);
        }
      },
    },
    {
      get(target, method) {
        if (method === 'close') return target.close;
        if (typeof method !== 'string' || !storeMethods.includes(method as keyof Store))
          return undefined;
        return (...args: unknown[]) =>
          use(async () => {
            const tail = args.at(-1);
            const signal = tail instanceof AbortSignal ? tail : undefined;
            const reader = await acquire(signal);
            const invoke = async (generation: Generation) => {
              const original = (await waitForRead(generation.store, signal))[
                method as keyof Store
              ] as (...args: unknown[]) => Promise<unknown>;
              return original(...args);
            };
            try {
              return await invoke(reader);
            } catch (error) {
              if (
                !reader.lost ||
                !(error instanceof AgentError) ||
                error.code !== 'worker_unavailable'
              )
                throw error;
              // A side-effect-free read can be repeated once, after the old thread and lease close.
              return invoke(await acquire(signal));
            }
          });
      },
    },
  ) as Store;
  return {
    store,
    get busy() {
      return users > 0 || pending() || !!current?.retirement;
    },
    get connected() {
      return !!current && !current.lost && !current.retirement;
    },
    get detached() {
      return !closed && !current && !users;
    },
    warm() {
      return use(async () => {
        await (await acquire()).store;
      });
    },
  };
}

/** Conversation traffic has independent WAL readers; ownership and writes stay on the original Store. */
export function createSqliteConversationReaders(
  authority: Pick<Store, 'getSession'>,
  options: ProfileOptions,
  onChildReader?: () => void,
  idleMs = 60_000,
  desktopHost?: ReturnType<typeof createReadHost>,
): ConversationReadLanes {
  type AgentLane = 'main' | 'child';
  type Lane = AgentLane | `model-history:${AgentLane}` | 'events' | 'estimates';
  const host =
    onChildReader && process.platform === 'win32' && !process.versions.bun
      ? (desktopHost ?? createDesktopReadHost())
      : undefined;
  const readers = new Map<Lane, ReturnType<typeof createSqliteReadLane>>();
  const routes = new Map<string, AgentLane>();
  let closed = false;
  let closing: Promise<void> | undefined;
  // A moved or reopened connection must belong to the same admitted Store,
  // even if its logical role no longer has a dedicated physical reader.
  let identity: string | undefined;
  const verifyIdentity = (actual: string) => {
    if (identity !== undefined && identity !== actual) throw new AgentError('store_changed');
    identity = actual;
  };
  const open = (lane: Lane) => {
    if (closed) throw new AgentError('store_closed');
    let reader = readers.get(lane);
    if (!reader) {
      reader = createSqliteReadLane(
        options,
        undefined,
        lane === 'main' && onChildReader
          ? () => {
              if (!closed) open('child');
            }
          : undefined,
        {
          host: lane === 'events' ? undefined : host,
          idleMs:
            onChildReader &&
            ((desktopHost && lane === 'child') ||
              lane === 'estimates' ||
              lane.startsWith('model-history:'))
              ? idleMs
              : undefined,
          verifyIdentity,
        },
      );
      readers.set(lane, reader);
      if (lane === 'child' && onChildReader) {
        onChildReader();
        // Profile admission does synchronous I/O. Let the listing response finish first.
        const child = reader;
        setImmediate(() => {
          if (!closed) void child.warm().catch(() => {});
        });
      } else if (!onChildReader || lane === 'main' || lane === 'events')
        void reader.warm().catch(() => {});
    }
    return reader.store;
  };
  // Only auxiliary queues may borrow an idle connection. Each role keeps its own
  // proxy so a cached handle cannot send work behind a different role's active read.
  type Auxiliary = Exclude<Lane, AgentLane | 'events'>;
  const views = new Map<Auxiliary, Store>();
  function auxiliary(lane: Auxiliary): Store {
    if (!onChildReader) return open(lane);
    if (closed) throw new AgentError('store_closed');
    let view = views.get(lane);
    if (!view) {
      view = new Proxy({} as Store, {
        get(_, method) {
          if (typeof method !== 'string' || !storeMethods.includes(method as keyof Store))
            return undefined;
          return (...args: unknown[]) => {
            if (closed) return Promise.reject(new AgentError('store_closed'));
            const own = readers.get(lane);
            if (method !== 'close' && (!own || own.detached)) {
              for (const [other, candidate] of readers) {
                if (
                  other === 'main' ||
                  other === 'child' ||
                  other === 'events' ||
                  !candidate.connected ||
                  candidate.busy
                )
                  continue;
                readers.delete(other);
                if (own) readers.set(other, own);
                readers.set(lane, candidate);
                break;
              }
            }
            const reader = open(lane);
            return (reader[method as keyof Store] as (...values: unknown[]) => Promise<unknown>)(
              ...args,
            );
          };
        },
      });
      views.set(lane, view);
    }
    return view;
  }
  // Existing children are detected by the main reader during admission. New children
  // can warm both lanes before the first navigation, without opening them for every profile.
  open('main');
  if (!onChildReader) open('child');
  const remember = (session: NonNullable<Awaited<ReturnType<Store['getSession']>>>) => {
    const lane = session.parentSessionId ? 'child' : 'main';
    if (lane === 'child' && !closed) open('child');
    routes.set(session.id, lane);
    if (routes.size > 256) routes.delete(routes.keys().next().value!);
    return lane;
  };
  const laneForSession = async (sessionId: string) => {
    // A trusted ancestry cache chooses a Worker. Its queries still verify their own scope.
    const known = routes.get(sessionId);
    if (known) return known;
    const session = await authority.getSession(sessionId);
    return session ? remember(session) : 'main';
  };
  return {
    async forSession(sessionId) {
      return open(await laneForSession(sessionId));
    },
    async readConversationWindow(input, signal) {
      const store = open(input.childDispatchId !== undefined ? 'child' : 'main');
      const window = await store.readConversationWindow(input, signal);
      // Window SQL verifies ancestry and the dispatch in its own snapshot.
      remember(window.session);
      return window;
    },
    async readChildExecution(input) {
      // The desktop verifies one bound dispatch before opening the committed child
      // window. Avoid a cold profile open only for this point lookup on an idle lane.
      const main = readers.get('main');
      const child = readers.get('child');
      if (
        !closed &&
        desktopHost &&
        input.executionId &&
        input.rootSessionId &&
        input.limit === 1 &&
        child?.detached &&
        main?.connected &&
        !main.busy
      )
        return main.store.listBackgroundExecutions(input);
      return open('child').listBackgroundExecutions(input);
    },
    async children() {
      return open('child');
    },
    async events() {
      return open('events');
    },
    async modelHistory(sessionId) {
      return auxiliary(`model-history:${await laneForSession(sessionId)}`);
    },
    async estimates() {
      return auxiliary('estimates');
    },
    close() {
      closed = true;
      routes.clear();
      if (closing) return closing;
      closing = (async () => {
        const reports = await Promise.allSettled(
          [...readers.entries()].map(async ([lane, reader]) => {
            await reader.store.close();
            readers.delete(lane);
          }),
        );
        const failures = reports.flatMap((report) =>
          report.status === 'rejected' ? [report.reason] : [],
        );
        if (failures.length)
          throw new AggregateError(failures, 'conversation_readers_close_failed');
      })().catch((error) => {
        closing = undefined;
        throw error;
      });
      return closing;
    },
  };
}

// All externally supplied IDs that can create a Command contend with a new Stop.
const commandAdmissions = new Set<keyof Store>([
  'acceptAgentInput',
  'acceptCommand',
  'acceptNestedAction',
  'answerInteraction',
  'applyAgentCommand',
  'applyJobReport',
  'beginJobReconciliation',
  'beginRunResume',
  'cancelCommand',
  'cancelWork',
  'consumeJobResult',
  'createSession',
  'deleteSession',
  'forkSession',
  'includeResult',
  'interruptAgent',
  'queueAgentMessage',
  'reconcileSession',
  'recoverSession',
  'registerHumanCommand',
  'registerHumanInput',
  'renameSession',
  'reorderPendingInputs',
  'selectContext',
  'withdrawPendingInput',
]);

// Failed startup has no returned Store to own native cleanup. Retain the exact
// capability and attach its retry to the error; never recreate or re-send work.
const retainedStartupCleanups = new Set<() => Promise<void>>();
async function failedOpenCleanup(original: unknown, cleanup: () => Promise<void>): Promise<never> {
  try {
    await cleanup();
  } catch (failure) {
    const retryCleanup = async () => {
      await cleanup();
      retainedStartupCleanups.delete(retryCleanup);
    };
    retainedStartupCleanups.add(retryCleanup);
    throw Object.assign(
      new AggregateError([original, failure], 'Database open and resource cleanup failed.', {
        cause: original,
      }),
      { retryCleanup },
    );
  }
  throw original;
}

/** Exact loader assets; pure metadata, no database or filesystem access. */
export function sqliteStorageAssets() {
  const observer = ownedWorkerAssets();
  return Object.freeze({
    module: new URL(import.meta.url),
    worker: new URL(
      import.meta.url.endsWith('.ts') ? './storage/worker/main.ts' : './storage/worker/main.js',
      import.meta.url,
    ),
    baseline: new URL('./storage/migrations/0001-baseline.sql', import.meta.url),
    migrations: Object.freeze([
      new URL('./storage/migrations/0001-baseline.sql', import.meta.url),
      new URL('./storage/migrations/0002-trajectory-facts.sql', import.meta.url),
      new URL('./storage/migrations/0003-model-body-parts.sql', import.meta.url),
      new URL('./storage/migrations/0004-session-state-indexes.sql', import.meta.url),
      new URL('./storage/migrations/0005-startup-worktrees.sql', import.meta.url),
      new URL('./storage/migrations/0006-startup-worktree-failure-retry.sql', import.meta.url),
      new URL('./storage/migrations/0007-startup-worktree-cancellation-retry.sql', import.meta.url),
      new URL('./storage/migrations/0008-turn-context-estimates.sql', import.meta.url),
      new URL('./storage/migrations/0009-pending-turn-context.sql', import.meta.url),
      new URL('./storage/migrations/0010-session-project-instructions.sql', import.meta.url),
      new URL('./storage/migrations/0011-startup-foreign-key-indexes.sql', import.meta.url),
      new URL('./storage/migrations/0012-approval-input-archive.sql', import.meta.url),
      new URL('./storage/migrations/0013-recovery-directory-indexes.sql', import.meta.url),
      new URL('./storage/migrations/0014-trajectory-evidence.sql', import.meta.url),
      new URL('./storage/migrations/0015-model-body-compression.sql', import.meta.url),
      new URL('./storage/migrations/0016-history-bodies.sql', import.meta.url),
      new URL('./storage/migrations/0017-request-bodies.sql', import.meta.url),
      new URL('./storage/migrations/0018-event-history.sql', import.meta.url),
      new URL('./storage/migrations/0019-indexed-facts.sql', import.meta.url),
      new URL('./storage/migrations/0020-event-lookup-indexes.sql', import.meta.url),
      new URL('./storage/migrations/0021-context-calibration.sql', import.meta.url),
      new URL('./storage/migrations/0022-retire-model-authorization.sql', import.meta.url),
      new URL('./storage/migrations/0023-shell-review.sql', import.meta.url),
      new URL('./storage/migrations/0024-shell-review-stop.sql', import.meta.url),
      new URL('./storage/migrations/0025-shell-assessment.sql', import.meta.url),
      new URL('./storage/migrations/0026-shell-recovery.sql', import.meta.url),
      new URL('./storage/migrations/0027-tool-review.sql', import.meta.url),
    ]),
    preload: observer.preload,
    observerModules: observer.modules,
  });
}

/** Readonly startup qualification; launch must still perform its own admission checks. */
export async function preflightSqliteStore(options: ProfileOptions): Promise<SqliteStorePreflight> {
  initializeDefaultSqliteEngine();
  let access: ReturnType<typeof acquireProfileAccess> | undefined;
  let closeConfirmed = true;
  try {
    access = acquireProfileAccess(options);
    const { preflightDatabase } = await import('./storage/sqlite/connection');
    return preflightDatabase(access, sqliteStorageAssets().baseline);
  } catch (error) {
    const reported =
      error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code
        : error instanceof Error
          ? error.message
          : '';
    const codes = [
      'owner_busy',
      'restore_reconciliation_required',
      'store_access_denied',
      'store_incompatible',
      'store_journal_present',
      'store_preflight_cleanup_failed',
    ];
    const code = codes.includes(reported)
      ? reported
      : !access ||
          [
            'EACCES',
            'EPERM',
            'windows_path_security_denied',
            'Symlink paths are unsupported.',
          ].includes(reported)
        ? 'store_access_denied'
        : ['SQLITE_ERROR', 'SQLITE_CORRUPT', 'SQLITE_NOTADB'].includes(reported)
          ? 'store_incompatible'
          : 'store_preflight_failed';
    if (code === 'store_preflight_cleanup_failed') closeConfirmed = false;
    throw new AgentError(code, 'SQLite startup preflight failed.', false, { cause: error });
  } finally {
    // Unconfirmed close conservatively retains profile use until this process exits.
    if (closeConfirmed) access?.lock.release();
  }
}

type StorePublicationInput = { expectedStoreId: string; signal?: AbortSignal };
type ReadIdleMcpCarriers =
  () => readonly import('./storage/sqlite/store-publication').StorePublicationIdleMcpCarrier[];

/** Trusted host only. Both callbacks run synchronously under the original Store writer lock. */
export function publishWithIdleSqliteStore(
  options: ProfileOptions,
  input: StorePublicationInput & { readIdleMcpCarriers?: ReadIdleMcpCarriers },
  publish: () => undefined,
): Promise<void> {
  return publishUnderStoreWriter(options, input, publish, input.readIdleMcpCarriers ?? (() => []));
}

/** Trusted host only. The caller verifies the selected records under the original writer lock. */
export function publishWithVerifiedSqliteStore(
  options: ProfileOptions,
  input: StorePublicationInput & { waitForWriter?: true },
  publish: () => undefined,
): Promise<void> {
  return publishUnderStoreWriter(options, input, publish);
}

async function publishUnderStoreWriter(
  options: ProfileOptions,
  input: StorePublicationInput & { waitForWriter?: true },
  publish: () => undefined,
  readIdleMcpCarriers?: ReadIdleMcpCarriers,
): Promise<void> {
  input.signal?.throwIfAborted();
  const [
    { openStorePublicationConnection, preflightDatabase },
    { assertStorePublicationIdle, assertStorePublicationIdentity },
  ] = await Promise.all([
    import('./storage/sqlite/connection'),
    import('./storage/sqlite/store-publication'),
  ]);
  input.signal?.throwIfAborted();
  const access = acquireProfileAccess(options);
  let database: ReturnType<typeof openStorePublicationConnection> | undefined;
  let publicationAttempted = false;
  const failures: unknown[] = [];
  try {
    const identity = preflightDatabase(access, sqliteStorageAssets().baseline);
    if (identity.status !== 'compatible' || identity.storeId !== input.expectedStoreId)
      throw new AgentError('store_identity_mismatch');
    database = openStorePublicationConnection(access);
    database.run('PRAGMA busy_timeout=0');
    for (;;) {
      input.signal?.throwIfAborted();
      try {
        database.run('BEGIN IMMEDIATE');
        break;
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'SQLITE_BUSY')
          throw error;
        if (!input.waitForWriter || database.inTransaction)
          throw new AgentError('store_publication_busy', 'Store writer occupied.', true, {
            cause: error,
          });
        // The callback has not started. A short asynchronous wait lets the current writer finish.
        await delay(25, undefined, { signal: input.signal });
      }
    }
    input.signal?.throwIfAborted();
    if (readIdleMcpCarriers)
      assertStorePublicationIdle(database, input.expectedStoreId, readIdleMcpCarriers());
    else assertStorePublicationIdentity(database, input.expectedStoreId);
    input.signal?.throwIfAborted();
    publicationAttempted = true;
    if (publish() !== undefined) throw new AgentError('store_publication_outcome_unknown');
  } catch (error) {
    // The original profile lease must survive an unconfirmed SQLite close.
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'store_preflight_cleanup_failed'
    )
      throw error;
    failures.push(error);
  }
  try {
    // No Store rows are modified. Closing ends the transaction and releases the writer.
    database?.close(true);
  } catch (error) {
    throw new AgentError(
      publicationAttempted
        ? 'store_publication_outcome_unknown'
        : 'store_publication_close_unconfirmed',
      'Store publication connection close was not confirmed.',
      false,
      { cause: new AggregateError([...failures, error]) },
    );
  }
  try {
    access.lock.release();
  } catch (error) {
    const cause = new AggregateError([...failures, error]);
    if (publicationAttempted)
      throw new AgentError(
        'store_publication_outcome_unknown',
        'Store publication cleanup was not confirmed.',
        false,
        { cause },
      );
    throw cause;
  }
  if (failures.length) throw failures[0];
}

/** Explicit I/O entry. Root import never opens a database or launches this Worker. */
const modelPartialLanes = new WeakMap<
  Store,
  (input: ModelPartialLane) => Promise<MessagePort | null>
>();

export function openModelPartialLane(store: Store, input: ModelPartialLane) {
  return modelPartialLanes.get(store)?.(input) ?? Promise.resolve(null);
}

export function openSqliteStore(options: OpenSqliteStoreOptions): Promise<Store> {
  return connectSqliteStore(options);
}

async function connectSqliteStore(
  options: OpenSqliteStoreOptions,
  observer?: {
    host?: ReturnType<typeof remoteReader>;
    unavailable(): void;
    opened(storeId: string): void;
    onExistingChild?: () => void;
    observePending(check: () => boolean): void;
  },
): Promise<Store> {
  const selectedEngine = initializeDefaultSqliteEngine();
  const engine = selectedEngine.qualification === 'selected' ? selectedEngine.selection : null;
  const access = acquireProfileAccess(options);
  let owned: ReturnType<typeof createOwnedWorker> | ReturnType<ReturnType<typeof createReadHost>>;
  let worker: typeof owned.worker;
  try {
    // Bound only the nursery for transient statement rows. Large live values and
    // the old generation keep their existing limits.
    const desktopWriter =
      process.platform === 'win32' &&
      process.versions.electron &&
      !process.versions.bun &&
      options.mode !== 'readonly';
    owned =
      observer?.host?.() ??
      createOwnedWorker(sqliteStorageAssets().worker.href, desktopWriter ? 2 : undefined);
    worker = owned.worker;
  } catch (error) {
    return failedOpenCleanup(error, async () => access.lock.release());
  }
  const pending = new Map<
    number,
    {
      resolve(value: unknown): void;
      reject(error: unknown): void;
      bytes: number;
      admittedAt: number;
      postedAt: number;
    }
  >();
  const owners = new Map<
    string,
    { owner: OwnerRef; lock: FileLock; sqlReleased?: boolean; releasing?: Promise<boolean> }
  >();
  const recoveryLeases = new Map<
    string,
    {
      lease: JobRecoveryLease | RunResumeLease;
      lock: FileLock;
      sqlReleased?: boolean;
      releasing?: Promise<void>;
      committing?: boolean;
    }
  >();
  const retainedLocalLocks = new Map<FileLock, string>();
  const localLockHeld = (sessionId: string) => [...retainedLocalLocks.values()].includes(sessionId);
  const releaseLocalLock = (lock: FileLock, sessionId: string) => {
    try {
      lock.release();
      retainedLocalLocks.delete(lock);
    } catch (error) {
      retainedLocalLocks.set(lock, sessionId);
      throw error;
    }
  };
  const failedLocalCleanup = (lock: FileLock, sessionId: string, original: unknown): never => {
    if (failed || isStorageTransactionUnconfirmed(original)) {
      retainedLocalLocks.set(lock, sessionId);
      throw original;
    }
    try {
      releaseLocalLock(lock, sessionId);
    } catch (cleanup) {
      throw new AggregateError([original, cleanup], 'Database operation and lock cleanup failed.', {
        cause: original,
      });
    }
    throw original;
  };
  let sequence = 0;
  let queuedBytes = 0;
  let closed = false;
  let failed = false;
  let workerFailed = false;
  let failure: Error | undefined;
  let closing = false;
  let closePromise: Promise<void> | undefined;
  // Present only after DB acknowledgement and confirmed Worker termination. A retry
  // can finish retained native cleanup without reopening the Store or owner authority.
  let cleanupAfterClose: (() => void) | undefined;
  let activeRequests = 0;
  observer?.observePending(() => activeRequests !== 0);
  let drained: (() => void) | undefined;
  type Ticket = { id: number; bytes: number; post(): void; reject(error: unknown): void };
  const ordinary = { tickets: new Map<number, Ticket>(), bytes: 0, maxTickets: 128, maxMiB: 14 };
  const control = { tickets: new Map<number, Ticket>(), bytes: 0, maxTickets: 32, maxMiB: 16 };
  let criticalAdmissions = 0;
  const removeTicket = (lane: typeof ordinary, ticket: Ticket) => {
    if (!lane.tickets.delete(ticket.id)) return false;
    lane.bytes -= ticket.bytes;
    return true;
  };
  const admit = () => {
    while (!failed) {
      const nextOrdinary = ordinary.tickets.values().next().value;
      const nextControl = control.tickets.values().next().value;
      const normalReady =
        nextOrdinary && pending.size < 224 && queuedBytes + nextOrdinary.bytes <= 14 * 1024 * 1024;
      const controlReady =
        nextControl && pending.size < 256 && queuedBytes + nextControl.bytes <= 16 * 1024 * 1024;
      const useControl = controlReady && (!normalReady || criticalAdmissions < 4);
      const chosen = useControl ? nextControl : normalReady ? nextOrdinary : undefined;
      if (!chosen) break;
      removeTicket(useControl ? control : ordinary, chosen);
      criticalAdmissions = useControl ? Math.min(4, criticalAdmissions + 1) : 0;
      chosen.post();
    }
  };
  const rejectAll = (error: Error) => {
    failed = true;
    failure = error;
    for (const item of pending.values()) item.reject(error);
    pending.clear();
    queuedBytes = 0;
    for (const lane of [ordinary, control]) {
      for (const ticket of lane.tickets.values()) ticket.reject(error);
      lane.tickets.clear();
      lane.bytes = 0;
    }
  };
  worker.onmessage = (
    event: MessageEvent<{
      id: number;
      result?: unknown;
      timing?: DbTiming;
      error?: { code: string; message: string };
    }>,
  ) => {
    const item = pending.get(event.data.id);
    if (!item) return;
    pending.delete(event.data.id);
    queuedBytes -= item.bytes;
    if (event.data.error) item.reject(deserializeStorageError(event.data.error));
    else item.resolve(event.data.result);
    if (event.data.timing && options.onTiming) {
      try {
        options.onTiming(
          Object.freeze({
            ...event.data.timing,
            hostAdmissionMs: item.postedAt - item.admittedAt,
            hostRoundTripMs: performance.now() - item.postedAt,
          }),
        );
      } catch {
        /* Observation cannot change committed business facts. */
      }
    }
    admit();
  };
  const workerUnavailable = () => {
    if (closed || workerFailed) return;
    workerFailed = true;
    rejectAll(
      new AgentError(
        'worker_unavailable',
        'Database Worker failed; unacknowledged writes require lookup.',
      ),
    );
    observer?.unavailable();
  };
  worker.addEventListener('error', workerUnavailable);
  worker.addEventListener('close', workerUnavailable);
  const validateIdentity = (method: string, args: unknown[]): void => {
    if (failed) throw failure!;
    if (closed) throw new AgentError('store_closed');
    const recovery = args[0] as { lease?: JobRecoveryLease | RunResumeLease } | undefined;
    if (recovery?.lease) {
      const held = recoveryLeases.get(recovery.lease.sessionId);
      if (
        !held ||
        held.sqlReleased ||
        held.releasing ||
        canonicalJson(held.lease as unknown as Json) !==
          canonicalJson(recovery.lease as unknown as Json)
      )
        throw new AgentError('recovery_lease_changed');
    }
    const owned = args[0] as { owner?: OwnerRef } | undefined;
    const beforeRun =
      method === 'acceptCommand' ? (args[1] as Parameters<Store['acceptCommand']>[1]) : undefined;
    const owner = beforeRun?.owner ?? owned?.owner;
    if (owner) {
      const held = owners.get(owner.sessionId);
      if (
        !held ||
        held.sqlReleased ||
        held.owner.instanceId !== owner.instanceId ||
        held.owner.generation !== owner.generation
      )
        throw new AgentError('owner_changed');
    }
  };
  const requestWorker = async (
    method: string,
    args: unknown[],
    admitted = false,
    port?: MessagePort,
    signal?: AbortSignal,
  ): Promise<unknown> => {
    if (
      method !== 'open' &&
      method !== 'getRecoveryReceipt' &&
      method !== 'inspectSessionReconciliation' &&
      method !== 'openModelPartialLane' &&
      !storeMethods.includes(method as keyof Store)
    )
      throw new AgentError('unsupported_store_operation');
    if (closing && method !== 'close' && !admitted) throw new AgentError('store_closed');
    signal?.throwIfAborted();
    validateIdentity(method, args);
    const admittedAt = performance.now();
    const id = ++sequence;
    const cancelled = signal ? new Int32Array(new SharedArrayBuffer(4)) : undefined;
    const frame = { id, method, args, cancelled };
    const bytes = Buffer.byteLength(JSON.stringify(frame));
    const critical = [
      'close',
      'cancelCommand',
      'cancelWork',
      'cancelStartupWorktree',
      'deleteSession',
      'removeWorkspace',
      'finishExecution',
      'markRunning',
      'finishRun',
      'releaseSessionOwner',
      'recoverSession',
      'stopActionPreparation',
    ].includes(method);
    const lane = critical ? control : ordinary;
    const byteLimit = lane.maxMiB * 1024 * 1024;
    if (lane.tickets.size >= lane.maxTickets || lane.bytes + bytes > byteLimit)
      throw new AgentError('storage_queue_full', 'Database request exceeds queue capacity.', true);
    const reply = Promise.withResolvers<unknown>();
    const complete = () => {
      signal?.removeEventListener('abort', abort);
      if (--activeRequests === 0) drained?.();
    };
    const reject = (error: unknown) => {
      complete();
      reply.reject(error);
    };
    const abort = () => {
      if (removeTicket(lane, ticket)) {
        reject(signal!.reason);
        admit();
      } else {
        // The posted slot remains occupied until the Worker confirms it was skipped or finished.
        Atomics.store(cancelled!, 0, 1);
        reply.reject(signal!.reason);
      }
    };
    const ticket: Ticket = {
      id,
      bytes,
      reject,
      post() {
        try {
          validateIdentity(method, frame.args);
          signal?.throwIfAborted();
          pending.set(id, {
            bytes,
            admittedAt,
            postedAt: performance.now(),
            resolve(value) {
              complete();
              reply.resolve(value);
            },
            reject,
          });
          queuedBytes += bytes;
          const message = { ...frame, wireBytes: bytes };
          if (port && worker instanceof NodeWorker) worker.postPort(message, port);
          else worker.postMessage(message);
        } catch (error) {
          if (pending.delete(id)) queuedBytes -= bytes;
          reject(error);
        }
      },
    };
    activeRequests++;
    lane.tickets.set(id, ticket);
    lane.bytes += bytes;
    signal?.addEventListener('abort', abort, { once: true });
    admit();
    if (lane.tickets.has(id)) {
      try {
        // Waiting requests own a fixed frame. Callers cannot change its size or scope afterward.
        frame.args = port ? [structuredClone(args[0]), port] : structuredClone(args);
      } catch (error) {
        removeTicket(lane, ticket);
        reject(error);
        admit();
      }
    }
    return reply.promise;
  };
  const request = async (
    method: string,
    args: unknown[],
    beforeCancellationWrite?: () => Promise<void>,
  ): Promise<unknown> => {
    const input = args[0] as { commandId?: string; decisionId?: string } | undefined;
    const commandId =
      method === 'decideHumanInput'
        ? input?.decisionId
        : commandAdmissions.has(method as keyof Store)
          ? input?.commandId
          : undefined;
    if (typeof commandId !== 'string' || options.mode === 'readonly')
      return requestWorker(method, args);

    if (closing) throw new AgentError('store_closed');
    const key = createHash('sha256').update(commandId).digest('hex');
    const guardPath = join(access.coordinationPath, `command-admission-${key.slice(0, 2)}.lock`);
    const path = join(access.coordinationPath, `command-${key}.lock`);
    const acquire = (file: string) =>
      acquireFileLock(file, 'exclusive', options.windowsPathSecurity);
    // Only opening and retiring the exact lock need the shared directory guard.
    let lock: FileLock | undefined;
    activeRequests++;
    try {
      while (!lock) {
        validateIdentity(method, args);
        try {
          const guard = acquire(guardPath);
          try {
            lock = acquire(path);
          } finally {
            guard.release();
          }
        } catch (error) {
          if (!(error instanceof LockBusyError)) throw error;
          await delay(10);
        }
      }
      if (beforeCancellationWrite) {
        const vacant = await requestWorker('getCommand', [commandId], true).then(
          (command) => command === null,
          () => false,
        );
        if (vacant) await beforeCancellationWrite();
      }
      return await requestWorker(method, args, true);
    } finally {
      try {
        if (lock) {
          let guard: FileLock | undefined;
          try {
            guard = acquire(guardPath);
          } catch {
            // Keep the reusable file if its name cannot be retired under the guard.
          }
          try {
            lock.release();
            if (guard) {
              try {
                unlinkSync(path);
              } catch {
                // Reuse a file that the platform did not let us remove.
              }
            }
          } finally {
            guard?.release();
          }
        }
      } finally {
        if (--activeRequests === 0) drained?.();
      }
    }
  };
  let migration: FileLock | undefined;
  try {
    if (options.mode !== 'readonly') {
      const deadline = Date.now() + 2000;
      for (;;) {
        try {
          migration = acquireFileLock(
            join(access.coordinationPath, 'migration.lock'),
            'exclusive',
            options.windowsPathSecurity,
          );
          break;
        } catch (error) {
          if (!(error instanceof LockBusyError) || Date.now() >= deadline) throw error;
          await delay(10);
        }
      }
    }
    const opened = (await request('open', [
      {
        access: { ...access, lock: undefined },
        readOnly: options.mode === 'readonly',
        ...(observer?.onExistingChild ? { checkChildren: true } : {}),
        engine,
        ...(options.leanHistory === true && options.mode !== 'readonly'
          ? { leanHistory: true }
          : {}),
        ...(options.compactDesktopHistory === true && options.mode !== 'readonly'
          ? { compactDesktopHistory: true }
          : {}),
        ...(options.compactApprovalInputHistory === true && options.mode !== 'readonly'
          ? { compactApprovalInputHistory: true }
          : {}),
      },
    ])) as Awaited<ReturnType<Store['getMetadata']>> & { hasChildren?: boolean };
    observer?.opened(opened.storeId);
    if (opened.hasChildren) observer?.onExistingChild?.();
    migration?.release();
    migration = undefined;
  } catch (error) {
    let termination: Promise<void> | undefined;
    return failedOpenCleanup(error, async () => {
      termination ??= owned.terminate();
      await termination;
      closed = true;
      rejectAll(new AgentError('store_closed'));
      migration?.release();
      migration = undefined;
      access.lock.release();
    });
  }
  const releaseRecoveryLease = async (
    lease: RunResumeLease | JobRecoveryLease,
    method: 'releaseRunResumeLease' | 'releaseJobRecoveryLease',
  ) => {
    const held = recoveryLeases.get(lease.sessionId);
    if (!held) return;
    if (
      lease.kind !== (method === 'releaseRunResumeLease' ? 'run_resume' : 'job_reconciliation') ||
      held.committing ||
      canonicalJson(held.lease as unknown as Json) !== canonicalJson(lease as unknown as Json)
    )
      throw new AgentError('recovery_lease_changed');
    if (held.releasing) return held.releasing;
    const attempt = (async () => {
      if (!held.sqlReleased) {
        await request(method, [lease]);
        held.sqlReleased = true;
      }
      held.lock.release();
      recoveryLeases.delete(lease.sessionId);
    })();
    held.releasing = attempt;
    try {
      await attempt;
    } finally {
      if (held.releasing === attempt) held.releasing = undefined;
    }
  };
  async function openModelLane(input: ModelPartialLane) {
    if (!(worker instanceof NodeWorker) || options.mode === 'readonly') return null;
    const { port1, port2 } = new MessageChannel();
    try {
      await requestWorker('openModelPartialLane', [input, port2], false, port2);
      return port1;
    } catch (error) {
      port1.close();
      port2.close();
      throw error;
    }
  }
  const special = {
    getMetadata(signal?: AbortSignal) {
      return requestWorker('getMetadata', [], false, undefined, signal);
    },
    getChanges(input: Parameters<Store['getChanges']>[0], signal?: AbortSignal) {
      return requestWorker('getChanges', [input], false, undefined, signal);
    },
    getSession(id: string, signal?: AbortSignal) {
      return requestWorker('getSession', [id], false, undefined, signal);
    },
    getSessionState(id: string, signal?: AbortSignal) {
      return requestWorker('getSessionState', [id], false, undefined, signal);
    },
    readConversationWindow(
      input: Parameters<Store['readConversationWindow']>[0],
      signal?: AbortSignal,
    ) {
      return requestWorker('readConversationWindow', [input], false, undefined, signal);
    },
    listMessageChanges(input: Parameters<Store['listMessageChanges']>[0], signal?: AbortSignal) {
      return requestWorker('listMessageChanges', [input], false, undefined, signal);
    },
    async cancelCommand(
      input: Parameters<Store['cancelCommand']>[0],
      beforeWrite?: () => Promise<void>,
    ) {
      return (await request('cancelCommand', [input], beforeWrite)) as Awaited<
        ReturnType<Store['cancelCommand']>
      >;
    },
    async cancelWork(input: Parameters<Store['cancelWork']>[0], beforeWrite?: () => Promise<void>) {
      return (await request('cancelWork', [input], beforeWrite)) as Awaited<
        ReturnType<Store['cancelWork']>
      >;
    },
    async beginRunResume(input: Parameters<Store['beginRunResume']>[0]) {
      if (options.mode === 'readonly') throw new AgentError('read_only');
      const state = (await request('verifyRunResume', [input])) as Awaited<
        ReturnType<Store['verifyRunResume']>
      >;
      if (state.command)
        return { command: state.command, lease: null, state, started: false as const };
      if (
        owners.has(input.sessionId) ||
        recoveryLeases.has(input.sessionId) ||
        localLockHeld(input.sessionId)
      )
        throw new AgentError('owner_busy');
      let lock: FileLock;
      try {
        lock = acquireSessionLock(access, input.sessionId, options.windowsPathSecurity);
      } catch (error) {
        if (error instanceof LockBusyError) throw new AgentError('owner_busy');
        throw error;
      }
      let result: Awaited<ReturnType<Store['beginRunResume']>>;
      try {
        result = (await request('beginRunResume', [input])) as Awaited<
          ReturnType<Store['beginRunResume']>
        >;
      } catch (error) {
        return failedLocalCleanup(lock, input.sessionId, error);
      }
      if (result.lease) recoveryLeases.set(input.sessionId, { lease: result.lease, lock });
      else releaseLocalLock(lock, input.sessionId);
      return result;
    },
    async commitRunResume(input: Parameters<Store['commitRunResume']>[0]) {
      const held = recoveryLeases.get(input.lease.sessionId);
      if (
        held?.lease.kind !== 'run_resume' ||
        held.sqlReleased ||
        held.releasing ||
        held.committing ||
        canonicalJson(held.lease as unknown as Json) !==
          canonicalJson(input.lease as unknown as Json)
      )
        throw new AgentError('recovery_lease_changed');
      held.committing = true;
      try {
        const result = (await request('commitRunResume', [input])) as Awaited<
          ReturnType<Store['commitRunResume']>
        >;
        recoveryLeases.delete(input.lease.sessionId);
        owners.set(input.lease.sessionId, { owner: result.owner, lock: held.lock });
        return result;
      } finally {
        held.committing = false;
      }
    },
    async releaseRunResumeLease(lease: RunResumeLease) {
      return releaseRecoveryLease(lease, 'releaseRunResumeLease');
    },
    async beginJobReconciliation(input: Parameters<Store['beginJobReconciliation']>[0]) {
      if (options.mode === 'readonly') throw new AgentError('read_only');
      const prior = (await request('getJobReconciliationReceipt', [input])) as Awaited<
        ReturnType<Store['getJobReconciliationReceipt']>
      >;
      if (prior)
        return {
          command: prior,
          lease: null,
          execution: (await request('getExecution', [
            input.executionId,
          ])) as import('./storage/types').ExecutionRecord,
        };
      if (
        owners.has(input.sessionId) ||
        recoveryLeases.has(input.sessionId) ||
        localLockHeld(input.sessionId)
      )
        throw new AgentError('owner_busy');
      let lock: FileLock;
      try {
        lock = acquireSessionLock(access, input.sessionId, options.windowsPathSecurity);
      } catch (error) {
        if (error instanceof LockBusyError) throw new AgentError('owner_busy');
        throw error;
      }
      let result: Awaited<ReturnType<Store['beginJobReconciliation']>>;
      try {
        result = (await request('beginJobReconciliation', [input])) as Awaited<
          ReturnType<Store['beginJobReconciliation']>
        >;
      } catch (error) {
        return failedLocalCleanup(lock, input.sessionId, error);
      }
      if (result.lease) recoveryLeases.set(input.sessionId, { lease: result.lease, lock });
      else releaseLocalLock(lock, input.sessionId);
      return result;
    },
    async releaseJobRecoveryLease(lease: JobRecoveryLease) {
      return releaseRecoveryLease(lease, 'releaseJobRecoveryLease');
    },

    async reconcileSession(input: Parameters<Store['reconcileSession']>[0]) {
      if (options.mode === 'readonly') throw new AgentError('read_only');
      // Exact receipt lookup precedes ownership observation, so a lost response
      // remains queryable even after this root has acquired another live owner.
      const prior = await request('inspectSessionReconciliation', [input]);
      // These handles only retain exact cleanup authority after a failed local
      // release. They do not represent a live execution owner or recovery lease.
      for (const [lock, sessionId] of retainedLocalLocks)
        if (sessionId === input.sessionId) releaseLocalLock(lock, sessionId);
      if (prior) return prior as import('./storage/types').SessionReconciliation;
      const held = {
        storeId: input.expectedStoreId,
        sessionId: input.sessionId,
        outcome: 'owner_held' as const,
        commandId: null,
        report: null,
      };
      if (localLockHeld(input.sessionId) || recoveryLeases.has(input.sessionId)) return held;
      const selected = (await request('getSession', [input.sessionId])) as
        | import('./storage/types').SessionRecord
        | null;
      if (selected?.parentSessionId) throw new AgentError('group_root_required');
      // The observation cannot create a missing lock and thereby manufacture
      // proof that the original execution owner has exited.
      let probe: FileLock;
      try {
        probe = acquireExistingSharedFileLock(
          join(access.coordinationPath, `session-${input.sessionId}.lock`),
          options.windowsPathSecurity,
        );
      } catch (error) {
        if (error instanceof LockBusyError) return held;
        throw error;
      }
      releaseLocalLock(probe, input.sessionId);
      let lock: FileLock;
      try {
        lock = acquireSessionLock(access, input.sessionId, options.windowsPathSecurity);
      } catch (error) {
        if (error instanceof LockBusyError) return held;
        throw error;
      }
      let result: import('./storage/types').SessionReconciliation;
      try {
        result = (await request('reconcileSession', [
          input,
        ])) as import('./storage/types').SessionReconciliation;
      } catch (error) {
        return failedLocalCleanup(lock, input.sessionId, error);
      }
      releaseLocalLock(lock, input.sessionId);
      return result;
    },
    async recoverSession(input: Parameters<Store['recoverSession']>[0]) {
      if (options.mode === 'readonly') throw new AgentError('read_only');
      const prior = await request('getRecoveryReceipt', [input]);
      if (prior) {
        for (const [lock, sessionId] of retainedLocalLocks)
          if (sessionId === input.sessionId) releaseLocalLock(lock, sessionId);
        return prior;
      }
      if (localLockHeld(input.sessionId)) throw new AgentError('owner_busy');
      const recoverySession = (await request('getSession', [input.sessionId])) as
        | import('./storage/types').SessionRecord
        | null;
      if (recoverySession?.parentSessionId) throw new AgentError('group_root_required');
      let lock: FileLock;
      try {
        lock = acquireSessionLock(access, input.sessionId, options.windowsPathSecurity);
      } catch (error) {
        if (error instanceof LockBusyError) throw new AgentError('owner_busy');
        throw error;
      }
      let result: unknown;
      try {
        result = await request('recoverSession', [input]);
      } catch (error) {
        return failedLocalCleanup(lock, input.sessionId, error);
      }
      releaseLocalLock(lock, input.sessionId);
      return result;
    },
    async listSessionDirectory(input: Parameters<Store['listSessionDirectory']>[0]) {
      const page = (await request('listSessionDirectory', [input])) as Awaited<
        ReturnType<Store['listSessionDirectory']>
      >;
      for (const item of page.items) {
        if (!item.activity.run?.isActive) continue;
        const rootId = item.session.rootSessionId;
        item.activity.executionOwner = 'unknown';
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(rootId)) continue;
        let lock: FileLock;
        try {
          lock = acquireExistingSharedFileLock(
            join(access.coordinationPath, `session-${rootId}.lock`),
            options.windowsPathSecurity,
          );
        } catch (error) {
          if (error instanceof LockBusyError) item.activity.executionOwner = 'held';
          continue;
        }
        // Release synchronously before any further request. The shared probe cannot
        // advance a generation, settle old work, or become a recovery capability.
        releaseLocalLock(lock, rootId);
        item.activity.executionOwner = 'unheld';
      }
      return page;
    },
    async acquireSessionOwner(
      sessionId: string,
      instanceId: string,
      dispatchCommandId?: string,
    ): Promise<OwnerRef | null> {
      if (options.mode === 'readonly') throw new AgentError('read_only');
      const selectedSession = (await request('getSession', [sessionId])) as
        | import('./storage/types').SessionRecord
        | null;
      if (selectedSession?.parentSessionId) throw new AgentError('group_root_required');
      if (recoveryLeases.has(sessionId) || localLockHeld(sessionId))
        throw new AgentError('owner_busy');
      const prior = owners.get(sessionId);
      if (prior) {
        if (prior.sqlReleased) throw new AgentError('owner_busy');
        if (prior.owner.instanceId !== instanceId) throw new AgentError('owner_busy');
        return prior.owner;
      }
      let lock: FileLock;
      try {
        lock = acquireSessionLock(access, sessionId, options.windowsPathSecurity);
      } catch (error) {
        if (error instanceof LockBusyError) return null;
        throw error;
      }
      try {
        const owner = (await request('acquireSessionOwner', [
          sessionId,
          instanceId,
          dispatchCommandId,
        ])) as OwnerRef;
        owners.set(sessionId, { owner, lock });
        return owner;
      } catch (error) {
        return failedLocalCleanup(lock, sessionId, error);
      }
    },
    async releaseSessionOwner(owner: OwnerRef, outputCollectionsOnly?: true): Promise<boolean> {
      const held = owners.get(owner.sessionId);
      if (!held) return true;
      if (held.owner.generation !== owner.generation || held.owner.instanceId !== owner.instanceId)
        throw new AgentError('owner_changed');
      if (held.releasing) return held.releasing;
      const attempt = (async () => {
        if (!held.sqlReleased) {
          const released = await request('releaseSessionOwner', [owner, outputCollectionsOnly]);
          if (!released) return false;
          // SQL release ends execution authority even if the original OS lock's
          // eventual release fails. Keep that physical capability for exact cleanup.
          held.sqlReleased = true;
        }
        held.lock.release();
        owners.delete(owner.sessionId);
        return true;
      })();
      held.releasing = attempt;
      try {
        return await attempt;
      } finally {
        if (held.releasing === attempt) held.releasing = undefined;
      }
    },
    close(): Promise<void> {
      if (closePromise) return closePromise;
      closing = true;
      closePromise = (async () => {
        if (cleanupAfterClose) {
          cleanupAfterClose();
          return;
        }
        let acknowledged = false;
        let failedClose = false;
        let closeError: unknown;
        try {
          // The seal rejects new calls, but pre-seal producers still drain before close.
          if (activeRequests)
            await new Promise<void>((resolve) => {
              drained = resolve;
            });
          await request('close', []);
          acknowledged = true;
        } catch (error) {
          failedClose = true;
          closeError = error;
        }
        try {
          closed = true;
          rejectAll(new AgentError('store_closed'));
          await owned.terminate();
          // DB ACK and the macOS original thread/right are separate closure facts.
          // Deferred platforms retain their existing, explicitly unqualified path.
          const lostReadConnection = workerFailed && options.mode === 'readonly';
          if (acknowledged || lostReadConnection) {
            cleanupAfterClose = () => {
              for (const [sessionId, held] of owners) {
                held.lock.release();
                owners.delete(sessionId);
              }
              for (const [sessionId, held] of recoveryLeases) {
                held.lock.release();
                recoveryLeases.delete(sessionId);
              }
              for (const [lock, sessionId] of retainedLocalLocks) releaseLocalLock(lock, sessionId);
              access.lock.release();
            };
            cleanupAfterClose();
            if (lostReadConnection) failedClose = false;
          }
        } catch (cleanup) {
          if (failedClose)
            throw new AggregateError([closeError, cleanup], 'Database and Worker cleanup failed.', {
              cause: closeError,
            });
          throw cleanup;
        }
        if (failedClose) throw closeError;
      })();
      const attempt = closePromise;
      void attempt.catch(() => {
        if (cleanupAfterClose && closePromise === attempt) closePromise = undefined;
      });
      return attempt;
    },
  };
  const store = new Proxy(special, {
    get(target, key) {
      if (typeof key !== 'string' || key === 'then') return undefined;
      if (key in target) return target[key as keyof typeof target];
      if (!storeMethods.includes(key as keyof Store)) return undefined;
      return (...args: unknown[]) => request(key, args);
    },
  }) as Store;
  modelPartialLanes.set(store, openModelLane);
  return store;
}

export { acquireProfileAccess, resolveProfile } from './platform/profile';
export { type ProfileSelection, type ProfileSelectionOptions, selectProfile } from './profile';
