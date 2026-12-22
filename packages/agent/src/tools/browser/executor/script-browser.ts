import type { parse as parseJavaScript } from '@babel/parser';
import { roleText } from '../snapshot-text';

// The REPL returns the final expression. A local async wrapper normally
// discards it. Use syntax positions instead of splitting on semicolons in
// strings, comments or nested functions. Never run a script twice.
export function localCell(code: string, parse: typeof parseJavaScript) {
  let body = code;
  try {
    const last = parse(code, {
      sourceType: 'module',
      allowReturnOutsideFunction: true,
      createParenthesizedExpressions: true,
    }).program.body.at(-1);
    if (last?.type === 'ExpressionStatement') {
      const { start, end } = last.expression;
      if (start != null && end != null)
        body = `${code.slice(0, start)}return (${code.slice(start, end)})${code.slice(end)}`;
    }
  } catch (error) {
    // The interpreter owns the diagnostic for invalid code.
    if (!(error instanceof SyntaxError)) throw error;
  }
  return `await (async () => {\n${body}\n})()`;
}

// Parse inside the OS sandbox before any API request. Shared lexical
// declarations persist until the environment is released.
export function scriptCells(parse: typeof parseJavaScript) {
  let declarations = '';
  return (code: string) => {
    const declares = /\b(?:var|const|let|function|class)\b/u.test(code);
    if (!declares && !code.includes('return')) return code;
    const combined = `${declarations}\n;\n${code}`;
    if (combined.length > 65536) return localCell(code, parse);
    try {
      parse(combined, { sourceType: 'module' });
      if (declares) declarations = combined;
      return code;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return localCell(code, parse);
    }
  };
}

// Derive plain text solely from the already checked observation. A second
// page read would invalidate this observation's button and field references.
// Keep the derived copy local unless the script explicitly returns it.
async function withSnapshotText(request: Promise<unknown>): Promise<unknown> {
  const view = await request;
  if (
    !view ||
    typeof view !== 'object' ||
    !('snapshot' in view) ||
    typeof view.snapshot !== 'string'
  )
    throw Error('browser_executor_invalid_snapshot');
  return Object.defineProperty({ ...view }, 'text', {
    value: roleText(view.snapshot, 'statictext').join('\n'),
  });
}

/** Interpreter facade. The host checks aliases, arguments and page ownership
 * on every request, even if code running in this process bypasses this facade. */
export function scriptBrowser(call: (method: string, args: unknown) => Promise<unknown>) {
  return browserFacade(call, withSnapshotText);
}

// Keep the factory self-contained. Its compiled source also executes inside
// Windows QuickJS with a guest-only request and snapshot decoder.
export function browserFacade(
  call: (method: string, args: unknown) => Promise<unknown>,
  withSnapshotText: (request: Promise<unknown>) => Promise<unknown>,
) {
  function tab(id: unknown) {
    if (typeof id !== 'string') throw Error('browser_executor_invalid_page');
    const run = (method: string, args: Record<string, unknown> = {}) =>
      call(method, { id, ...args });
    function locator(target: unknown) {
      return Object.freeze({
        allTextContents: () => run('texts', { target }),
        innerText: () => run('text', { target }),
        click: () => run('click', { target }),
        fill: (value: string) => run('fill', { target, value }),
        hover: () => run('hover', { target }),
        check: () => run('check', { target }),
        uncheck: () => run('uncheck', { target }),
        selectOption: (value: string) => run('selectOption', { target, value }),
      });
    }
    return Object.freeze({
      id,
      snapshot: (options?: { expectUrl?: string }) =>
        withSnapshotText(run('snapshot', { expectUrl: options?.expectUrl })),
      screenshot: () => run('screenshot'),
      navigate: (url: string) => withSnapshotText(run('navigate', { url })),
      back: () => withSnapshotText(run('back')),
      forward: () => withSnapshotText(run('forward')),
      reload: () => withSnapshotText(run('reload')),
      getByRole: (role: string, options?: { name?: string }) =>
        locator({ role, name: options?.name }),
      click: (ref: string) => locator(ref).click(),
      fill: (ref: string, value: string) => locator(ref).fill(value),
      waitForText: (text: string, timeoutMs?: number) => run('waitForText', { text, timeoutMs }),
      wait: (text: string, timeoutMs?: number) => run('waitForText', { text, timeoutMs }),
      press: (key: string) => run('press', { key }),
      scroll: (direction: string, amount?: number) => run('scroll', { direction, amount }),
      async dialogs() {
        const reply = (await run('dialogs')) as { dialogs: { dialogRef: string; type: string }[] };
        if (!Array.isArray(reply?.dialogs)) throw Error('browser_executor_invalid_dialog');
        return {
          dialogs: reply.dialogs.map(({ dialogRef, type }) => {
            if (typeof dialogRef !== 'string' || !dialogRef)
              throw Error('browser_executor_invalid_dialog');
            // Local shorthand matches element.ref. Keep the wire receipt and any
            // serialized script result free of duplicate identifiers.
            return Object.freeze(
              Object.defineProperty({ dialogRef, type }, 'ref', { value: dialogRef }),
            ) as Readonly<{ dialogRef: string; type: string; ref: string }>;
          }),
        };
      },
      dialog: (target: string, response: 'accept' | 'dismiss') =>
        run('dialog', { target, response }),
      pointer: ({ action, imageRef, from, to }: Record<string, unknown>) =>
        run('pointer', { action, imageRef, from, to }),
    });
  }
  // Bare facts passed to finish or handoff are still result data. Discarding
  // them forces another acquisition just to read a receipt already obtained.
  function release(method: 'finish' | 'handoff', data: unknown) {
    const result = data && typeof data === 'object' && 'result' in data ? data.result : data;
    return call(method, {
      result,
      ...(method === 'handoff' && data && typeof data === 'object' && 'result' in data
        ? {
            reason: 'reason' in data ? data.reason : undefined,
            tabId: 'tabId' in data ? data.tabId : undefined,
          }
        : {}),
    });
  }
  async function list(method: 'pages' | 'tabs', url?: string) {
    const pages = await call(method, url === undefined ? {} : { url });
    if (!Array.isArray(pages)) throw Error('browser_executor_invalid_page');
    // Keep methods local and non-enumerable. Serializing the list returns
    // metadata only, identical to the host-issued aliases.
    return pages.map((page: { id: string }) => {
      const handle = tab(page.id);
      const result = { ...page };
      for (const [name, value] of Object.entries(handle)) {
        if (typeof value === 'function') Object.defineProperty(result, name, { value });
      }
      return Object.freeze(result) as typeof handle;
    });
  }
  return Object.freeze({
    open: async (url: string) => tab(await call('open', { url })),
    // The ordinary browser-use reference also names these read handles.
    page: tab,
    snapshot: () => withSnapshotText(call('snapshot', {})),
    screenshot: () => call('screenshot', {}),
    pages: () => list('pages'),
    observePages: (items: unknown[]) => call('observePages', { items }),
    tabs: Object.freeze({
      list: (options?: { url?: string }) => list('tabs', options?.url),
      new: async (url: string) => tab(await call('new', { url })),
      select: async (id: string) => tab(await call('select', { id })),
      resume: async (id: string) => tab(await call('resume', { id })),
    }),
    handoff: (data?: unknown) => release('handoff', data),
    finish: (data?: unknown) => release('finish', data),
  });
}
