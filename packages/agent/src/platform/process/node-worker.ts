import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type MessagePort, Worker as Thread } from 'node:worker_threads';
import { developmentWorkspaceLoader } from '../runtime';

export class NodeWorker extends EventTarget {
  readonly #thread: Thread;
  #message: ((event: MessageEvent) => void) | null = null;
  #error: ((event: ErrorEvent) => void) | null = null;
  readonly #dispatchMessage = (event: Event) => this.#message?.(event as MessageEvent);
  readonly #dispatchError = (event: Event) => this.#error?.(event as ErrorEvent);

  constructor(script: string | URL, preload?: URL, maxYoungGenerationSizeMb?: number) {
    super();
    const path =
      typeof script !== 'string'
        ? script
        : isAbsolute(script)
          ? pathToFileURL(script)
          : new URL(script);
    const execArgv: string[] = [];
    if (developmentWorkspaceLoader) execArgv.push('--import', developmentWorkspaceLoader);
    if (preload) execArgv.push('--import', preload.href);
    this.#thread = new Thread(path, {
      execArgv,
      ...(maxYoungGenerationSizeMb ? { resourceLimits: { maxYoungGenerationSizeMb } } : {}),
    });
    this.#thread.on('message', (data) => this.dispatchEvent(new MessageEvent('message', { data })));
    this.#thread.on('error', (error) =>
      this.dispatchEvent(
        Object.assign(new Event('error'), {
          error,
          message: error instanceof Error ? error.message : String(error),
        }),
      ),
    );
    this.#thread.once('exit', () => this.dispatchEvent(new Event('close')));
  }

  set onmessage(handler: ((event: MessageEvent) => void) | null) {
    this.removeEventListener('message', this.#dispatchMessage);
    this.#message = handler;
    if (handler) this.addEventListener('message', this.#dispatchMessage);
  }

  get onmessage() {
    return this.#message;
  }

  set onerror(handler: ((event: ErrorEvent) => void) | null) {
    this.removeEventListener('error', this.#dispatchError);
    this.#error = handler;
    if (handler) this.addEventListener('error', this.#dispatchError);
  }

  get onerror() {
    return this.#error;
  }

  postMessage(message: unknown) {
    this.#thread.postMessage(message);
  }

  postPort(message: unknown, port: MessagePort) {
    this.#thread.postMessage(message, [port]);
  }

  async terminate(): Promise<void> {
    await this.#thread.terminate();
  }
}
