import { type Browser, chromium } from 'playwright';

const origin = 'https://diagnostics.invalid';
const url = `${origin}/sample`;
const sample = `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; img-src data:">
<link rel="icon" href="data:,">
<form toolname="sample_echo" tooldescription="Return a fixed sample" toolautosubmit><button>Sample</button></form>
<form toolname="sample_wait" tooldescription="Wait for cancellation" toolautosubmit><button>Wait</button></form>
<script>
for(const form of document.forms)form.onsubmit=event=>{
  event.preventDefault();
  event.respondWith(form===document.forms[0]?Promise.resolve('sample-ok'):new Promise(()=>{}));
};
</script>`;
const names = ['sample_echo', 'sample_wait'] as const;
type Name = (typeof names)[number];
type Operation =
  | { op: 'webmcp_list' }
  | { op: 'webmcp_invoke'; tool: Name }
  | { op: 'webmcp_result' | 'webmcp_cancel'; id: number };
export type WebMcpDiagnosticsRequest = {
  target: 'sample';
  timeoutMs: number;
  operations: readonly Operation[];
};
type Receipt = {
  op: Operation['op'];
  result:
    | { status: 'available'; tools: Name[] }
    | { status: 'unsupported' }
    | { status: 'pending' | 'cancelled' | 'outcome_unknown'; id: number }
    | { status: 'completed'; id: number; value: 'sample-ok' };
};
function invalid(): never {
  throw Error('diagnostics_arguments_invalid');
}
function validate(input: WebMcpDiagnosticsRequest) {
  if (
    !input ||
    Object.keys(input).sort().join(',') !== 'operations,target,timeoutMs' ||
    input.target !== 'sample' ||
    !Number.isInteger(input.timeoutMs) ||
    input.timeoutMs < 1 ||
    input.timeoutMs > 20000 ||
    !Array.isArray(input.operations) ||
    input.operations.length < 1 ||
    input.operations.length > 32
  )
    invalid();
  let id = 0,
    pending = false;
  for (const step of input.operations as readonly Operation[]) {
    if (!step || typeof step !== 'object' || Array.isArray(step)) invalid();
    const keys = Object.keys(step).sort().join(',');
    switch (step.op) {
      case 'webmcp_list':
        if (keys !== 'op' || pending) invalid();
        break;
      case 'webmcp_invoke':
        if (keys !== 'op,tool' || pending || !names.includes(step.tool)) invalid();
        pending = true;
        id++;
        break;
      case 'webmcp_result':
      case 'webmcp_cancel':
        if (keys !== 'id,op' || !pending || step.id !== id) invalid();
        pending = false;
        break;
      default:
        invalid();
    }
  }
  if (pending) invalid();
}

const unsupported = (error: unknown) =>
  error instanceof Error &&
  /method not found|wasn't found|not supported|not implemented|-32601/i.test(error.message);
type Attempt = {
  id: number;
  tool: Name;
  native?: string;
  started?: string;
  finished: ReturnType<typeof Promise.withResolvers<Receipt['result']>>;
  result?: Receipt['result'];
};
type State = { pending?: Attempt };

