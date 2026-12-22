import { type MessagePort, Worker } from 'node:worker_threads';
import type { ArtifactStore } from '@kite-ai/agent/artifacts';
import { developmentWorkspaceLoader } from '@kite-ai/agent/platform-runtime';
import {
  createSqliteEventLane,
  createSqliteReadLane,
  type ReaderAttachment,
  remoteReader,
} from '@kite-ai/agent/sqlite';
import { AgentError } from '@kite-ai/agent/storage';
import type { PrivateStartup } from './bootstrap';
import { createEventFeed, EventFeedFailure } from './event-feed';
import { type FetchListener, listenFetch } from './fetch-listener';
import { HttpFailure } from './http/request-validation';

export type DesktopEventWorkerData = {
  kind: 'desktop-event-feed';
  sharedReads?: true;
  profile: PrivateStartup['profile'];
  storeId: string;
  subjectId: string;
  token: string;
};

/** The private bootstrap comes from the admitted paired Service, after SQLite initialization. */
export async function openDesktopEventHost(
  entry: URL,
  input: DesktopEventWorkerData,
  attach?: (ports: ReaderAttachment) => void,
) {
  const worker = new Worker(entry, {
    workerData: attach ? { ...input, sharedReads: true } : input,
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
  worker.on(
    'message',
    (frame: { endpoint?: unknown; closed?: true; attach?: ReaderAttachment } | null) => {
      if (frame?.attach && attach) return attach(frame.attach);
      if (frame?.closed) released = true;
      else if (typeof frame?.endpoint === 'string') boot.resolve(frame.endpoint);
      else boot.reject(new AgentError('events_unavailable'));
    },
  );
  const timeout = setTimeout(() => boot.reject(new AgentError('events_unavailable')), 2500);
  try {
    const endpoint = await boot.promise;
    ready = true;
    let closing: Promise<void> | undefined;
    return {
      endpoint,
      warmChild() {
        if (closing) return;
        try {
          worker.postMessage('warm-child');
        } catch {
          // The direct child read owns failure handling if this host has already exited.
        }
      },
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
  const eventLane = createSqliteEventLane(input.profile, input.storeId);
  const childLane = createSqliteReadLane(input.profile, input.storeId, undefined, {
    native: true,
    host: input.sharedReads
      ? remoteReader((attach) => port.postMessage({ attach }, [attach.reader, attach.lifetime]))
      : undefined,
  });
  const store = eventLane.store;
  const childStore = childLane.store;
  let listener: FetchListener | undefined;
  let readerView:
    | ReturnType<typeof import('@kite-ai/agent/storage').createConversationObservation>
    | undefined;
  let childModule: Promise<typeof import('./desktop-child-observation')> | undefined;
  function loadChild() {
    if (!childModule) {
      void childLane.warm().catch(() => {});
      childModule = import('./desktop-child-observation').catch((error) => {
        childModule = undefined;
        throw error;
      });
    }
    return childModule;
  }
  let artifacts: ArtifactStore | undefined;
  const shutdown = new AbortController();
  const feed = createEventFeed(
    {
      getNotifications: (input, signal) => store.getChanges(input, signal),
      getMetadata: (signal) => store.getMetadata(signal),
    },
    () => false,
  );
  function observation({ createConversationObservation }: Awaited<ReturnType<typeof loadChild>>) {
    readerView ??= createConversationObservation(childStore, {
      async read(request) {
        const { createArtifactStore } = await import('@kite-ai/agent/artifacts');
        shutdown.signal.throwIfAborted();
        artifacts ??= createArtifactStore({ profile: input.profile, store: childStore });
        return artifacts.read(request);
      },
    });
    return readerView;
  }
  async function release() {
    shutdown.abort(new EventFeedFailure('service_draining', 503));
    const http = await Promise.allSettled([feed.close(), listener?.stop(true)]);
    const owner = await Promise.allSettled([artifacts?.close()]);
    const readers = await Promise.allSettled([store.close(), childStore.close()]);
    const failures = [...http, ...owner, ...readers].flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (failures.length)
      throw new AggregateError(failures, 'desktop_event_host_cleanup_unconfirmed');
  }
  try {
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
          signal.throwIfAborted();
          const child = await loadChild();
          signal.throwIfAborted();
          const {
            conversationWindowResponse,
            MessageChangesQuerySchema,
            MessageChangesPageSchema,
            SessionViewSchema,
            deferredHistoryText,
            executionResponse,
            messageResponses,
          } = child;
          if (match[2] === 'conversation-window')
            return await conversationWindowResponse(
              observation(child),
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
          const checked = MessageChangesQuerySchema.safeParse(
            Object.fromEntries(
              [...url.searchParams].map(([key, value]) => [
                key,
                key === 'limit' ? Number(value) : value,
              ]),
            ),
          );
          if (!checked.success) return problem('invalid_request', 400);
          const { storeId, previews, ...pagination } = checked.data;
          const reader = observation(child);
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
            MessageChangesPageSchema.parse({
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
      else if (message === 'warm-child' && !shutdown.signal.aborted)
        void loadChild().catch(() => {});
    });
    port.on('close', () => closing.resolve());
    // Advertise the authenticated listener before doing per-reader profile I/O.
    // Every read waits for its own connection to verify the bootstrapped Store.
    port.postMessage({ endpoint: `http://${address}` });
    setImmediate(() => {
      void eventLane.warm().catch(() => {});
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
