import { parentPort } from 'node:worker_threads';

declare const self: Worker;

export const workerChannel = {
  receive<Data>(receive: (event: MessageEvent<Data>) => void): void {
    if (process.versions.bun) self.onmessage = receive;
    else if (parentPort)
      parentPort.on('message', (data: Data) => receive(new MessageEvent('message', { data })));
    else throw Error('worker_channel_unavailable');
  },
  postMessage(value: unknown, transfer?: ArrayBuffer[]): void {
    if (process.versions.bun) self.postMessage(value, { transfer });
    else if (parentPort) parentPort.postMessage(value, { transfer });
    else throw Error('worker_channel_unavailable');
  },
};
