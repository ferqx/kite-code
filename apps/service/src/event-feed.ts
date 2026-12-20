import { AgentError, type AgentRuntime } from '@kite-ai/agent';
import { createEventWatermark } from './event-watermark';
import { schemas } from './http/schema';

export class EventFeedFailure extends Error {
  readonly code: string;
  readonly status: 400 | 410 | 503;
  constructor(code: string, status: 400 | 410 | 503) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

export function createEventFeed(
  reader: {
    getNotifications(
      input: Parameters<AgentRuntime['getChanges']>[0],
      signal?: AbortSignal,
    ): ReturnType<AgentRuntime['getChanges']>;
    getMetadata(signal?: AbortSignal): ReturnType<AgentRuntime['getEventWatermark']>;
  },
  busy: () => boolean,
  budget = 256 * 1024,
  replayEventBudget?: bigint,
) {
  if (replayEventBudget !== undefined && replayEventBudget <= 0n)
    throw new EventFeedFailure('invalid_notification_budget', 400);
  // This watermark belongs to transport only. Never advance the Store's
  // semantic replay floor, which is shared by control, history and evidence reads.
  function notificationFloor(metadata: Awaited<ReturnType<AgentRuntime['getEventWatermark']>>) {
    const retained = BigInt(metadata.replayFloor);
    if (replayEventBudget === undefined) return retained;
    const bounded = BigInt(metadata.lastChangeCursor) - replayEventBudget;
    return bounded > retained ? bounded : retained;
  }
  const shutdown = new AbortController();
  const active = new Set<Promise<unknown>>();
  const track = <T>(task: Promise<T>) => {
    active.add(task);
    const done = () => active.delete(task);
    void task.then(done, done);
    return task;
  };
  const watermark = createEventWatermark((signal) => track(reader.getMetadata(signal)), busy);
  const response = async (request: Request, noIdleTimeout: () => void) => {
    shutdown.signal.throwIfAborted();
    const query = new URL(request.url).searchParams;
    const storeId = query.get('storeId');
    if (!storeId) throw new EventFeedFailure('store_id_required', 400);
    let scanCursor = query.get('after') ?? '0';
    if (!/^(0|[1-9][0-9]{0,18})$/.test(scanCursor) || BigInt(scanCursor) > 9223372036854775807n)
      throw new EventFeedFailure('invalid_cursor', 400);
    const sessionIds = query.getAll('sessionId');
    if (
      sessionIds &&
      (sessionIds.length > 32 ||
        sessionIds.some((id) => !schemas.Session.shape.id.safeParse(id).success))
    )
      throw new EventFeedFailure('invalid_scope', 400);
    const scope = sessionIds.length ? { sessionIds } : {};
    const abort = new AbortController();
    const signal = AbortSignal.any([request.signal, shutdown.signal, abort.signal]);
    signal.throwIfAborted();
    const baseline = await track(
      reader.getNotifications({ after: scanCursor, limit: 100, ...scope }, signal),
    );
    signal.throwIfAborted();
    if (baseline.metadata.storeId !== storeId) throw new EventFeedFailure('store_changed', 410);
    if (BigInt(scanCursor) < notificationFloor(baseline.metadata))
      throw new EventFeedFailure('cursor_expired', 410);
    noIdleTimeout();
    const stream = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          const send = (event: string, data: unknown, id?: string) => {
            const frame = new TextEncoder().encode(
              `${id ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
            );
            if (frame.byteLength > budget || (controller.desiredSize ?? 0) < frame.byteLength) {
              abort.abort();
              return false;
            }
            controller.enqueue(frame);
            return true;
          };
          const task = (async () => {
            try {
              if (
                !send(
                  'ready',
                  schemas.StreamReady.parse({
                    storeId,
                    replayFloor: String(notificationFloor(baseline.metadata)),
                    highWaterCursor: baseline.metadata.lastChangeCursor,
                  }),
                )
              )
                return;
              let page = baseline;
              let heartbeatAt = Date.now();
              while (!signal.aborted) {
                if (page.metadata.storeId !== storeId) {
                  send('reset', { code: 'store_changed' });
                  break;
                }
                if (BigInt(scanCursor) < notificationFloor(page.metadata)) {
                  send('reset', { code: 'cursor_expired' });
                  break;
                }
                for (const change of page.events) {
                  if (
                    signal.aborted ||
                    !send('change', schemas.Change.parse(change), change.cursor)
                  )
                    break;
                  scanCursor = change.cursor;
                }
                if (signal.aborted) break;
                if (Date.now() - heartbeatAt >= 15_000) {
                  if (!send('heartbeat', {})) break;
                  heartbeatAt = Date.now();
                }
                if (page.events.length < 100) {
                  if (scanCursor !== page.metadata.lastChangeCursor) {
                    if (
                      !send(
                        'checkpoint',
                        schemas.StreamCheckpoint.parse({
                          storeId,
                          cursor: page.metadata.lastChangeCursor,
                        }),
                        page.metadata.lastChangeCursor,
                      )
                    )
                      break;
                    scanCursor = page.metadata.lastChangeCursor;
                  }
                  const head = await watermark.next(signal);
                  if (!head) break;
                  if (head.storeId !== storeId || head.lastChangeCursor === scanCursor) {
                    page = { metadata: head, events: [] };
                    continue;
                  }
                }
                if (!signal.aborted)
                  page = await reader.getNotifications(
                    { after: scanCursor, limit: 100, ...scope },
                    signal,
                  );
              }
            } catch (error) {
              const code = error instanceof AgentError ? error.code : 'events_unavailable';
              // A temporary saturated read lane can resume from the last applied cursor.
              if (!signal.aborted && code !== 'storage_queue_full' && code !== 'worker_unavailable')
                send('reset', { code });
            } finally {
              try {
                controller.close();
              } catch {
                /* Consumer already cancelled. */
              }
            }
          })();
          track(task);
        },
        cancel() {
          abort.abort();
        },
      },
      { highWaterMark: budget, size: (chunk) => chunk?.byteLength ?? 0 },
    );
    return new Response(stream, {
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        'x-accel-buffering': 'no',
      },
    });
  };

  return {
    response,
    wake: watermark.wake,
    async close() {
      shutdown.abort(new EventFeedFailure('service_draining', 503));
      await Promise.allSettled(active);
    },
  };
}
