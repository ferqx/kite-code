import { BrowserTransportError, verificationPrompt } from '@kite-ai/agent/browser';
import type { Json } from '@kite-ai/agent/extensions';
import { AccessibleDocument, type DocumentState } from './accessibility';
import { denied } from './inputs';
import type { OwnedDocumentPort } from './page-driver';

type Transfer<K extends 'upload' | 'download'> = {
  op: 'pageTransfer';
  kind: K;
  backendNodeId: number;
  expectedNavigation: number;
};
export type EvidenceRequest =
  | { op: 'pageWebMcp'; expectedNavigation: number }
  | Transfer<'upload'>
  | Transfer<'download'>
  | {
      op: 'pageImage';
      kind: 'full' | 'annotated' | 'viewport';
      format: 'png' | 'jpeg';
      quality?: number;
      expectedNavigation: number;
    };

export async function checkOutputPage(
  port: OwnedDocumentPort,
  source: DocumentState,
  navigation: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (source.navigation !== navigation) denied('browser_page_observation_changed');
  const tree = await port.send('Accessibility.getFullAXTree', {}, signal, navigation);
  const current = await port.read(signal);
  signal.throwIfAborted();
  if (current.navigation !== navigation || current.url !== source.url || current.popupBlocked)
    denied('browser_page_observation_changed');
  const view = new AccessibleDocument().observe(tree, current);
  if (view.truncated || Object.keys(view.refs).length > 200 || view.snapshot.length > 65536)
    denied('browser_locator_incomplete');
  if (verificationPrompt(view.snapshot, view.title)) denied('browser_user_action_required');
}

export async function pageOutput(
  port: OwnedDocumentPort,
  source: DocumentState,
  operation: Exclude<EvidenceRequest, Transfer<'download'>>,
  signal: AbortSignal,
): Promise<Json> {
  if (!port.evidence) denied('browser_api_unavailable');
  const check = () => checkOutputPage(port, source, operation.expectedNavigation, signal);
  await check();
  const result = await port.evidence(operation, signal);
  const upload = operation.op === 'pageTransfer';
  try {
    signal.throwIfAborted();
    if (
      !result ||
      typeof result !== 'object' ||
      Array.isArray(result) ||
      result.navigation !== source.navigation ||
      result.url !== source.url
    )
      denied('browser_page_observation_changed');
    if (upload) {
      const receipt = result.value;
      if (
        !receipt ||
        typeof receipt !== 'object' ||
        Array.isArray(receipt) ||
        receipt.selected !== true ||
        typeof receipt.bytes !== 'number' ||
        receipt.bytes <= 0 ||
        receipt.bytes > 4194304 ||
        !Number.isSafeInteger(receipt.bytes) ||
        (receipt.count !== undefined &&
          (typeof receipt.count !== 'number' ||
            !Number.isSafeInteger(receipt.count) ||
            receipt.count < 2 ||
            receipt.count > 4 ||
            receipt.bytes < receipt.count ||
            Object.keys(receipt).sort().join(',') !== 'bytes,count,selected'))
      )
        denied('browser_page_upload_unconfirmed');
      return { inputDispatched: true };
    }
    await check();
    if (operation.op === 'pageWebMcp') {
      const { value } = result;
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        typeof value.invocable !== 'boolean' ||
        (value.invocable && (!value.available || value.truncated)) ||
        typeof value.available !== 'boolean' ||
        typeof value.truncated !== 'boolean' ||
        typeof value.declaredCount !== 'number' ||
        !Number.isSafeInteger(value.declaredCount) ||
        value.declaredCount < 0 ||
        typeof value.readOnlyHints !== 'number' ||
        !Number.isSafeInteger(value.readOnlyHints) ||
        value.readOnlyHints < 0 ||
        value.readOnlyHints > value.declaredCount ||
        !Array.isArray(value.tools) ||
        value.tools.length > Math.min(16, value.declaredCount)
      )
        denied('browser_page_observation_changed');
      const tools: Json[] = value.tools.map((t): Json => {
        if (
          !t ||
          typeof t !== 'object' ||
          Array.isArray(t) ||
          typeof t.invocable !== 'boolean' ||
          (t.invocable && !value.invocable) ||
          typeof t.readOnlyHint !== 'boolean' ||
          typeof t.name !== 'string' ||
          !/^[a-zA-Z_-]{1,40}$/.test(t.name)
        )
          denied('browser_page_observation_changed');
        if (!t.invocable) return { name: t.name, readOnlyHint: t.readOnlyHint, invocable: false };
        const keys = t.inputKeys,
          required = t.requiredKeys;
        if (
          t.inputType !== 'string' ||
          !Array.isArray(keys) ||
          !Array.isArray(required) ||
          keys.length > 8 ||
          new Set(keys).size !== keys.length ||
          new Set(required).size !== required.length ||
          keys.some((k) => typeof k !== 'string' || !/^[a-zA-Z][a-zA-Z_]{0,39}$/.test(k)) ||
          required.some((k) => !keys.includes(k))
        )
          denied('browser_page_observation_changed');
        return {
          name: t.name,
          readOnlyHint: t.readOnlyHint,
          invocable: true,
          inputType: 'string',
          inputKeys: keys,
          requiredKeys: required,
        };
      });
      if (
        value.invocable !==
        tools.some(
          (t) => t !== null && typeof t === 'object' && !Array.isArray(t) && t.invocable === true,
        )
      )
        denied('browser_page_observation_changed');
      return {
        value: {
          available: value.available,
          truncated: value.truncated,
          invocable: value.invocable,
          declaredCount: value.declaredCount,
          readOnlyHints: value.readOnlyHints,
          tools,
        },
      };
    }
    const { mediaType, width, height, data, annotations } = result;
    if (
      mediaType !== (operation.format === 'png' ? 'image/png' : 'image/jpeg') ||
      typeof width !== 'number' ||
      typeof height !== 'number' ||
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width < 1 ||
      width > 1920 ||
      height < 1 ||
      height > (operation.kind === 'full' ? 8192 : 1080) ||
      width * height > 8388608 ||
      typeof data !== 'string' ||
      (operation.kind === 'annotated' ? !Array.isArray(annotations) : annotations !== undefined)
    )
      denied('browser_capture_image_invalid');
    return { value: { mediaType, width, height, data, ...(annotations ? { annotations } : {}) } };
  } catch (error) {
    if (upload) throw new BrowserTransportError('browser_page_upload_unconfirmed', true);
    throw error;
  }
}
