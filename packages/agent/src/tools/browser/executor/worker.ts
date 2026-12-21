import { AsyncLocalStorage } from 'node:async_hooks';
import { createInterface } from 'node:readline';
import { start } from 'node:repl';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';

import {
  browserScriptFragmentBytes,
  browserScriptFrameBytes,
  browserScriptOutputBytes,
  browserScriptPendingCalls,
  browserScriptResultBytes,
  browserScriptWireBytes,
} from './limits';
import { scriptBrowser, scriptCells } from './script-browser';

// This interpreter runs only inside the OS sandbox. REPL is a language facility,
// not the security boundary. No host credential, endpoint or session token enters it.
let computer = false;
function send(frame: object, serialized?: string) {
  let encoded = serialized ?? JSON.stringify(frame);
  const limit = computer ? 16384 : browserScriptResultBytes;
  // Inspect the wire copy so a user toJSON() runs once. Oversized final
  // material never causes release or replay of a previous side effect.
  if (Buffer.byteLength(encoded) > limit) {
    const { type, batch, id, method, pending, value, args } = JSON.parse(encoded);
    if (type === 'done' && Buffer.byteLength(JSON.stringify(value ?? null)) > limit) {
      encoded = JSON.stringify({ type, batch, pending, error: 'browser_script_result_limit' });
    } else if (
      type === 'call' &&
      (method === 'handoff' || method === 'finish') &&
      Buffer.byteLength(JSON.stringify(args?.result ?? null)) > limit
    ) {
      encoded = JSON.stringify({ type, batch, id, method, args: { resultTooLarge: true } });
    }
  }
  const bytes = Buffer.from(encoded);
  if (computer || bytes.length < browserScriptFrameBytes) {
    process.stdout.write(`${encoded}\n`);
    return;
  }
  if (bytes.length > browserScriptWireBytes) throw Error('browser_executor_result_limit');
  const identity = JSON.parse(encoded).batch;
  for (let offset = 0; offset < bytes.length; offset += browserScriptFragmentBytes) {
    const content = bytes.subarray(offset, offset + browserScriptFragmentBytes).toString('base64');
    process.stdout.write(
      `${JSON.stringify({ type: 'fragment', batch: identity, offset, total: bytes.length, content })}\n`,
    );
  }
}
const diagnostics = new PassThrough();
const interpreter = start({
  input: new PassThrough(),
  output: diagnostics,
  terminal: false,
  prompt: '',
});
type Evaluation = { id: number; open: boolean; outputBytes: number };
const evaluations = new AsyncLocalStorage<Evaluation>();
let batch = 0,
  sequence = 0;
let active: Evaluation | undefined;
function errorSummary(text: string): string {
  const header = text
    .split(/\r?\n/)
    .map((line) =>
      stripVTControlCharacters(line)
        .trim()
        .replace(/^Uncaught:?\s*/, ''),
    )
    .find((line) =>
      /^(?:TypeError|ReferenceError|SyntaxError|RangeError|EvalError|URIError|AggregateError|Error):(?:\s|$)/.test(
        line,
      ),
    );
  if (!header) return 'browser_executor_evaluation_failed';
  let summary = '',
    size = 0;
  for (const character of header) {
    const bytes = Buffer.byteLength(character);
    if (size + bytes > 512) break;
    summary += character;
    size += bytes;
  }
  return summary;
}
let diagnostic: { origin: Evaluation; chunks: Buffer[]; size: number } | undefined;
// Bun's built-in REPL sends rejected top-level await to its output instead of
// its eval callback. This output has no prompts or normal result printing here.
diagnostics.on('data', (bytes: Buffer) => {
  const origin = evaluations.getStore();
  if (!origin || origin !== active || (diagnostic ? diagnostic.origin !== origin : !origin.open))
    return;
  if (!diagnostic) {
    origin.open = false; // Seal this evaluation, including callbacks it created.
    diagnostic = { origin, chunks: [], size: 0 };
    setImmediate(() => {
      const captured = diagnostic!;
      diagnostic = undefined;
      // Streaming decode drops an incomplete UTF8 tail at the bounded buffer edge.
      const text = new TextDecoder().decode(Buffer.concat(captured.chunks), { stream: true });
      send({
        type: 'done',
        batch: captured.origin.id,
        pending: pending.size,
        error: errorSummary(text),
      });
    });
  }
  const chunk = bytes.subarray(0, Math.max(0, 2048 - diagnostic.size));
  if (chunk.byteLength) diagnostic.chunks.push(Buffer.from(chunk));
  diagnostic.size += chunk.byteLength;
});
const pending = new Map<
  number,
  { resolve(value: unknown): void; reject(error: Error): void; bytes: number }
