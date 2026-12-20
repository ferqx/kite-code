import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  describeDocumentDelivery,
  documentDeliveryCommand,
} from '../../../src/permissions/document-delivery';

export async function prepareDocumentDeliveryFixture(root: string, name: string, payload: string) {
  const workspace = join(root, 'delivery-workspace');
  await mkdir(workspace);
  const source = join(workspace, name);
  await writeFile(source, payload);
  const delivery = describeDocumentDelivery({
    command: `"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" stage --input '${name}'`,
    powershell: false,
    root: workspace,
    cwd: workspace,
    enabled: true,
    protectedPaths: [],
  });
  if (!delivery || delivery === 'invalid-source') throw Error('fixture_delivery_not_planned');
  return {
    source,
    command: documentDeliveryCommand(
      delivery,
      {
        runner: process.execPath,
        helper: fileURLToPath(
          new URL('../../../src/tools/documents/kite-documents.ts', import.meta.url),
        ),
      },
      false,
    ),
  };
}
