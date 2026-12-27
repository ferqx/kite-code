import type { ModelSteering } from '@kite-ai/ai';
import type { createCompatibleModelBinding } from '@kite-ai/ai/sdk';
import type { WebSocket } from 'undici';

type SteeringFetch = NonNullable<
  Parameters<typeof createCompatibleModelBinding>[0]['steeringFetch']
>;
type Socket =
  | Pick<
      WebSocket,
      'onopen' | 'onclose' | 'onerror' | 'onmessage' | 'close' | 'send' | 'readyState'
    >
  | globalThis.WebSocket;
type Connection = { socket: Socket; dispose(): void };
type Open = (headers: Record<string, string>) => Connection;
type Item = { role?: string; type?: string; content?: string | { type: string; text?: string }[] };
type Request = {
  identity: string;
  settings: string;
  input: Item[];
  applied: number;
  notice?: string;
};

function text(item: Item | undefined) {
  if (!item || item.role !== 'user' || (item.type && item.type !== 'message')) return;
  if (typeof item.content === 'string') return item.content;
  if (item.content?.length === 1 && item.content[0]?.type === 'input_text')
    return item.content[0].text;
  return undefined;
}

function sameInput(sent: Item[], returned: Item[] | string | undefined) {
  if (typeof returned === 'string') return sent.length === 1 && text(sent[0]) === returned;
  return (
    Array.isArray(returned) &&
    returned.length === sent.length &&
    sent.every((item, index) => text(item) === text(returned[index]))
  );
}

// The server already has the original input, including the unchanged host
// capacity notice. Only send the applied user suffix, never a rebuilt prompt.
function additions(previous: Request, next: Request, steering: ModelSteering) {
  if (
    previous.identity !== next.identity ||
    previous.settings !== next.settings ||
    previous.notice !== next.notice
  )
    return;
  const offset = previous.input.length - (next.notice ? 1 : 0);
  if (
    next.notice &&
    (text(previous.input.at(-1)) !== next.notice ||
      JSON.stringify(previous.input.at(-1)) !== JSON.stringify(next.input.at(-1)))
  )
    return;
  const count = next.input.length - previous.input.length;
  if (count < 1 || count !== next.applied - previous.applied || offset < 0) return;
  const extra = next.input.slice(offset, offset + count);
  const admitted = steering.inputs.slice(-count);
  if (!extra.every((item, i) => !!admitted[i] && text(item) === admitted[i])) return;
  if (
    !previous.input
      .slice(0, offset)
      .every((item, i) => JSON.stringify(item) === JSON.stringify(next.input[i]))
  )
    return;
  return extra;
}

const parked = new WeakMap<AbortSignal, ResponsesStream>();
// A disconnect can occur after one attempt detaches but before its successor
// binds. Preserve the no-replay decision across that gap, for this step only.
const uncertain = new WeakSet<AbortSignal>();
const encoder = new TextEncoder();
const lost = () => new Error('model_stream_unavailable');

async function connect(open: Open, headers: Record<string, string>, signal: AbortSignal) {
  signal.throwIfAborted();
  let connection: Connection;
  try {
    connection = open(headers);
  } catch {
    return;
  }
  const { socket } = connection;
  const ready = Promise.withResolvers<boolean>();
  const fail = () => ready.resolve(false);
  const timeout = setTimeout(fail, 4000);
  socket.onopen = () => ready.resolve(true);
  socket.onerror = socket.onclose = fail;
  signal.addEventListener('abort', fail, { once: true });
  const opened = await ready.promise;
  clearTimeout(timeout);
  signal.removeEventListener('abort', fail);
  if (opened && !signal.aborted && socket.readyState === 1) return connection;
  socket.close();
  connection.dispose();
  signal.throwIfAborted();
  return undefined;
}

/** A socket is owned by a single loop step, not by a session or an API key. */
class ResponsesStream {
  private id?: string;
  private phase: 'starting' | 'reasoning' | 'other' | 'ended' = 'starting';
  private readonly pending: Item[][] = [];
  private readonly accepted = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private sink?: {
    control: ModelSteering;
    ready: ReturnType<typeof Promise.withResolvers<Response | undefined>>;
    body?: ReadableStreamDefaultController<Uint8Array>;
    afterCreated?: () => void;
  };

