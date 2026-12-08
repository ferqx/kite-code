import type { PromptReference, PromptReferenceSearchResult } from '@kite-ai/ui/desktop';

export type NativePromptReference = PromptReference;

export type NativePromptReferencesRequest = {
  method: 'input.references.search';
  generation: number;
  expectedStoreId: string;
  workspaceId?: string;
  sessionId: string;
  query: string;
};
export type NativePromptReferencesResult = PromptReferenceSearchResult & {
  kind: 'input.references.search';
};

export type NativeDraftReferencesRequest = Omit<
  NativePromptReferencesRequest,
  'method' | 'query'
> & {
  method: 'input.references.resolve';
  workspaceId: string;
  ids: readonly string[];
};
export type NativeDraftReferencesResult = {
  kind: 'input.references.resolve';
  unavailableIds: readonly string[];
};

export function nativeReferenceMatches(query: string, ...values: (string | undefined)[]) {
  const strings = values.map((value) => value?.toLowerCase() ?? '');
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/u)
    .every((term) => strings.some((value) => value.includes(term)));
}
