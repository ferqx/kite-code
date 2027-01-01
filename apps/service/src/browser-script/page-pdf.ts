import { BrowserTransportError } from '@kite-ai/agent/browser';
import type { OwnedDocumentPort } from './page-driver';
import { checkOutputPage } from './page-outputs';

const limit = 4 * 1024 * 1024;
// Print only the exact observed document. Native checks are repeated by Main
// at print time. No document/path or PDF bytes are copied into the script.
export async function readPagePdf(
  port: OwnedDocumentPort,
  navigation: number,
  signal: AbortSignal,
  print: () => Promise<{ data: unknown; url: unknown; navigation: unknown }>,
) {
  const refuse = (message: string): never => {
    throw new BrowserTransportError(message, false);
  };
  const source = await port.read(signal);
  const check = () => checkOutputPage(port, source, navigation, signal);
  await check();
  const receipt = await print();
  signal.throwIfAborted();
  if (
    receipt?.url !== source.url ||
    receipt.navigation !== navigation ||
    typeof receipt.data !== 'string' ||
    !receipt.data ||
    receipt.data.length > 4 * Math.ceil(limit / 3)
  )
    return refuse('browser_page_pdf_invalid');
  const bytes = Buffer.from(receipt.data, 'base64');
  if (
    bytes.length > limit ||
    bytes.toString('base64') !== receipt.data ||
    bytes.toString('latin1', 0, 5) !== '%PDF-' ||
    !bytes.subarray(-1024).includes('%%EOF')
  )
    return refuse('browser_page_pdf_invalid');
  await check();
  return bytes;
}
