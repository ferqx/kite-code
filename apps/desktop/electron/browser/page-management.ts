import type { BrowserPagePort } from '../browser-page-host';
import { type BrowserWebMcp, createBrowserWebMcp, inspectBrowserWebMcp } from '../browser-webmcp';
import type { NativeRootWindow } from '../native-root-window';
import { confirmPageCapability } from './task-confirmation';
import type { TaskSurface } from './task-surface';

export function createPageManagement(
  contents: Electron.WebContents,
  owner: NativeRootWindow,
  dialog: Electron.Dialog,
  surface: TaskSurface,
  bind: () => () => boolean,
  webMcpOrigin?: string,
) {
  let client: BrowserWebMcp | undefined;
  let disposing = Promise.resolve();
  let broken = false;
  let busy = false;
  let generation = 0;
  function reset() {
    generation++;
    surface.restore();
    const old = client;
    client = undefined;
    if (old)
      disposing = old.dispose().catch(() => {
        broken = true;
      });
  }
  async function settle() {
    await Promise.all([disposing, surface.settle()]);
    if (broken) throw Error('browser_page_webmcp_unconfirmed');
  }
  const enabled = () => !!webMcpOrigin && new URL(contents.getURL()).origin === webMcpOrigin;
  function getClient() {
    client ??= createBrowserWebMcp(
      contents,
      (request, signal) =>
        confirmPageCapability(dialog, owner, 'invokeWebMcp', request.origin, signal, request),
      enabled(),
    );
    return client;
  }
  function pin(current: () => boolean, signal: AbortSignal) {
    const bound = bind(),
      stamp = generation;
    return () =>
      stamp === generation && !signal.aborted && !owner.isDestroyed() && current() && bound();
  }
  const webMcp: NonNullable<BrowserPagePort['webMcp']> = async (
    current,
    signal,
    allowInvocation,
  ) => {
    if (busy) throw Error('browser_page_webmcp_unavailable');
    busy = true;
    try {
      const valid = pin(current, signal);
      await settle();
      if (!valid()) throw Error('browser_page_read_stale');
      if (!allowInvocation || !enabled())
        return await inspectBrowserWebMcp(contents, valid, signal);
      return await getClient().list(valid, signal);
    } finally {
      busy = false;
    }
  };
  const manage: NonNullable<BrowserPagePort['manage']> = async (
    request,
    origin,
    current,
    dispatched,
    signal,
  ) => {
    const denied = (): never => {
      throw Error('browser_page_surface_blocked');
    };
    if (busy) return denied();
    busy = true;
    try {
      const valid = pin(current, signal);
      await settle();
      if (!valid()) return denied();
      const shape = Object.keys(request).sort().join(',');
      const action = request.action;
      if (action === 'windowNew' && shape === 'action') {
        if (!(await confirmPageCapability(dialog, owner, 'showTaskWindow', origin, signal)))
          throw Error('browser_page_surface_declined');
        return await surface.show(origin, valid, dispatched);
      }
      if (action === 'tabKeep' && shape === 'action,mode,timeoutMs') {
        const { mode, timeoutMs } = request;
        if (
          (mode !== 'live' && mode !== 'frozen' && mode !== 'throttled') ||
          typeof timeoutMs !== 'number' ||
          !Number.isInteger(timeoutMs) ||
          timeoutMs < 100 ||
          timeoutMs > 60000
        )
          return denied();
        return await surface.keep(mode, timeoutMs, origin, valid, dispatched);
      }
      if (webMcpOrigin !== origin || !enabled() || !client)
        throw Error('browser_page_webmcp_unavailable');
      if (
        action === 'webMcpInvoke' &&
        shape === 'action,input,name' &&
        typeof request.name === 'string'
      ) {
        return await client.invoke(
          { name: request.name, input: request.input as Record<string, string> },
          valid,
          signal,
          dispatched,
        );
      }
      if (
        (action === 'webMcpResult' || action === 'webMcpCancel') &&
        shape === 'action,handle,timeoutMs' &&
        typeof request.handle === 'string' &&
        typeof request.timeoutMs === 'number'
      ) {
        const query = { handle: request.handle, timeoutMs: request.timeoutMs };
        return action === 'webMcpCancel'
          ? await client.cancel(query, valid, signal, dispatched)
          : await client.result(query, valid, signal);
      }
      return denied();
    } finally {
      busy = false;
    }
  };
  return { webMcp, manage, reset, settle };
}