>();
let pendingBytes = 0;
// Bun otherwise exits on a rejection created by a retired evaluation. Its
// process event can lose ALS; never attribute an unscoped, detached rejection
// to the active evaluation. Awaited evaluation failures still use the REPL
// callback/diagnostic path. Host operations and their failures live outside here.
process.on('unhandledRejection', (reason) => {
  const origin = evaluations.getStore();
  if (!origin || origin !== active || !origin.open) return;
  origin.open = false;
  send({
    type: 'done',
    batch: origin.id,
    pending: pending.size,
    error: errorSummary(reason instanceof Error ? `${reason.name}: ${reason.message}` : ''),
  });
});
function call(method: string, args: unknown = null): Promise<unknown> {
  const origin = evaluations.getStore();
  if (!origin || origin !== active || !origin.open)
    return Promise.reject(Error('browser_executor_no_batch'));
  const id = sequence + 1;
  const frame = { type: 'call', batch: origin.id, id, method, args };
  const serialized = JSON.stringify(frame);
  const bytes = Buffer.byteLength(serialized);
  if (
    !computer &&
    (pending.size >= browserScriptPendingCalls || pendingBytes + bytes > browserScriptWireBytes * 2)
  ) {
    // Guest-side backpressure guard stops bulk enqueueing before building an
    // unbounded stdout buffer. The Host still verifies every received call.
    origin.open = false;
    send({
      type: 'done',
      batch: origin.id,
      pending: pending.size,
      error: 'browser_executor_call_limit',
    });
    return Promise.reject(Error('browser_executor_call_limit'));
  }
  sequence = id;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, bytes });
    pendingBytes += bytes;
    send(frame, serialized);
  });
}
const prepareScript = scriptCells(
  (require('@babel/parser') as typeof import('@babel/parser')).parse,
);

interpreter.context.console = Object.freeze({
  log: (...values: unknown[]) => {
    const origin = evaluations.getStore();
    if (!origin || origin !== active || !origin.open) return;
    const content = values
      .map((value) => (typeof value === 'string' ? value : JSON.stringify(value)))
      .join(' ');
    const bytes = Buffer.byteLength(content) + 1;
    if (origin.outputBytes + bytes > (computer ? 16384 : browserScriptOutputBytes))
      throw Error('browser_executor_output_limit');
    origin.outputBytes += bytes;
    send({ type: 'output', batch: origin.id, content });
  },
});
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
let incoming: { total: number; received: number; chunks: Buffer[] } | undefined;
lines.on('line', (line) => {
  try {
    if (Buffer.byteLength(line) > 131072) throw Error('browser_executor_frame_limit');
    let frame = JSON.parse(line);
    if (frame.type === 'fragment') {
      if (
        computer ||
        frame.batch !== batch ||
        !Number.isSafeInteger(frame.total) ||
        frame.total <= 131000 ||
        frame.total > browserScriptWireBytes ||
        typeof frame.content !== 'string' ||
        frame.content.length > Math.ceil(browserScriptFragmentBytes / 3) * 4 ||
        !Number.isSafeInteger(frame.offset)
      )
        throw Error('browser_executor_frame_limit');
      const chunk = Buffer.from(frame.content, 'base64');
      incoming ??= { total: frame.total, received: 0, chunks: [] };
      const fragment = incoming;
      if (
        frame.total !== fragment.total ||
        frame.offset !== fragment.received ||
        chunk.toString('base64') !== frame.content ||
        !chunk.length ||
        chunk.length !== Math.min(browserScriptFragmentBytes, fragment.total - fragment.received)
      )
        throw Error('browser_executor_protocol');
      fragment.chunks.push(chunk);
      fragment.received += chunk.length;
      if (fragment.received !== fragment.total) return;
      incoming = undefined;
      frame = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(
          Buffer.concat(fragment.chunks, fragment.total),
        ),
      );
      if (frame.type !== 'result' || frame.batch !== batch)
        throw Error('browser_executor_protocol');
    } else if (incoming) throw Error('browser_executor_protocol');
    if (frame.type === 'result' && frame.batch === batch && Number.isSafeInteger(frame.id)) {
      const waiter = pending.get(frame.id);
      if (!waiter) throw Error('browser_executor_unknown_response');
      pending.delete(frame.id);
      pendingBytes -= waiter.bytes;
      if (frame.error) waiter.reject(Error(frame.error));
      else waiter.resolve(frame.value);
    } else if (
      frame.type === 'execute' &&
      !active?.open &&
      pending.size === 0 &&
      !diagnostic &&
      Number.isSafeInteger(frame.batch) &&
      frame.batch > batch &&
      typeof frame.code === 'string'
    ) {
      if (!batch) {
        computer = frame.computer === true;
        if (computer) {
          interpreter.context.computer = Object.freeze(
            Object.fromEntries(
              [
                'status',
                'launch',
                'snapshot',
                'click',
                'drag',
                'doubleClick',
                'rightClick',
                'scroll',
                'press',
                'wait',
                'setValue',
                'open',
                'save',
              ].map((method) => [method, (args: unknown = {}) => call(method, args)]),
            ),
          );
        } else interpreter.context.browser = scriptBrowser(call);
      }
      batch = frame.batch;
      const origin: Evaluation = { id: batch, open: true, outputBytes: 0 };
      active = origin;
      const code = prepareScript(frame.code);
      evaluations.run(origin, () =>
        interpreter.eval(`${code}\n`, interpreter.context, 'browser-use', (error, value) => {
          if (!origin.open || active !== origin) return;
          // Unawaited effects cannot leak into the next batch.
          if (pending.size) error = Error('browser_executor_unawaited_calls');
          origin.open = false;
          try {
            send({
              type: 'done',
              batch: origin.id,
              pending: pending.size,
              ...(error
                ? { error: errorSummary(`${error.name}: ${error.message}`) }
                : { value: value === undefined ? null : value }),
            });
          } catch {
            send({
              type: 'done',
              batch: origin.id,
              pending: pending.size,
              error: 'browser_executor_result_not_json',
            });
          }
        }),
      );
    } else throw Error('browser_executor_protocol');
  } catch {
    process.exit(125);
  }
});
lines.on('close', () => process.exit(0));
send({ type: 'ready' });