async function collect(
  browser: Browser,
  steps: readonly Operation[],
  stop: AbortSignal,
  revoke: () => void,
  state: State,
) {
  const context = await browser.newContext({
    offline: true,
    serviceWorkers: 'block',
    acceptDownloads: false,
  });
  const page = await context.newPage();
  let requests = 0;
  await context.route('**/*', async (route) => {
    const request = route.request();
    if (
      ++requests !== 1 ||
      request.url() !== url ||
      request.method() !== 'GET' ||
      !request.isNavigationRequest() ||
      request.frame() !== page.mainFrame()
    ) {
      revoke();
      await route.abort();
      return;
    }
    await route.fulfill({ contentType: 'text/html', body: sample });
  });
  context.on('page', revoke);
  page.on('frameattached', revoke);
  page.on('crash', revoke);
  await page.goto(url);
  page.on('framenavigated', revoke);
  const cdp = await context.newCDPSession(page);
  const frame = async () => {
    stop.throwIfAborted();
    const {
      frameTree: { frame, childFrames },
    } = await cdp.send('Page.getFrameTree');
    if (
      frame.url !== url ||
      page.url() !== url ||
      frame.securityOrigin !== origin ||
      frame.parentId ||
      childFrames?.length ||
      !frame.id ||
      !frame.loaderId ||
      requests !== 1
    )
      revoke();
    stop.throwIfAborted();
    return frame;
  };
  const initial = await frame();
  const guard = async () => {
    const live = await frame();
    if (live.id !== initial.id || live.loaderId !== initial.loaderId) revoke();
    stop.throwIfAborted();
  };
  const declarations = new Map<string, string | undefined>();
  let sealed = false;
  cdp.on('WebMCP.toolsRemoved', revoke);
  cdp.on('WebMCP.toolsAdded', ({ tools }) => {
    for (const tool of tools) {
      if (
        sealed ||
        !names.some((name) => name === tool.name) ||
        declarations.has(tool.name) ||
        tool.frameId !== initial.id ||
        !tool.backendNodeId ||
        tool.annotations?.autosubmit !== true
      )
        return revoke();
      declarations.set(
        tool.name,
        'toolId' in tool && typeof tool.toolId === 'string' ? tool.toolId : undefined,
      );
    }
  });
  // The event can reach Playwright before the invokeTool promise resumes.
  // Match both native IDs and the original main-frame registration before
  // admitting a terminal result. No native identifier leaves the fixture.
  cdp.on('WebMCP.toolInvoked', (event) => {
    if (stop.aborted) return;
    const p = state.pending;
    const registration = declarations.get(event.toolName);
    if (
      !p ||
      p.started ||
      event.toolName !== p.tool ||
      event.frameId !== initial.id ||
      !event.invocationId ||
      (p.native && p.native !== event.invocationId) ||
      (registration && (!('toolId' in event) || event.toolId !== registration))
    )
      return revoke();
    p.started = event.invocationId;
  });
  cdp.on('WebMCP.toolResponded', (event) => {
    // Disposal can generate a late Canceled event. It is not an answer to
    // a cancellation made by this batch once its authority has expired.
    if (stop.aborted) return;
    const p = state.pending;
    if (!p || p.result || !p.started || event.invocationId !== p.started) return revoke();
    p.result =
      event.status === 'Canceled'
        ? { status: 'cancelled', id: p.id }
        : event.status === 'Completed' && p.tool === 'sample_echo' && event.output === 'sample-ok'
          ? { status: 'completed', id: p.id, value: 'sample-ok' }
          : { status: 'outcome_unknown', id: p.id };
    p.finished.resolve(p.result);
  });
  const receipts: Receipt[] = [];
  try {
    await cdp.send('WebMCP.enable');
  } catch (error) {
    if (!unsupported(error)) throw error;
    return steps.map(({ op }): Receipt => ({ op, result: { status: 'unsupported' } }));
  }
  await guard();
  sealed = true;
  if (declarations.size !== names.length)
    return steps.map(({ op }): Receipt => ({ op, result: { status: 'unsupported' } }));
  let id = 0;
  for (const step of steps) {
    await guard();
    const { op } = step;
    if (step.op === 'webmcp_list') {
      receipts.push({ op, result: { status: 'available', tools: [...names] } });
    } else if (step.op === 'webmcp_invoke') {
      const attempt: Attempt = {
        id: ++id,
        tool: step.tool,
        finished: Promise.withResolvers<Receipt['result']>(),
      };
      state.pending = attempt;
      try {
        const { invocationId } = await cdp.send('WebMCP.invokeTool', {
          frameId: initial.id,
          toolName: step.tool,
          input: {},
        });
        if (!invocationId || (attempt.started && attempt.started !== invocationId)) throw Error();
        attempt.native = invocationId;
      } catch (error) {
        if (!unsupported(error) || attempt.started) throw error;
        delete state.pending;
        receipts.push({ op, result: { status: 'unsupported' } });
        break;
      }
      receipts.push({ op, result: { status: 'pending', id } });
    } else {
      const p = state.pending;
      if (!p?.native || p.id !== step.id) throw Error();
      if (step.op === 'webmcp_cancel' && !p.result) {
        try {
          await cdp.send('WebMCP.cancelInvocation', { invocationId: p.native });
        } catch (error) {
          await guard();
          if (!p.result) {
            receipts.push({
              op,
              result: unsupported(error)
                ? { status: 'unsupported' }
                : { status: 'outcome_unknown', id: p.id },
            });
            break;
          }
        }
      }
      // A successful cancellation request is not proof of cancellation.
      const result = await p.finished.promise;
      await guard();
      if (p.started !== p.native) throw Error();
      receipts.push({ op, result });
      delete state.pending;
      if (result.status === 'outcome_unknown') break;
    }
  }
  await guard();
  await cdp.send('WebMCP.disable');
  return receipts;
}

export async function runWebMcpDiagnostics(request: WebMcpDiagnosticsRequest, signal: AbortSignal) {
  const input = structuredClone(request);
  validate(input);
  const revoked = new AbortController();
  const deadline = AbortSignal.timeout(input.timeoutMs);
  const stop = AbortSignal.any([deadline, signal, revoked.signal]);
  const state: State = {};
  const reason = () =>
    signal.aborted
      ? 'diagnostics_cancelled'
      : deadline.aborted
        ? 'diagnostics_timeout'
        : revoked.signal.aborted
          ? 'diagnostics_target_changed'
          : 'diagnostics_failed';
  if (stop.aborted) throw Error(reason());
  const browser = await chromium
    .launch({
      headless: true,
      channel: 'chrome',
      chromiumSandbox: true,
      args: [
        '--enable-experimental-web-platform-features',
        '--host-resolver-rules=MAP * ~NOTFOUND',
      ],
      timeout: Math.min(12000, input.timeoutMs),
    })
    .catch((error) => {
      throw Error(
        error instanceof Error && error.name === 'TimeoutError' ? 'diagnostics_timeout' : reason(),
      );
    });
  const interrupted = Promise.withResolvers<never>();
  const abort = () => interrupted.reject(Error(reason()));
  stop.addEventListener('abort', abort, { once: true });
  let receipts: Receipt[] | undefined;
  try {
    stop.throwIfAborted();
    receipts = await Promise.race([
      collect(browser, input.operations, stop, () => revoked.abort(), state),
      interrupted.promise,
    ]);
  } catch {
    // Only expose bounded status after the dedicated browser is gone.
  } finally {
    stop.removeEventListener('abort', abort);
    await browser.close().catch(() => {
      throw Error('diagnostics_cleanup_unknown');
    });
  }
  if (browser.isConnected()) throw Error('diagnostics_cleanup_unknown');
  const pending = state.pending ? (state.pending.result?.status ?? 'outcome_unknown') : undefined;
  if (!receipts || stop.aborted) throw Object.assign(Error(reason()), { closed: true, pending });
  return { receipts, closed: true, ...(pending ? { pending } : {}) };
}