  private readonly connection: Connection;
  private readonly lifetime: AbortSignal;
  private request: Request;
  constructor(connection: Connection, lifetime: AbortSignal, request: Request) {
    this.connection = connection;
    this.lifetime = lifetime;
    this.request = request;
    const { socket } = connection;
    socket.onmessage = ({ data }: { data: unknown }) => {
      try {
        this.event(JSON.parse(String(data)));
      } catch {
        this.fail();
      }
    };
    socket.onclose = socket.onerror = this.fail;
    lifetime.addEventListener('abort', this.fail, { once: true });
  }

  resume(request: Request, control: ModelSteering) {
    const extra = additions(this.request, request, control);
    if (!extra || !this.id || (!this.pending.length && this.phase !== 'reasoning')) {
      this.fail();
      return;
    }
    return this.send(control, { type: 'response.steer', input: extra }, request);
  }

  send(
    control: ModelSteering,
    event: Record<string, unknown> & { input: Item[] },
    request?: Request,
  ): Promise<Response | undefined> {
    const ready = Promise.withResolvers<Response | undefined>();
    this.sink = { control, ready };
    control.interrupt = this.park;
    control.signal.addEventListener('abort', this.fail, { once: true });
    clearTimeout(this.timer);
    this.timer = setTimeout(this.fail, 45000);
    const submit = () => {
      try {
        if (
          control.signal.aborted ||
          this.lifetime.aborted ||
          this.connection.socket.readyState !== 1
        )
          throw lost();
        if (request) {
          this.request = request;
          this.pending.push(event.input);
          event.previous_response_id = this.id;
        }
        this.connection.socket.send(JSON.stringify(event));
      } catch {
        this.fail();
      }
    };
    // Never target a finished parent. If another steer arrives before the
    // successor exists, keep the unsent suffix in the next request comparison.
    if (this.phase === 'ended') this.sink.afterCreated = submit;
    else submit();
    return ready.promise;
  }

  private detach() {
    const current = this.sink;
    if (current) {
      current.control.signal.removeEventListener('abort', this.fail);
      current.control.interrupt = undefined;
      this.sink = undefined;
    }
    return current;
  }

  // The local attempt ends immediately. Hold only a live reasoning item (or
  // an already submitted steer) until the next normal Store dispatch gate.
  private park = () => {
    if (!this.id || (!this.pending.length && this.phase !== 'reasoning')) return;
    const prior = this.detach();
    if (!prior) return;
    parked.set(this.lifetime, this);
    clearTimeout(this.timer);
    this.timer = setTimeout(this.fail, 5000);
    prior.body?.error(lost());
    prior.ready.reject(lost());
  };

  private close() {
    if (this.disposed) return;
    this.disposed = true;
    if (parked.get(this.lifetime) === this) parked.delete(this.lifetime);
    this.lifetime.removeEventListener('abort', this.fail);
    clearTimeout(this.timer);
    this.connection.socket.onmessage = null;
    this.connection.socket.close();
    this.connection.dispose();
  }

  fail = () => {
    if (this.disposed) return;
    const current = this.detach();
    if (this.pending.length && !this.lifetime.aborted) uncertain.add(this.lifetime);
    if (current) {
      if (this.pending.length) current.control.unconfirmed = true;
      current.body?.error(lost());
      current.ready.reject(lost());
    }
    this.close();
  };

