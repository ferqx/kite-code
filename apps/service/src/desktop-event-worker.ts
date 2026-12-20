import { parentPort, workerData } from 'node:worker_threads';
import { type DesktopEventWorkerData, serveDesktopEvents } from './desktop-event-host';

if (parentPort && workerData?.kind === 'desktop-event-feed')
  await serveDesktopEvents(parentPort, workerData as DesktopEventWorkerData);
