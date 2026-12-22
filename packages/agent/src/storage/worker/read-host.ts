import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { NodeWorker } from '../../platform/process/node-worker';
import { createOwnedWorker } from '../../platform/process/owned-worker';

export type ReaderAttachment = { reader: MessagePort; lifetime: MessagePort };
type Attach = (ports: ReaderAttachment) => void;

// Both local callers and the event host talk directly to their own SQLite queue.
// The extra port only tracks the lifetime of the physical host, never query data.
export function remoteReader(attach: Attach) {
  return () => {
    const { port1, port2 } = new MessageChannel();
    const { port1: lifetime, port2: remote } = new MessageChannel();
    const detached = Promise.withResolvers<void>();
    let acknowledged = false;
    port1.on('message', (message) => {
      if (message?.detached) acknowledged = true;
    });
    port1.once('close', () => {
      if (acknowledged) detached.resolve();
    });
    lifetime.once('close', () => {
      port1.close();
      detached.resolve();
    });
    try {
      attach({ reader: port2, lifetime: remote });
    } catch (error) {
      port1.close();
      port2.close();
      lifetime.close();
      remote.close();
      throw error;
    }
    let termination: Promise<void> | undefined;
    async function release() {
      port1.postMessage({ detach: true });
      await detached.promise;
      lifetime.close();
    }
    return {
      worker: port1,
      terminate() {
        termination ??= release();
        return termination;
      },
    };
  };
}

// One physical host per Service. All connections retain independent profile leases.
export function createReadHost(script: string) {
  function start() {
    const owner = createOwnedWorker(script);
    const worker = owner.worker;
    if (!(worker instanceof NodeWorker)) throw Error('native_read_host_unavailable');
    const host = { owner, worker, exited: Promise.withResolvers<void>(), users: 0 };
    const forget = () => {
      if (current === host) current = undefined;
    };
    worker.addEventListener('error', forget);
    worker.addEventListener('close', () => {
      forget();
      host.exited.resolve();
    });
    return host;
  }
  let current: ReturnType<typeof start> | undefined;
  function connect(reader: MessagePort) {
    current ??= start();
    const host = current;
    try {
      host.worker.postPort({ reader }, reader);
    } catch (error) {
      if (!host.users) {
        current = undefined;
        void host.owner
          .terminate()
          .catch(() => process.stderr.write('{"code":"desktop_read_host_cleanup_unconfirmed"}\n'));
      }
      throw error;
    }
    host.users++;
    async function release() {
      if (--host.users === 0) {
        if (current === host) current = undefined;
        await host.owner.terminate();
      }
    }
    return { host, release };
  }
  function attach({ reader, lifetime }: ReaderAttachment) {
    try {
      const { host, release } = connect(reader);
      const lost = () => lifetime.close();
      host.worker.addEventListener('close', lost);
      lifetime.once('close', () => {
        host.worker.removeEventListener('close', lost);
        void release().catch(() =>
          process.stderr.write('{"code":"desktop_read_host_cleanup_unconfirmed"}\\n'),
        );
      });
    } catch {
      reader.close();
      lifetime.close();
    }
  }
  function acquire() {
    const { port1, port2 } = new MessageChannel();
    const detached = Promise.withResolvers<void>();
    let acknowledged = false;
    port1.on('message', (message) => {
      if (message?.detached) acknowledged = true;
    });
    let connection: ReturnType<typeof connect>;
    try {
      connection = connect(port2);
    } catch (error) {
      port1.close();
      port2.close();
      throw error;
    }
    const { host, release } = connection;
    port1.once('close', () => {
      if (acknowledged) detached.resolve();
      else void host.exited.promise.then(detached.resolve);
    });
    let termination: Promise<void> | undefined;
    async function detach() {
      port1.postMessage({ detach: true });
      await detached.promise;
      await release();
    }
    return {
      worker: port1,
      terminate() {
        termination ??= detach();
        return termination;
      },
    };
  }
  return Object.assign(acquire, { attach });
}
