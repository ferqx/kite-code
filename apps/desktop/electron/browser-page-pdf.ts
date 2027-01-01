import { randomUUID } from 'node:crypto';

// Main never accepts print options, a path or markup from the paired request.
export const pagePdfLimit = 4 * 1024 * 1024;
export type PagePdfPort = (beforePrint: () => void) => Promise<Buffer>;

export class BrowserPagePdf {
  private busy = false;
  async export(input: {
    print: PagePdfPort;
    verify: () => void;
    begin: () => () => void;
    dispatched: () => void;
    error: (code: string) => Error;
    signal?: AbortSignal;
  }) {
    const { signal, error, verify } = input;
    if (this.busy) throw error('browser_page_pdf_busy');
    verify();
    const finish = input.begin();
    this.busy = true;
    let expired = false,
      started = false;
    const interrupted = Promise.withResolvers<never>();
    const stop = () => {
      expired = true;
      interrupted.reject(error('browser_page_pdf_interrupted'));
    };
    const timer = setTimeout(stop, 15000);
    signal?.addEventListener('abort', stop, { once: true });
    const beforePrint = () => {
      if (started || expired || signal?.aborted) throw error('browser_page_pdf_interrupted');
      verify();
      started = true;
      input.dispatched();
    };
    // printToPDF has no cancellation handle. Keep both the lease read and the
    // slot until the real operation settles, even if the requester has gone.
    const render = async () => {
      try {
        const bytes = await input.print(beforePrint);
        if (!started || expired || signal?.aborted) throw error('browser_page_pdf_interrupted');
        verify();
        if (!Buffer.isBuffer(bytes) || bytes.length > pagePdfLimit)
          throw error('browser_page_pdf_limit');
        if (bytes.toString('latin1', 0, 5) !== '%PDF-' || !bytes.subarray(-1024).includes('%%EOF'))
          throw error('browser_page_pdf_invalid');
        return bytes.toString('base64');
      } finally {
        this.busy = false;
        finish();
      }
    };
    try {
      return await Promise.race([render(), interrupted.promise]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  }
}

// An isolated boolean check never returns field contents or page text. Service
// separately checks its verification/identity prompts on the same navigation.
// A print handler can insert and remove a sensitive node before printToPDF
// resolves. Reject any mutation, even when the final DOM looks identical.
const observePrint = `(key => {
  const observed = new Set();
  let timer;
  const discard = () => {
    observer.disconnect();
    clearTimeout(timer);
    observed.clear();
    delete globalThis[key];
  };
  const observer = new MutationObserver(discard);
  function inspect(initial) {
    const roots = [document];
    let remaining = 50000;
    while (roots.length) {
      const root = roots.pop();
      if (initial) {
        observer.observe(root,{childList:true,subtree:true,attributes:true,characterData:true});
        observed.add(root);
      } else if (!observed.delete(root)) return false;
      const tree = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      for (let node; (node = tree.nextNode());) {
        if (--remaining < 0 || node.matches('input[type="password" i],input[autocomplete~="one-time-code" i],input[autocomplete~="current-password" i],input[autocomplete~="new-password" i]')) return false;
        if (node.shadowRoot) roots.push(node.shadowRoot);
        if (node.matches('iframe,frame')) {
          const child = node.contentDocument;
          if (!child || child.location.origin !== location.origin) return false;
          roots.push(child);
        }
      }
    }
    return initial || observed.size === 0;
  }
  try {
    if (!inspect(true)) {discard();return false;}
    globalThis[key] = () => {
      try {
        return observer.takeRecords().length === 0 && inspect(false);
      } finally {discard();}
    };
    // The renderer can outlive a cancelled request or a lost IPC response.
    timer = setTimeout(discard,15000);
    return true;
  } catch {discard();return false;}
})`;
export async function printBrowserPage(
  contents: Pick<Electron.WebContents, 'printToPDF' | 'executeJavaScriptInIsolatedWorld'>,
  current: () => boolean,
  beforePrint: () => void,
) {
  if (!current()) throw Error('browser_page_read_stale');
  const key = JSON.stringify(randomUUID());
  const run = (code: string) => contents.executeJavaScriptInIsolatedWorld(1004, [{ code }]);
  let bytes: Buffer,
    unchanged = false;
  try {
    if ((await run(`${observePrint}(${key})`)) !== true || !current())
      throw Error('browser_page_read_stale');
    beforePrint();
    bytes = await contents.printToPDF({ displayHeaderFooter: false, printBackground: true });
  } finally {
    unchanged = (await run(`globalThis[${key}]?.() === true`).catch(() => false)) === true;
  }
  if (!unchanged || !current()) throw Error('browser_page_read_stale');
  return bytes;
}
