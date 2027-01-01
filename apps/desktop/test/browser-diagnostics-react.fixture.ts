import { chromium, type Page } from 'playwright';

const ids = ['app', 'counter', 'boundary', 'fallback', 'content'] as const;
type ComponentId = (typeof ids)[number];
type Step =
  | { op: 'react_tree' | 'react_renders_start' | 'react_renders_stop' }
  | { op: 'react_inspect'; id: ComponentId }
  | { op: 'react_suspense'; resolve?: boolean };
export type ReactDiagnosticsRequest = {
  target: 'sample';
  timeoutMs: number;
  operations: readonly Step[];
};
type NodeInfo = { id: ComponentId; parent: ComponentId | null; commits: number };
type Render = { id: ComponentId; mounts: number; updates: number };
type Result =
  | { nodes: NodeInfo[] }
  | { component: NodeInfo | null }
  | { recording: true }
  | { recording: false; renders: Render[] }
  | { pending: boolean };
type Receipt = { op: Step['op']; result: Result };

const url = 'https://diagnostics.invalid/sample';
const scriptUrl = 'https://diagnostics.invalid/react.js';
const html = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; base-uri 'none'; form-action 'none'">
<main></main><script src="/react.js"></script>`;

// The sample itself registers mounted components. No DevTools hooks, fibers,
// component props, DOM content or exception payloads leave this isolated realm.
const source = `
import {createContext,createElement as h,Profiler,Suspense,useContext,useLayoutEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
const Parent=createContext(null);
const mounted=new Map();
const commits=new Map();
let tracking;
function profile(id,phase){
  commits.set(id,(commits.get(id)||0)+1);
  if(!tracking)return;
  const item=tracking.get(id)||{id,mounts:0,updates:0};
  if(phase==='mount')item.mounts++;else item.updates++;
  tracking.set(id,item);
}
function Tracked({id,children}){
  const parent=useContext(Parent);
  useLayoutEffect(()=>{
    mounted.set(id,parent);
    return ()=>mounted.delete(id);
  },[id,parent]);
  return h(Profiler,{id,onRender:profile},h(Parent.Provider,{value:id},children));
}
function Counter(){
  const [count,set]=useState(0);
  return h('button',{onClick:()=>set(n=>n+1)},count);
}
let ready=false,release;
const gate=new Promise(resolve=>{release=resolve;});
function Content(){
  if(!ready)throw gate;
  return h(Tracked,{id:'content'},h('span',null,'fixture-private-body'));
}
function Sample({secret}){
  return h(Tracked,{id:'app'},
    h('input',{defaultValue:secret}),
    h(Tracked,{id:'counter'},h(Counter)),
    h(Tracked,{id:'boundary'},h(Suspense,{
      fallback:h(Tracked,{id:'fallback'},h('span',null,'pending'))
    },h(Content))));
}
const root=createRoot(document.querySelector('main'));
const render=()=>flushSync(()=>root.render(h(Sample,{secret:'fixture-private-input'})));
render();
window.sampleReact=Object.freeze({
  nodes:()=>Array.from(mounted,([id,parent])=>({id,parent,commits:commits.get(id)})),
  start(){tracking=new Map();},
  stop(){const rows=Array.from(tracking.values());tracking=undefined;return rows;},
  resolve(){ready=true;release();render();},
});
`;

async function bundle() {
  const build = await Bun.build({
    entrypoints: [import.meta.path],
    target: 'browser',
    format: 'iife',
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'local-react-sample',
        setup(build) {
          build.onLoad({ filter: /browser-diagnostics-react\.fixture\.ts$/ }, () => ({
            contents: source,
            loader: 'js',
            resolveDir: import.meta.dir,
          }));
        },
      },
    ],
  });
  if (!build.success || build.outputs.length !== 1 || build.outputs[0]!.size > 4 * 1024 * 1024)
    throw Error();
  return build.outputs[0]!.text();
}

function validate(request: ReactDiagnosticsRequest) {
  const invalid = () => {
    throw Error('diagnostics_arguments_invalid');
  };
  if (
    !request ||
    Object.keys(request).sort().join(',') !== 'operations,target,timeoutMs' ||
    request.target !== 'sample' ||
    !Number.isInteger(request.timeoutMs) ||
    request.timeoutMs < 1 ||
    request.timeoutMs > 20000 ||
    !Array.isArray(request.operations) ||
    !request.operations.length ||
    request.operations.length > 32
  )
    invalid();
  let recording = false;
  for (const step of request.operations as readonly Step[]) {
    if (!step || typeof step !== 'object' || Array.isArray(step)) invalid();
    const keys = Object.keys(step).sort().join(',');
    switch (step.op) {
      case 'react_inspect':
        if (keys !== 'id,op' || !ids.includes(step.id)) invalid();
        break;
      case 'react_suspense':
        if (keys !== 'op' && (keys !== 'op,resolve' || typeof step.resolve !== 'boolean'))
          invalid();
        break;
      case 'react_tree':
        if (keys !== 'op') invalid();
        break;
      case 'react_renders_start':
        if (keys !== 'op' || recording) invalid();
        recording = true;
        break;
      case 'react_renders_stop':
        if (keys !== 'op' || !recording) invalid();
        recording = false;
        break;
      default:
        invalid();
    }
  }
  if (recording) invalid();
}
type Sample = Window & {
  sampleReact: { nodes(): NodeInfo[]; start(): void; stop(): Render[]; resolve(): void };
};
function validCount(n: number) {
  return Number.isSafeInteger(n) && n >= 0 && n <= 10000;
}
async function nodes(page: Page) {
  const values = await page.evaluate(() => (window as unknown as Sample).sampleReact.nodes());
  if (!Array.isArray(values) || !values.length || values.length > ids.length) throw Error();
  const mounted = new Set(values.map((v) => v.id));
  if (mounted.size !== values.length || !mounted.has('app')) throw Error();
  return values
    .map(({ id, parent, commits }) => {
      if (
        !ids.includes(id) ||
        !validCount(commits) ||
        commits === 0 ||
        (id === 'app' ? parent !== null : parent === null || !mounted.has(parent))
      )
        throw Error();
      return { id, parent, commits };
    })
    .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
}
async function apply(page: Page, step: Step): Promise<Result> {
  switch (step.op) {
    case 'react_tree':
      return { nodes: await nodes(page) };
    case 'react_inspect':
      return { component: (await nodes(page)).find((n) => n.id === step.id) ?? null };
    case 'react_renders_start':
      await page.evaluate(() => (window as unknown as Sample).sampleReact.start());
      // A real click drives a state update after the profiler starts.
      await page.getByRole('button').click();
      return { recording: true };
    case 'react_renders_stop': {
      const values = await page.evaluate(() => (window as unknown as Sample).sampleReact.stop());
      if (!Array.isArray(values) || values.length > ids.length) throw Error();
      const renders = values.map(({ id, mounts, updates }) => {
        if (!ids.includes(id) || !validCount(mounts) || !validCount(updates)) throw Error();
        return { id, mounts, updates };
      });
      return { recording: false, renders };
    }
    case 'react_suspense': {
      if (step.resolve)
        await page.evaluate(() => (window as unknown as Sample).sampleReact.resolve());
      const tree = await nodes(page);
      const pending = tree.some((n) => n.id === 'fallback' && n.parent === 'boundary');
      if (
        pending === tree.some((n) => n.id === 'content' && n.parent === 'boundary') ||
        (step.resolve && pending)
      )
        throw Error();
      return { pending };
    }
  }
}

export async function runReactDiagnostics(request: ReactDiagnosticsRequest, signal: AbortSignal) {
  let input: ReactDiagnosticsRequest;
  try {
    input = structuredClone(request);
    validate(input);
  } catch {
    throw Error('diagnostics_arguments_invalid');
  }
  const deadline = AbortSignal.timeout(input.timeoutMs),
    revoked = new AbortController();
  const stop = AbortSignal.any([signal, deadline, revoked.signal]);
  const failure = () =>
    Error(
      signal.aborted
        ? 'diagnostics_cancelled'
        : deadline.aborted
          ? 'diagnostics_timeout'
          : revoked.signal.aborted
            ? 'diagnostics_target_changed'
            : 'diagnostics_failed',
    );
  if (stop.aborted) throw failure();
  const script = await bundle().catch(() => {
    throw failure();
  });
  if (stop.aborted) throw failure();
  const browser = await chromium
    .launch({
      headless: true,
      channel: 'chrome',
      chromiumSandbox: true,
      timeout: Math.min(input.timeoutMs, 12000),
      args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    })
    .catch(() => {
      throw failure();
    });
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= browser.close());
  const cancel = () => {
    void close().catch(() => {});
  };
  stop.addEventListener('abort', cancel, { once: true });
  try {
    stop.throwIfAborted();
    const context = await browser.newContext({
      offline: true,
      serviceWorkers: 'block',
      acceptDownloads: false,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(Math.min(input.timeoutMs, 5000));
    let documentServed = false,
      scriptServed = false,
      navigated = false;
    context.on('page', () => revoked.abort());
    page.on('frameattached', () => revoked.abort());
    page.on('framenavigated', (frame) => {
      if (navigated || frame !== page.mainFrame() || frame.url() !== url) revoked.abort();
      navigated = true;
    });
    await context.route('**/*', async (route) => {
      const req = route.request();
      if (
        req.method() === 'GET' &&
        req.url() === url &&
        req.resourceType() === 'document' &&
        !documentServed
      ) {
        documentServed = true;
        return route.fulfill({ contentType: 'text/html', body: html });
      }
      if (
        req.method() === 'GET' &&
        req.url() === scriptUrl &&
        req.resourceType() === 'script' &&
        documentServed &&
        !scriptServed
      ) {
        scriptServed = true;
        return route.fulfill({ contentType: 'application/javascript', body: script });
      }
      await route.abort();
      revoked.abort();
    });
    await page.goto(url, { waitUntil: 'load' });
    const guard = () => {
      if (
        !navigated ||
        !scriptServed ||
        page.url() !== url ||
        context.pages().length !== 1 ||
        page.frames().length !== 1
      )
        revoked.abort();
      stop.throwIfAborted();
    };
    const receipts: Receipt[] = [];
    for (const step of input.operations) {
      guard();
      const result = await apply(page, step);
      guard();
      receipts.push({ op: step.op, result });
    }
    await close();
    stop.throwIfAborted();
    if (browser.isConnected()) throw Error();
    return { receipts, closed: true };
  } catch {
    throw failure();
  } finally {
    stop.removeEventListener('abort', cancel);
    await close().catch(() => {
      throw failure();
    });
  }
}
