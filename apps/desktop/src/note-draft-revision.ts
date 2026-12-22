import type { BrowserDraftDocument } from './browser-annotation-content';
import type { NativeDraft } from './native-bridge';

export function isCommittedPlainDraftClear(
  draft: NativeDraft,
  revision: number,
  commandId?: string,
): boolean {
  return (
    draft.revision === revision + 1 &&
    draft.consumedFrom?.revision === revision &&
    (commandId === undefined || draft.consumedFrom.commandId === commandId) &&
    draft.content === '' &&
    !draft.references?.length &&
    !draft.browserAnnotations?.length &&
    !draft.outputFiles?.length
  );
}

/** An accepted receipt does not prove that host storage consumed a draft. */
export function reconciledNoteRevision(
  revision: number,
  commandId: string,
  saved: {
    revision: number;
    consumedFrom?: { commandId: string; revision: number };
  },
): number {
  if (saved.revision === revision) return revision;
  if (
    saved.revision === revision + 1 &&
    saved.consumedFrom?.commandId === commandId &&
    saved.consumedFrom.revision === revision
  )
    return saved.revision;
  throw Error('browser_draft_save_unconfirmed');
}

// Keep field order and absent collections identical across local edits and Main reads.
export function draftSignature(document: BrowserDraftDocument): string {
  return JSON.stringify({
    content: document.content,
    ...(document.references?.length ? { references: document.references } : {}),
    browserAnnotations: document.browserAnnotations ?? [],
    annotationImageOffset: document.browserAnnotations?.length
      ? (document.annotationImageOffset ?? 0)
      : 0,
    outputFiles: document.outputFiles ?? [],
  });
}

/** Reuse a save receipt already available this turn. Slow or failed autosaves
 * run independently of command delivery. */
export async function opportunisticSave(saving: Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      saving.catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 0);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
