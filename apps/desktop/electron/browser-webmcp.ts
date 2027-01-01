import { randomUUID } from 'node:crypto';
import { checkedInput, checkedOutput, readSchema, type ToolSchema } from './browser-webmcp-policy';

type ToolHint = {
  name: string;
  readOnlyHint: boolean;
  invocable: boolean;
  inputKeys?: string[];
  requiredKeys?: string[];
  inputType?: 'string';
};
type Report = {
  available: boolean;
  declaredCount: number;
  readOnlyHints: number;
  invocable: boolean;
  tools: ToolHint[];
  truncated: boolean;
};
type Contents = Pick<Electron.WebContents, 'debugger' | 'getURL'>;
const busy = new WeakSet<Electron.Debugger>();

// The browser protocol describes readOnly as a hint. It does not attest to
// effects or bind invocation to a registration generation.
function displayable(name: string) {
  return (
    name.length <= 40 &&
    /^[a-z][a-zA-Z]{0,15}(?:[_-][a-zA-Z]{1,16}){0,3}$/.test(name) &&
    !/auth|secret|password|passwd|token|code|key|session|cookie|credential|sign.?in|log.?in|account|identity|profile|otp|pin|payment|wallet|bank|credit|private|mail|phone|address|upload|download|script|prompt|instruction|ignore|override|system|execute|eval|admin|delete|reset|sudo|shell/i.test(
      name,
    )
  );
}

function unavailable(): Report {
  return {
    available: false,
    declaredCount: 0,
    readOnlyHints: 0,
    invocable: false,
    tools: [],
    truncated: false,
  };
}
function stale(): never {
  throw Error('browser_page_read_stale');
}

