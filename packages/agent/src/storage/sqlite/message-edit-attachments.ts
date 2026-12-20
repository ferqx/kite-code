import { canonicalJson } from '../../json';
import { messageEditAttachments } from '../../message-edit-attachments';
import type { AcceptCommandInput } from '../port';
import { AgentError, type Json } from '../types';
import { linkMessageInputArtifact } from './artifact-operations';
import { validateMessageEdit } from './context-selection-operations';
import { registerInputFileImportInTransaction } from './input-file-imports';
import type { SqliteOperations } from './operations';

export function prepareMessageEditAttachments(db: SqliteOperations, input: AcceptCommandInput) {
  return db.tx(() => {
    const { request } = input;
    if (request.kind !== 'run.start' || !request.edit)
      throw new AgentError('invalid_input_request');
    db.identity(input.expectedStoreId);
    // If another identical submit already advanced the session, let ordinary admission
    // check the existing command and its digest instead of preparing a second time.
    if (db.row('SELECT id FROM command WHERE id=?', input.commandId)) return null;
    const session = db.row('SELECT * FROM session WHERE id=?', input.sessionId);
    if (!session || session.delete_requested || session.parent_id !== null)
      throw new AgentError('session_not_found');
    const original = validateMessageEdit(db, input, session)!;
    const expected = messageEditAttachments(
      input.commandId,
      input.sessionId,
      original.images ?? [],
      original.files ?? [],
    );
    // Preserve already-supported callers that send separately prepared, verified imports.
    if (
      canonicalJson(expected.images as unknown as Json) !==
        canonicalJson((request.images ?? []) as unknown as Json) ||
      canonicalJson(expected.files as unknown as Json) !==
        canonicalJson((request.files ?? []) as unknown as Json)
    )
      return null;
    for (const [index, image] of expected.images.entries())
      linkMessageInputArtifact(db, original.images![index]!.reference, image.reference);
    for (const [index, file] of expected.files.entries()) {
      const source = original.files![index]!.reference;
      const reference = file.reference;
      if (!source || !reference) continue;
      linkMessageInputArtifact(db, source, reference);
      registerInputFileImportInTransaction(db, {
        expectedStoreId: input.expectedStoreId,
        sessionId: input.sessionId,
        subjectId: input.subjectId,
        id: reference.id.slice('input-file-'.length),
        name: file.name,
        reference,
      });
    }
    return expected.files.filter((file) => file.reference);
  });
}
