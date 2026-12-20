import { parentPort, workerData } from 'node:worker_threads';
import { type DesktopModelWorkerData, streamDesktopModel } from './desktop-model-host';

if (parentPort && workerData?.kind === 'desktop-model-stream')
  await streamDesktopModel(parentPort, workerData as DesktopModelWorkerData);