// One Main-owned discovery per attached debugger. No Runtime evaluation,
// tool arguments, output, descriptions, stack traces or schemas are requested
// by this code. Registration metadata outside the allowlist is discarded.
export async function inspectBrowserWebMcp(
  contents: Contents,
  current: () => boolean,
  signal: AbortSignal,
): Promise<Report> {
  const debug = contents.debugger;
  if (busy.has(debug)) throw Error('browser_page_webmcp_busy');
  const original = contents.getURL();
  let source: URL;
  try {
    source = new URL(original);
  } catch {
    return stale();
  }
  if (
    !['https:', 'http:'].includes(source.protocol) ||
    source.username ||
    source.password ||
    original.length > 8192
  )
    return stale();
  const entries = new Map<string, boolean>();
  let detached = false,
    changed = false,
    observing = false;
  const deadline = AbortSignal.timeout(5000);
  const stop = AbortSignal.any([deadline, signal]);
  const interrupted = Promise.withResolvers<never>();
  const cancel = () => interrupted.reject(Error('browser_page_webmcp_interrupted'));
  const detach = () => {
    detached = true;
    cancel();
  };
  const check = () => {
    if (
      stop.aborted ||
      detached ||
      changed ||
      !current() ||
      !debug.isAttached() ||
      contents.getURL() !== original
    )
      stale();
  };
  check();
  busy.add(debug);
  stop.addEventListener('abort', cancel, { once: true });
  debug.on('detach', detach);
  let pendingCleanup: Promise<unknown> | undefined;
  let frameId = '';
  let enabled = false;
  const message = (_event: Electron.Event, method: string, params: unknown, sessionId?: string) => {
    if (
      !observing ||
      sessionId ||
      detached ||
      stop.aborted ||
      changed ||
      (method !== 'WebMCP.toolsAdded' && method !== 'WebMCP.toolsRemoved')
    )
      return;
    const tools = (params as { tools?: unknown })?.tools;
    if (!Array.isArray(tools) || tools.length > 256) {
      changed = true;
      return;
    }
    for (const tool of tools) {
      if (!tool || tool.frameId !== frameId) continue;
      if (typeof tool.name !== 'string' || !tool.name || tool.name.length > 256) {
        changed = true;
        return;
      }
      if (method === 'WebMCP.toolsRemoved') {
        entries.delete(tool.name);
        continue;
      }
      if (entries.size >= 128 || entries.has(tool.name)) {
        changed = true;
        return;
      }
      entries.set(tool.name, tool.annotations?.readOnly === true);
    }
  };
  async function frame() {
    check();
    const reply = await Promise.race([debug.sendCommand('Page.getFrameTree'), interrupted.promise]);
    check();
    const main = reply?.frameTree?.frame;
    if (
      !main ||
      main.parentId !== undefined ||
      typeof main.id !== 'string' ||
      !main.id ||
      typeof main.loaderId !== 'string' ||
      !main.loaderId ||
      main.securityOrigin !== source.origin ||
      main.url + (main.urlFragment ?? '') !== original
    )
      return stale();
    return { id: main.id as string, loader: main.loaderId as string };
  }
  try {
    const initial = await frame();
    frameId = initial.id;
    check();
    debug.on('message', message);
    observing = true;
    enabled = true;
    try {
      await Promise.race([debug.sendCommand('WebMCP.enable'), interrupted.promise]);
    } catch (error) {
      check();
      if (
        error instanceof Error &&
        /(?:method not found|wasn't found|not supported|not implemented|-32601)/i.test(
          error.message,
        )
      ) {
        enabled = false;
        return unavailable();
      }
      throw Error('browser_page_webmcp_unavailable');
    }
    // Enabling emits toolsAdded for existing registrations. Use a second
    // protocol round trip to fence those events and re-pin the top loader.
    const final = await frame();
    if (initial.id !== final.id || initial.loader !== final.loader) return stale();
    check();
    const tools: ToolHint[] = [];
    let readOnlyHints = 0;
    for (const [name, readOnlyHint] of entries) {
      if (readOnlyHint) readOnlyHints++;
      if (tools.length < 16 && displayable(name))
        tools.push({ name, readOnlyHint, invocable: false });
    }
    return {
      available: true,
      declaredCount: entries.size,
      readOnlyHints,
      tools,
      invocable: false,
      truncated: tools.length !== entries.size,
    };
  } finally {
    observing = false;
    entries.clear();
    debug.removeListener('message', message);
    try {
      if (enabled && !detached && debug.isAttached()) {
        pendingCleanup = debug.sendCommand('WebMCP.disable');
        await Promise.race([pendingCleanup, interrupted.promise]);
      }
      check();
    } finally {
      debug.removeListener('detach', detach);
      stop.removeEventListener('abort', cancel);
      if (pendingCleanup)
        void pendingCleanup.then(
          () => busy.delete(debug),
          () => busy.delete(debug),
        );
      else busy.delete(debug);
    }
  }
}

