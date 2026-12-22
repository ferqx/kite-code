import { parentPort, workerData } from 'node:worker_threads';
import {
  type DesktopModelWorkerData,
  serveDesktopModelPool,
  streamDesktopModel,
} from './desktop-model-stream';

if (parentPort && workerData?.kind === 'desktop-model-stream')
  await streamDesktopModel(parentPort, workerData as DesktopModelWorkerData);
else if (parentPort && workerData?.kind === 'desktop-model-pool') serveDesktopModelPool(parentPort);
