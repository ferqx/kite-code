import * as vm from 'node:vm';

// Parse inside the OS sandbox, before any API request. Parsing cells together
// lets the JS engine distinguish redeclarations from strings and nested names.
// Never link or evaluate this module, and never retry a failed execution.
export function scriptCells() {
  let declarations = '';
  return (code: string) => {
    const declares = /\b(?:var|const|let|function|class)\b/u.test(code);
    if (!declares && !code.includes('return')) return code;
    const local = () => `await (async () => {\n${code}\n})()`;
    const combined = `${declarations}\n;\n${code}`;
    // Bound the parser's extra copy even for very long interactive tasks.
    if (combined.length > 65536) return local();
    try {
      new vm.SourceTextModule(combined);
      if (declares) declarations = combined;
      return code;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return local();
    }
  };
}

/** Interpreter facade. The host checks aliases, arguments and page ownership
 * on every request, even if code running in this process bypasses this facade. */
export function scriptBrowser(call: (method: string, args: unknown) => Promise<unknown>) {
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
      snapshot: () => run('snapshot'),
      screenshot: () => run('screenshot'),
      navigate: (url: string) => run('navigate', { url }),
      getByRole: (role: string, options?: { name?: string }) =>
        locator({ role, name: options?.name }),
      click: (ref: string) => locator(ref).click(),
      fill: (ref: string, value: string) => locator(ref).fill(value),
      waitForText: (text: string, timeoutMs?: number) => run('waitForText', { text, timeoutMs }),
      wait: (text: string, timeoutMs?: number) => run('waitForText', { text, timeoutMs }),
      press: (key: string) => run('press', { key }),
      scroll: (direction: string, amount?: number) => run('scroll', { direction, amount }),
      dialogs: () => run('dialogs'),
      dialog: (target: string, response: 'accept' | 'dismiss') =>
        run('dialog', { target, response }),
      pointer: ({ action, imageRef, from, to }: Record<string, unknown>) =>
        run('pointer', { action, imageRef, from, to }),
    });
  }
  async function list(method: 'pages' | 'tabs') {
    const pages = await call(method, {});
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
    // The ordinary computer-use reference also names these read handles.
    page: tab,
    pages: () => list('pages'),
    tabs: Object.freeze({
      list: () => list('tabs'),
      new: async (url: string) => tab(await call('new', { url })),
      select: async (id: string) => tab(await call('select', { id })),
    }),
    finish: ({ result }: { result?: unknown } = {}) => call('finish', { result }),
  });
}
