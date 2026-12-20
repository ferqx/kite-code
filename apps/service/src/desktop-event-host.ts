import { BroadcastChannel, type MessagePort, Worker } from 'node:worker_threads';
import { AgentError, createRuntime } from '@kite-ai/agent';
import { type ArtifactStore, createArtifactStore } from '@kite-ai/agent/artifacts';
import { developmentWorkspaceLoader } from '@kite-ai/agent/platform-runtime';
import { createSqliteReadLane, storeEventNotificationName } from '@kite-ai/agent/sqlite';
import type { PrivateStartup } from './bootstrap';
import { conversationWindowResponse } from './conversation-window';
import { createEventFeed, EventFeedFailure } from './event-feed';
import { type FetchListener, listenFetch } from './fetch-listener';
import { HttpFailure } from './http/request-validation';
import { apiSchemas, SessionViewSchema } from './http/schema';
import { deferredHistoryText } from './message-preview';
import { executionResponse, messageResponses } from './message-response';

export type DesktopEventWorkerData = {
  kind: 'desktop-event-feed';
  profile: PrivateStartup['profile'];
  storeId: string;
  subjectId: string;
  token: string;
};

/** The private bootstrap comes from the admitted paired Service, after SQLite initialization. */
export async function openDesktopEventHost(entry: URL, input: DesktopEventWorkerData) {
  const worker = new Worker(entry, {
    workerData: input,
    execArgv: developmentWorkspaceLoader ? ['--import', developmentWorkspaceLoader] : [],
  });
  const boot = Promise.withResolvers<string>();
  const stopped = Promise.withResolvers<number>();
  let ready = false;
  let released = false;
  let reported = false;
  const unconfirmed = () => {
    if (!ready || released || reported) return;
    reported = true;
    process.stderr.write('{"code":"desktop_event_host_cleanup_unconfirmed"}\n');
  };
  worker.once('exit', (code) => {
    stopped.resolve(code);
    boot.reject(new AgentError('events_unavailable'));
    unconfirmed();
  });
  worker.on('error', () => boot.reject(new AgentError('events_unavailable')));
  worker.on('message', (frame: { endpoint?: unknown; closed?: true } | null) => {
    if (frame?.closed) released = true;
    else if (typeof frame?.endpoint === 'string') boot.resolve(frame.endpoint);
    else boot.reject(new AgentError('events_unavailable'));
  });
  const timeout = setTimeout(() => boot.reject(new AgentError('events_unavailable')), 2500);
  try {
    const endpoint = await boot.promise;
    ready = true;
    let closing: Promise<void> | undefined;
    return {
      endpoint,
      close() {
        closing ??= (async () => {
          const expired = Promise.withResolvers<void>();
          const force = setTimeout(() => {
            unconfirmed();
            worker.unref();
            void worker.terminate().catch(() => {});
            expired.resolve();
          }, 2500);
          try {
            worker.postMessage('close');
            await Promise.race([stopped.promise, expired.promise]);
          } finally {
            clearTimeout(force);
          }
        })();
        return closing;
      },
    };
  } catch (error) {
    await worker.terminate();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function serveDesktopEvents(port: MessagePort, input: DesktopEventWorkerData) {
  const eventLane = createSqliteReadLane(input.profile, input.storeId);
  const childLane = createSqliteReadLane(input.profile, input.storeId);
  const store = eventLane.store;
  const childStore = childLane.store;
  let listener: FetchListener | undefined;
  let notifications: BroadcastChannel | undefined;
  let runtime: ReturnType<typeof createRuntime> | undefined;
  let artifacts: ArtifactStore | undefined;
  const shutdown = new AbortController();
  const feed = createEventFeed(
    {
      getNotifications: (input, signal) => store.getChanges(input, signal),
      getMetadata: (signal) => store.getMetadata(signal),
    },
    () => false,
  );
  function observation() {
    if (runtime) return runtime;
    artifacts = createArtifactStore({ profile: input.profile, store: childStore });
    runtime = createRuntime({
      store: childStore,
      artifacts,
      modelId: 'read-only',
      model: {
        stream() {
          throw new AgentError('read_only');
        },
      },
      permissions: {
        async authorize() {
          return { allowed: false, revision: 'read-only' };
        },
      },
    });
    return runtime;
  }
  async function release() {
    shutdown.abort(new EventFeedFailure('service_draining', 503));
    notifications?.close();
    const http = await Promise.allSettled([feed.close(), listener?.stop(true)]);
    const owner = await Promise.allSettled([runtime?.close() ?? artifacts?.close()]);
    const readers = await Promise.allSettled([store.close(), childStore.close()]);
    const failures = [...http, ...owner, ...readers].flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (failures.length)
      throw new AggregateError(failures, 'desktop_event_host_cleanup_unconfirmed');
  }
  try {
    notifications = new BroadcastChannel(storeEventNotificationName(input.storeId));
    notifications.onmessage = feed.wake;
    notifications.unref();
    let address = '';
    const problem = (code: string, status: number) =>
      Response.json({ code, message: code }, { status });
    const server = await listenFetch({
      async fetch(request) {
        const url = new URL(request.url);
        if (request.headers.get('host') !== address || request.headers.has('origin'))
          return problem('invalid_origin', 403);
        if (request.headers.get('authorization') !== `Bearer ${input.token}`)
          return problem('unauthorized', 401);
        if (request.method !== 'GET') return problem('not_found', 404);
        if (shutdown.signal.aborted) return problem('service_draining', 503);
        if (url.searchParams.get('storeId') && url.searchParams.get('storeId') !== input.storeId)
          return problem('store_changed', 410);
        try {
          if (url.pathname === '/v1/events')
            return await feed.response(request, () => server.noIdleTimeout(request));
          const match =
            /^\/v1\/sessions\/([^/]+)\/(state|message-changes|conversation-window)$/.exec(
              url.pathname,
            );
          if (!match) return problem('not_found', 404);
          const id = decodeURIComponent(match[1]!);
          const signal = AbortSignal.any([request.signal, shutdown.signal]);
          if (match[2] === 'conversation-window')
            return await conversationWindowResponse(
              observation(),
              input.subjectId,
              id,
              request,
              true,
              signal,
            );
          const session = await childStore.getSession(id, signal);
          if (!session?.parentSessionId || session.deletedAt !== null)
            return problem('session_not_found', 404);
          if (match[2] === 'state') {
            const state = await childStore.getSessionState(id, signal);
            signal.throwIfAborted();
            if (
              state.storeId !== input.storeId ||
              state.session.id !== id ||
              state.session.deletedAt !== null
            )
              return problem('session_not_found', 404);
            return Response.json(
              SessionViewSchema.parse({
                ...state,
                executions: state.executions.map(executionResponse),
              }),
            );
          }
          if ([...url.searchParams.keys()].some((key) => url.searchParams.getAll(key).length !== 1))
            return problem('invalid_request', 400);
          const checked = apiSchemas.MessageChangesQuery.safeParse(
            Object.fromEntries(
              [...url.searchParams].map(([key, value]) => [
                key,
                key === 'limit' ? Number(value) : value,
              ]),
            ),
          );
          if (!checked.success) return problem('invalid_request', 400);
          const { storeId, previews, ...pagination } = checked.data;
          const reader = observation();
          const page = await reader.listMessageChanges(
            {
              expectedStoreId: storeId,
              sessionId: id,
              ...pagination,
            },
            signal,
          );
          signal.throwIfAborted();
          const messages = await messageResponses(reader, page.messages, storeId, input.subjectId);
          signal.throwIfAborted();
          return Response.json(
            apiSchemas.MessageChangesPage.parse({
              ...page,
              messages: messages.map((message) =>
                previews ? deferredHistoryText(message) : message,
              ),
            }),
          );
        } catch (error) {
          if (error instanceof EventFeedFailure || error instanceof HttpFailure)
            return problem(error.code, error.status);
          if (error instanceof AgentError && error.code === 'storage_queue_full')
            return problem(error.code, 429);
          if (error instanceof AgentError && error.code === 'conversation_window_changed')
            return problem(error.code, 409);
          if (error instanceof AgentError && error.code === 'store_changed')
            return problem(error.code, 410);
          if (error instanceof AgentError && error.code === 'cursor_expired')
            return problem(error.code, 410);
          if (error instanceof AgentError && error.code === 'cursor_ahead')
            return problem(error.code, 409);
          if (error instanceof AgentError && error.code === 'session_not_found')
            return problem(error.code, 404);
          return problem('events_unavailable', 503);
        }
      },
    });
    listener = server;
    address = `127.0.0.1:${server.port}`;
    const closing = Promise.withResolvers<void>();
    port.on('message', (message: unknown) => {
      if (message === 'close') closing.resolve();
    });
    port.on('close', () => closing.resolve());
    // Advertise the authenticated listener before doing per-reader profile I/O.
    // Every read waits for its own connection to verify the bootstrapped Store.
    port.postMessage({ endpoint: `http://${address}` });
    setImmediate(() => {
      void eventLane.warm().catch(() => {});
      void childLane.warm().catch(() => {});
    });
    await closing.promise;
  } finally {
    try {
      await release();
      port.postMessage({ closed: true });
    } finally {
      port.close();
    }
  }
}