  private event(event: {
    type: string;
    response?: {
      id: string;
      previous_response_id?: string;
      incomplete_details?: { reason?: string };
    };
    item?: Item;
    steer?: { id?: string; previous_response_id: string; input?: string | Item[] };
  }) {
    if (this.disposed) return;
    const { type, response, steer } = event;
    const current = this.sink;
    if (type === 'response.steer.accepted') {
      if (
        !steer?.id ||
        steer.previous_response_id !== this.id ||
        this.accepted.has(steer.id) ||
        this.accepted.size >= this.pending.length
      )
        return this.fail();
      this.accepted.add(steer.id);
      return;
    }
    if (
      type === 'response.steer.failed' &&
      this.pending.length === 1 &&
      steer &&
      steer.previous_response_id === this.id &&
      (this.accepted.size
        ? !!steer.id && this.accepted.has(steer.id)
        : sameInput(this.pending[0]!, steer.input))
    ) {
      // Explicit non-commit only. A timeout, dropped socket or mere acceptance
      // never authorizes a second submission.
      this.detach()?.ready.resolve(undefined);
      this.close();
      return;
    }
    if (type === 'error' || type === 'response.steer.pending' || type === 'response.steer.failed')
      return this.fail();
    if (type === 'response.created') {
      if (
        !response?.id ||
        response.id === this.id ||
        (this.id &&
          (!this.pending.length ||
            this.phase !== 'ended' ||
            response.previous_response_id !== this.id ||
            this.accepted.size !== this.pending.length))
      )
        return this.fail();
      this.id = response.id;
      this.phase = 'starting';
      this.pending.length = 0;
      this.accepted.clear();
      if (!current) return;
      if (current.afterCreated) {
        const submit = current.afterCreated;
        current.afterCreated = undefined;
        return submit();
      }
      clearTimeout(this.timer);
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          current.body = controller;
        },
        cancel: () => {
          if (this.sink === current) this.fail();
        },
      });
      current.ready.resolve(
        new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
      );
    }
    if (type === 'response.output_item.added')
      this.phase = event.item?.type === 'reasoning' ? 'reasoning' : 'other';
    if (type === 'response.output_text.delta' || type === 'response.function_call_arguments.delta')
      this.phase = 'other';
    if (type === 'response.output_item.done') this.phase = 'other';
    const terminal =
      type === 'response.completed' ||
      type === 'response.incomplete' ||
      type === 'response.failed' ||
      type === 'response.cancelled';
    if (terminal) {
      if (!this.id || response?.id !== this.id) return this.fail();
      this.phase = 'ended';
    }
    // Do not project late output, tool declarations or terminal events from
    // the superseded execution into the next execution.
    if (this.pending.length || !current) {
      if (
        terminal &&
        (!this.pending.length ||
          type === 'response.failed' ||
          type === 'response.cancelled' ||
          (type === 'response.incomplete' && response?.incomplete_details?.reason !== 'steered'))
      )
        this.fail();
      return;
    }
    if (!current.body) return;
    current.body.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'));
    if (terminal) {
      current.body.close();
      this.detach();
      this.close();
    }
  }
}

export function responsesSteering(identity: string, open: Open): SteeringFetch {
  return (http, control) =>
    Object.assign(
      async (url: Parameters<typeof http>[0], init?: Parameters<typeof http>[1]) => {
        const { lifetime, signal } = control;
        const prior = parked.get(lifetime);
        parked.delete(lifetime);
        const checkHandoff = () => {
          lifetime.throwIfAborted();
          signal.throwIfAborted();
          if (uncertain.has(lifetime)) {
            control.unconfirmed = true;
            throw lost();
          }
        };
        const fallback = () => {
          prior?.fail();
          checkHandoff();
          return http(url, init);
        };
        checkHandoff();
        if (
          String(url) !== 'https://api.openai.com/v1/responses' ||
          init?.method !== 'POST' ||
          typeof init.body !== 'string'
        )
          return fallback();
        const { stream, input, ...settings } = JSON.parse(init.body);
        if (
          stream !== true ||
          settings.store !== false ||
          !Array.isArray(input) ||
          settings.conversation ||
          settings.previous_response_id ||
          settings.context_management ||
          settings.tools?.some(
            (tool: { type: string; execution?: string }) =>
              tool.type !== 'function' &&
              !(tool.type === 'tool_search' && tool.execution === 'client'),
          )
        )
          return fallback();
        const headers = new Headers(init.headers);
        const authorization = headers.get('authorization');
        if (!authorization) return fallback();
        const request = {
          identity,
          settings: JSON.stringify(settings),
          input,
          applied: control.inputs.length,
          notice: control.trailingNotice,
        };
        if (prior) {
          const reply = await prior.resume(request, control);
          return reply ?? fallback();
        }
        const connection = await connect(
          open,
          { authorization, 'user-agent': headers.get('user-agent') ?? 'Kite-Code' },
          signal,
        );
        if (!connection) return fallback();
        const socket = new ResponsesStream(connection, lifetime, request);
        return (
          (await socket.send(control, { ...settings, type: 'response.create', input })) ??
          fallback()
        );
      },
      { preconnect: http.preconnect },
    );
}
