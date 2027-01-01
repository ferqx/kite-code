import { randomUUID } from 'node:crypto';
import type { Json } from '@kite-ai/agent/extensions';
import type { DocumentState } from './accessibility';
import { denied } from './inputs';
import type { OwnedDocumentPort } from './page-driver';
import { checkOutputPage } from './page-outputs';

type Receipt = { result: Json } | { error: unknown };
type Download = {
  id: string;
  source: DocumentState;
  owner: AbortController;
  signal: AbortSignal;
  busy: boolean;
  receipt?: Receipt;
  wake?: () => void;
};

function validateTimeout(ms: number) {
  if (!Number.isInteger(ms) || ms < 1 || ms > 20000) denied('browser_control_arguments_invalid');
}

function requireSource(job: Download, source: DocumentState) {
  if (
    source.navigation !== job.source.navigation ||
    source.url !== job.source.url ||
    source.popupBlocked
  ) {
    job.owner.abort();
    denied('browser_page_observation_changed');
  }
}

function file(result: Json, source: DocumentState) {
  if (
    !result ||
    typeof result !== 'object' ||
    Array.isArray(result) ||
    result.navigation !== source.navigation ||
    result.url !== source.url
  )
    denied('browser_page_observation_changed');
  const value = result.value;
  if (!value || typeof value !== 'object' || Array.isArray(value))
    denied('browser_page_download_invalid');
  const { data, bytes, name, mediaType } = value;
  if (
    typeof bytes !== 'number' ||
    !Number.isSafeInteger(bytes) ||
    bytes < 1 ||
    bytes > 4194304 ||
    typeof data !== 'string' ||
    data.length !== 4 * Math.ceil(bytes / 3) ||
    typeof name !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,128}\.(txt|csv|pdf|json|jpg|png)$/.test(name) ||
    typeof mediaType !== 'string' ||
    ![
      'text/plain',
      'text/csv',
      'application/pdf',
      'application/json',
      'image/png',
      'image/jpeg',
    ].includes(mediaType)
  )
    denied('browser_page_download_invalid');
  const decoded = Buffer.from(data, 'base64');
  if (decoded.length !== bytes || decoded.toString('base64') !== data)
    denied('browser_page_download_invalid');
  return { data, bytes, name, mediaType };
}

export function createPageDownloads(port: OwnedDocumentPort, lifetime: AbortSignal) {
  let pending: Download | undefined;
  let closed = false;

  function validate(signal: AbortSignal, ms: number) {
    lifetime.throwIfAborted();
    signal.throwIfAborted();
    if (closed) denied('browser_control_not_owned');
    validateTimeout(ms);
  }

  function reserve(source: DocumentState, signal: AbortSignal) {
    const owner = new AbortController();
    const job: Download = {
      source: { ...source },
      id: randomUUID(),
      owner,
      signal: AbortSignal.any([lifetime, signal, owner.signal]),
      busy: true,
    };
    pending = job;
    const timer = setTimeout(() => owner.abort(Error('browser_page_download_expired')), 60000);
    timer.unref();
    job.signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        if (pending === job) pending = undefined;
        job.receipt = undefined;
        job.wake?.();
      },
      { once: true },
    );
    return job;
  }

  // A short wait expires independently of the one transfer. Its continuation
  // can only retain the private receipt and wake the single active claimant.
  async function claim(job: Download, ms: number, signal: AbortSignal): Promise<Json> {
    const cancel = () => job.owner.abort(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    let retained = false;
    try {
      if (signal.aborted) cancel();
      job.signal.throwIfAborted();
      if (!job.receipt) {
        const wake = Promise.withResolvers<void>();
        job.wake = () => wake.resolve();
        const timer = setTimeout(job.wake, ms);
        try {
          await wake.promise;
        } finally {
          clearTimeout(timer);
          job.wake = undefined;
        }
      }
      job.signal.throwIfAborted();
      const receipt = job.receipt;
      if (!receipt) {
        retained = true;
        return { value: { downloadId: job.id, completed: false } };
      }
      if ('error' in receipt) throw receipt.error;
      const attachment = file(receipt.result, job.source);
      await checkOutputPage(port, job.source, job.source.navigation, job.signal);
      job.signal.throwIfAborted();
      return { value: { ...attachment, downloadId: job.id, completed: true } };
    } finally {
      signal.removeEventListener('abort', cancel);
      job.busy = false;
      if (!retained) job.owner.abort();
    }
  }

  return {
    async start(
      source: DocumentState,
      backendNodeId: number,
      timeoutMs: number,
      signal: AbortSignal,
    ): Promise<Json> {
      validate(signal, timeoutMs);
      if (!port.evidence) denied('browser_api_unavailable');
      if (!Number.isSafeInteger(backendNodeId) || backendNodeId < 1)
        denied('browser_control_arguments_invalid');
      if (pending) {
        requireSource(pending, source);
        denied('browser_page_download_busy');
      }
      if (source.popupBlocked) denied('browser_page_observation_changed');
      const job = reserve(source, signal);
      try {
        await checkOutputPage(port, job.source, job.source.navigation, job.signal);
        job.signal.throwIfAborted();
        const settle = (receipt: Receipt) => {
          if (job.signal.aborted || pending !== job) return;
          job.receipt = receipt;
          job.wake?.();
        };
        void port
          .evidence(
            {
              op: 'pageTransfer',
              kind: 'download',
              backendNodeId,
              expectedNavigation: job.source.navigation,
            },
            job.signal,
          )
          .then(
            (result) => settle({ result }),
            (error) => settle({ error }),
          );
      } catch (error) {
        job.owner.abort();
        throw error;
      }
      return claim(job, timeoutMs, signal);
    },
    async wait(
      source: DocumentState,
      downloadId: string,
      timeoutMs: number,
      signal: AbortSignal,
    ): Promise<Json> {
      const job = pending;
      if (!job || job.id !== downloadId) denied('browser_page_download_invalid');
      requireSource(job, source);
      if (job.busy) denied('browser_page_download_busy');
      if (signal.aborted) job.owner.abort(signal.reason);
      validate(signal, timeoutMs);
      job.busy = true;
      return claim(job, timeoutMs, signal);
    },
    close() {
      closed = true;
      pending?.owner.abort();
    },
  };
}
