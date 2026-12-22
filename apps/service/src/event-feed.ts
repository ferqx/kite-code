import { BroadcastChannel } from 'node:worker_threads';
import type { AgentRuntime } from '@kite-ai/agent';
import { storeEventNotificationName } from '@kite-ai/agent/sqlite';
import { AgentError } from '@kite-ai/agent/storage';
import { createEventWatermark } from './event-watermark';
import { id, streamSchemas as schemas } from './http/schema/event-stream';

const committed = schemas.StreamReady.omit({ highWaterCursor: true }).extend({
  events: schemas.Change.array().min(1),
});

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
  function notificationFloor(metadata: { replayFloor: string; lastChangeCursor: string }) {
    const retained = BigInt(metadata.replayFloor);
    if (replayEventBudget === undefined) return retained;
    const bounded = BigInt(metadata.lastChangeCursor) - replayEventBudget;
    return bounded > retained ? bounded : retained;
  }
  let notifications: BroadcastChannel | undefined;
  const shutdown = new AbortController();
  const active = new Set<Promise<unknown>>();
  const track = <T>(task: Promise<T>) => {
    active.add(task);
    const done = () => active.delete(task);
    void task.then(done, done);
    return task;
  };
  const watermark = createEventWatermark((signal) => track(reader.getMetadata(signal)), busy);
  function publish(packet: unknown) {
    const parsed = committed.safeParse(packet);
    if (!parsed.success) return watermark.wake();
    const { events } = parsed.data;
    for (let i = 1; i < events.length; i++)
      if (BigInt(events[i]!.cursor) !== BigInt(events[i - 1]!.cursor) + 1n) return watermark.wake();
    watermark.publish({ ...parsed.data, lastChangeCursor: events.at(-1)!.cursor });
  }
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
      (sessionIds.length > 32 || sessionIds.some((sessionId) => !id.safeParse(sessionId).success))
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
    // Subscribe only to the Store verified by the authorized durable baseline.
    if (!notifications) {
      notifications = new BroadcastChannel(storeEventNotificationName(baseline.metadata.storeId));
      notifications.onmessage = (message) => publish(message.data);
      notifications.unref();
    }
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
              let page: {
                metadata: Pick<
                  typeof baseline.metadata,
                  'storeId' | 'replayFloor' | 'lastChangeCursor'
                >;
                events: typeof baseline.events;
              } = baseline;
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
                  // Check global continuity before filtering. A missed commit or an
                  // overlapping packet is recovered by the durable scoped scan below.
                  if (head.events && BigInt(head.events[0]!.cursor) === BigInt(scanCursor) + 1n) {
                    page = {
                      metadata: head,
                      events: sessionIds.length
                        ? head.events.filter(
                            (event) =>
                              event.sessionId !== null && sessionIds.includes(event.sessionId),
                          )
                        : head.events,
                    };
                    continue;
                  }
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
    publish,
    wake: watermark.wake,
    async close() {
      notifications?.close();
      shutdown.abort(new EventFeedFailure('service_draining', 503));
      await Promise.allSettled(active);
    },
  };
}
