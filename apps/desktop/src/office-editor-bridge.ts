/** Exact snapshots for persisted draft references. */
export type OfficeEditorSnapshot = {
  editorId: string;
  revision: number;
  name: string;
  slideCount: number;
  notes: string[];
  sourceHash: string;
};