export type WebMcpConfirmation = {
  origin: string;
  url: string;
  name: string;
  input: Record<string, string>;
};
type Confirm = (request: WebMcpConfirmation, signal: AbortSignal) => Promise<boolean>;
type Current = () => boolean;
type Query = { handle: string; timeoutMs?: number };
type Result = {
  handle: string;
  status: 'pending' | 'completed' | 'cancelled' | 'outcome_unknown';
  output?: string;
};
type Declaration = { hint: boolean; schema?: ToolSchema; toolId?: string };
type Invocation = {
  handle: string;
  name: string;
  input: Record<string, string>;
  native?: string;
  started?: string;
  cancelSent?: boolean;
  reply: ReturnType<typeof Promise.withResolvers<void>>;
  began: ReturnType<typeof Promise.withResolvers<void>>;
  invalid: AbortController;
  done: ReturnType<typeof Promise.withResolvers<void>>;
  terminal?: Result;
};
function fail(code = 'unavailable'): never {
  throw Error(`browser_page_webmcp_${code}`);
}
async function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const gate = Promise.withResolvers<never>();
  const abort = () => gate.reject(Error('browser_page_webmcp_interrupted'));
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  try {
    return await Promise.race([work, gate.promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

// The registration is not an authority. On an explicitly opted-in view the
// user approves an untrusted submission to this document, name and input.
// The old read-only path does not install a persistent protocol observer.
export function createBrowserWebMcp(contents: Contents, confirm: Confirm, allowInvocation = false) {
  const debug = contents.debugger;
  const registrations = new Map<string, Declaration>();
  let pin: { url: string; origin: string; frameId: string; loaderId: string } | undefined;
  let pending: Invocation | undefined;
  let expired: string | undefined;
  let observing = false,
    sealed = false,
    working = false,
    disposed = false;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let reset = new AbortController();
  let cleanup: Promise<void> | undefined;
  let unconfirmed = false;
  let detached = false;
  const revoke = () => {
    reset.abort();
    if (observing && !working) void release().catch(() => {});
  };
  const detach = () => {
    detached = true;
    pending?.invalid.abort();
    revoke();
  };
  function check(current: Current, signal: AbortSignal) {
    if (
      disposed ||
      detached ||
      signal.aborted ||
      reset.signal.aborted ||
      !current() ||
      !debug.isAttached() ||
      (pin && contents.getURL() !== pin.url)
    )
      stale();
  }
  async function frame(current: Current, signal: AbortSignal) {
    check(current, signal);
    const url = contents.getURL();
    const source = new URL(url);
    if (
      url.length > 8192 ||
      source.username ||
      source.password ||
      !['http:', 'https:'].includes(source.protocol)
    )
      stale();
    const reply = await bounded(
      debug.sendCommand('Page.getFrameTree'),
      AbortSignal.any([signal, reset.signal, AbortSignal.timeout(5000)]),
    );
    check(current, signal);
    const main = reply?.frameTree?.frame;
    if (
      !main ||
      main.parentId !== undefined ||
      typeof main.id !== 'string' ||
      !main.id ||
      typeof main.loaderId !== 'string' ||
      !main.loaderId ||
      main.securityOrigin !== source.origin ||
      main.url + (main.urlFragment ?? '') !== url ||
      contents.getURL() !== url ||
      (pin && (pin.frameId !== main.id || pin.loaderId !== main.loaderId))
    )
      stale();
    return {
      url,
      origin: source.origin,
      frameId: main.id as string,
      loaderId: main.loaderId as string,
    };
  }
  function event(
    _e: Electron.Event,
    method: string,
    params: Record<string, unknown>,
    session?: string,
  ) {
    if (session || !observing || detached || !pin) return;
    if (method === 'WebMCP.toolsAdded' || method === 'WebMCP.toolsRemoved') {
      if (reset.signal.aborted) return;
      if (!Array.isArray(params?.tools) || params.tools.length > 128) return revoke();
      for (const tool of params.tools) {
        if (!tool || typeof tool.frameId !== 'string') return revoke();
        if (tool.frameId !== pin.frameId) continue;
        if (
          sealed ||
          method === 'WebMCP.toolsRemoved' ||
          typeof tool.name !== 'string' ||
          !tool.name ||
          tool.name.length > 256 ||
          registrations.has(tool.name) ||
          registrations.size >= 128
        )
          return revoke();
        const schema = readSchema(tool.inputSchema);
        registrations.set(tool.name, {
          hint: tool.annotations?.readOnly === true,
          ...(schema ? { schema } : {}),
          ...(typeof tool.toolId === 'string' && tool.toolId ? { toolId: tool.toolId } : {}),
        });
      }
      return;
    }
    if (method !== 'WebMCP.toolInvoked' && method !== 'WebMCP.toolResponded') return;
    const call = pending;
    const mismatch = () => {
      call?.invalid.abort();
      revoke();
    };
    const id = params?.invocationId;
    if (
      !call ||
      typeof id !== 'string' ||
      !id ||
      id.length > 256 ||
      (call.native && id !== call.native)
    )
      return mismatch();
    if (method === 'WebMCP.toolInvoked') {
      const registration = registrations.get(call.name);
      if (
        call.started ||
        params.frameId !== pin.frameId ||
        params.toolName !== call.name ||
        !registration ||
        (registration.toolId && registration.toolId !== params.toolId)
      )
        return mismatch();
      try {
        if (typeof params.input !== 'string' || params.input.length > 4096) return mismatch();
        const actual = JSON.parse(params.input);
        if (
          !actual ||
          Array.isArray(actual) ||
          typeof actual !== 'object' ||
          Object.keys(actual).length !== Object.keys(call.input).length ||
          Object.keys(call.input).some((k) => actual[k] !== call.input[k])
        )
          return mismatch();
      } catch {
        return mismatch();
      }
      call.started = id;
      call.began.resolve();
      return;
    }
    if (call.terminal || id !== call.started) return mismatch();
    const handle = call.handle;
    const output = params.status === 'Completed' ? checkedOutput(params.output) : undefined;
    call.terminal =
      params.status === 'Canceled'
        ? { handle, status: 'cancelled' }
        : params.status === 'Completed'
          ? { handle, status: 'completed', ...(output === undefined ? {} : { output }) }
          : { handle, status: 'outcome_unknown' };
    call.done.resolve();
  }
  // A lost lease cannot authorize another invocation. On cleanup only try
  // to stop this exact acknowledged native ID on its original document.
  async function verifyOriginal(original: NonNullable<typeof pin>, stop: AbortSignal) {
    if (stop.aborted || detached || !debug.isAttached() || contents.getURL() !== original.url)
      fail('unconfirmed');
    const frame = (await bounded(debug.sendCommand('Page.getFrameTree'), stop)).frameTree?.frame;
    if (
      stop.aborted ||
      detached ||
      frame?.id !== original.frameId ||
      frame?.loaderId !== original.loaderId ||
      frame?.securityOrigin !== original.origin ||
      frame?.url + (frame?.urlFragment ?? '') !== original.url ||
      contents.getURL() !== original.url ||
      !debug.isAttached()
    )
      fail('unconfirmed');
  }
  // The CDP reply and toolInvoked may arrive in either order, even after
  // disposal has interrupted the public invoke promise. Neither alone gives
  // us a safe cancellation target. A cancellation ACK is not a terminal event.
  async function stopOriginal(call: Invocation, original: NonNullable<typeof pin>) {
    const stop = AbortSignal.any([AbortSignal.timeout(1200), call.invalid.signal]);
    await bounded(Promise.all([call.reply.promise, call.began.promise]), stop);
    if (!call.native || call.native !== call.started) fail('unconfirmed');
    await verifyOriginal(original, stop);
    if (stop.aborted || detached || !debug.isAttached() || contents.getURL() !== original.url)
      fail('unconfirmed');
    if (!call.terminal && !call.cancelSent) {
      call.cancelSent = true;
      // A terminal notification can precede the cancellation reply.
      void debug
        .sendCommand('WebMCP.cancelInvocation', { invocationId: call.native })
        .catch(() => {});
    }
    await bounded(call.done.promise, stop);
    if (call.terminal?.status !== 'cancelled' && call.terminal?.status !== 'completed')
      fail('unconfirmed');
    await verifyOriginal(original, stop);
  }
  async function release(consumed = false) {
    clearTimeout(expiry);
    if (cleanup) return cleanup;
    if (unconfirmed) fail('unconfirmed');
    const call = pending,
      original = pin;
    if (call && !consumed) expired = call.handle;
    sealed = false;
    if (!observing) {
      reset.abort();
      pin = undefined;
      return;
    }
    // Publish the single cleanup promise before aborting public operations.
    // Retain correlation evidence until the pending call has actually ended.
    cleanup = Promise.resolve()
      .then(async () => {
        try {
          if (call && original && !consumed) await stopOriginal(call, original);
        } finally {
          observing = false;
          debug.removeListener('message', event);
          debug.removeListener('detach', detach);
          pending = undefined;
          pin = undefined;
          registrations.clear();
          if (!detached && debug.isAttached())
            await bounded(debug.sendCommand('WebMCP.disable'), AbortSignal.timeout(600));
          busy.delete(debug);
        }
      })
      .catch(() => {
        unconfirmed = true;
        fail('unconfirmed');
      });
    reset.abort();
    try {
      await cleanup;
    } finally {
      cleanup = undefined;
    }
  }
  async function exclusive<T>(fn: () => Promise<T>) {
    if (working || disposed || cleanup) fail('busy');
    working = true;
    try {
      return await fn();
    } finally {
      working = false;
    }
  }
  async function list(current: Current, signal: AbortSignal): Promise<Report> {
    if (allowInvocation !== true) return inspectBrowserWebMcp(contents, current, signal);
    if (pending) fail('busy');
    await release();
    if (busy.has(debug)) fail('busy');
    reset = new AbortController();
    pin = await frame(current, signal);
    check(current, signal);
    if (busy.has(debug)) fail('busy');
    busy.add(debug);
    observing = true;
    debug.on('message', event);
    debug.on('detach', detach);
    try {
      await bounded(
        debug.sendCommand('WebMCP.enable'),
        AbortSignal.any([signal, reset.signal, AbortSignal.timeout(5000)]),
      );
      await frame(current, signal);
      sealed = true;
      const tools: ToolHint[] = [];
      let readOnlyHints = 0;
      for (const [name, item] of registrations) {
        if (item.hint) readOnlyHints++;
        if (tools.length < 16 && displayable(name))
          tools.push({ name, readOnlyHint: item.hint, invocable: !!item.schema });
      }
      const declaredCount = registrations.size;
      const truncated = tools.length !== declaredCount;
      for (const t of tools) {
        if (truncated) t.invocable = false;
        const schema = registrations.get(t.name)?.schema;
        if (t.invocable && schema) {
          t.inputKeys = [...schema.keys];
          t.requiredKeys = [...schema.required];
          t.inputType = 'string';
        }
      }
      const invocable = tools.some((t) => t.invocable);
      if (!invocable) await release();
      else expiry = setTimeout(() => void release().catch(() => {}), 60000);
      return { available: true, declaredCount, readOnlyHints, tools, truncated, invocable };
    } catch (error) {
      const missing =
        error instanceof Error && /wasn't found|method not found|-32601/i.test(error.message);
      await release().catch(() => {});
      if (missing) {
        busy.delete(debug);
        return unavailable();
      }
      return fail();
    }
  }
  async function invoke(
    request: Pick<WebMcpConfirmation, 'name' | 'input'>,
    current: Current,
    signal: AbortSignal,
    dispatched: () => void,
  ): Promise<Result> {
    if (
      allowInvocation !== true ||
      !pin ||
      !sealed ||
      pending ||
      !request ||
      Object.keys(request).sort().join(',') !== 'input,name'
    )
      fail();
    const { name } = request;
    const schema = registrations.get(name)?.schema;
    if (!schema || !displayable(name)) fail();
    const input = checkedInput(request.input, schema);
    const target = pin;
    let sent = false;
    try {
      await frame(current, signal);
      const stop = AbortSignal.any([signal, reset.signal]);
      const accepted = await bounded(
        confirm({ origin: target.origin, url: target.url, name, input: { ...input } }, stop),
        stop,
      );
      if (accepted !== true) fail('denied');
      await frame(current, signal);
      check(current, signal);
      const attempt: Invocation = {
        handle: randomUUID(),
        name,
        input,
        reply: Promise.withResolvers<void>(),
        began: Promise.withResolvers<void>(),
        invalid: new AbortController(),
        done: Promise.withResolvers<void>(),
      };
      dispatched();
      sent = true;
      check(current, signal);
      pending = attempt;
      const command = debug
        .sendCommand('WebMCP.invokeTool', { frameId: target.frameId, toolName: name, input })
        .then((reply) => {
          const id = reply?.invocationId;
          if (
            typeof id !== 'string' ||
            !id ||
            id.length > 256 ||
            (attempt.started && attempt.started !== id)
          )
            fail('unconfirmed');
          attempt.native = id;
          attempt.reply.resolve();
        })
        .catch((error) => {
          attempt.invalid.abort();
          throw error;
        });
      await bounded(command, AbortSignal.any([stop, AbortSignal.timeout(5000)]));
      await frame(current, signal);
      return { handle: attempt.handle, status: 'pending' };
    } catch (error) {
      await release().catch(() => {});
      if (sent) fail('unconfirmed');
      if (error instanceof Error && error.message === 'browser_page_webmcp_denied') fail('denied');
      return fail('interrupted');
    }
  }
  async function finish(
    query: Query,
    current: Current,
    signal: AbortSignal,
    cancel: boolean,
    dispatched?: () => void,
  ): Promise<Result> {
    if (expired && query?.handle === expired) {
      expired = undefined;
      return { handle: query.handle, status: 'outcome_unknown' };
    }
    const call = pending;
    if (
      !allowInvocation ||
      !call?.native ||
      !query ||
      query.handle !== call.handle ||
      Object.keys(query).some((k) => k !== 'handle' && k !== 'timeoutMs')
    )
      fail('handle_invalid');
    const { timeoutMs = 5000 } = query;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15000)
      fail('arguments_invalid');
    const timeout = AbortSignal.timeout(timeoutMs);
    const stop = AbortSignal.any([signal, reset.signal, timeout]);
    const handle = call.handle;
    try {
      await frame(current, stop);
      if (cancel && !call.terminal) {
        await bounded(call.began.promise, stop);
        await frame(current, stop);
        check(current, stop);
        if (call.native !== call.started || call.cancelSent) fail('unconfirmed');
      }
      if (cancel && !call.terminal) {
        dispatched?.();
        call.cancelSent = true;
        await bounded(
          debug.sendCommand('WebMCP.cancelInvocation', { invocationId: call.native }),
          stop,
        );
      }
      await bounded(call.done.promise, stop);
      await frame(current, stop);
      if (call.native !== call.started || !call.terminal) fail('unconfirmed');
      const result = call.terminal;
      const original = pin;
      await release(true);
      if (!original || !current() || signal.aborted || disposed || !debug.isAttached())
        fail('interrupted');
      const final = (
        await bounded(
          debug.sendCommand('Page.getFrameTree'),
          AbortSignal.any([signal, AbortSignal.timeout(2000)]),
        )
      ).frameTree?.frame;
      if (
        !current() ||
        signal.aborted ||
        disposed ||
        !debug.isAttached() ||
        contents.getURL() !== original.url ||
        final?.id !== original.frameId ||
        final?.loaderId !== original.loaderId ||
        final?.securityOrigin !== original.origin ||
        final?.url + (final?.urlFragment ?? '') !== original.url
      )
        fail('interrupted');
      return result;
    } catch {
      if (!cancel && timeout.aborted && !signal.aborted && !reset.signal.aborted && current())
        return { handle, status: 'pending' };
      await release().catch(() => {});
      return { handle, status: 'outcome_unknown' };
    }
  }
  return {
    list: (current: Current, signal: AbortSignal) => exclusive(() => list(current, signal)),
    invoke: (
      input: Pick<WebMcpConfirmation, 'name' | 'input'>,
      current: Current,
      signal: AbortSignal,
      dispatched: () => void,
    ) => exclusive(() => invoke(input, current, signal, dispatched)),
    result: (input: Query, current: Current, signal: AbortSignal) =>
      exclusive(() => finish(input, current, signal, false)),
    cancel: (input: Query, current: Current, signal: AbortSignal, dispatched?: () => void) =>
      exclusive(() => finish(input, current, signal, true, dispatched)),
    async dispose() {
      disposed = true;
      await release();
    },
  };
}
export type BrowserWebMcp = ReturnType<typeof createBrowserWebMcp>;
