export type PromptReference = {
  kind: 'file' | 'skill' | 'plugin';
  id: string;
  name: string;
  detail?: string;
  source?: 'builtin' | 'workspace' | 'user';
  uri?: string;
};
export type PromptReferenceSearchEntry =
  | PromptReference
  | { kind: 'plugin-connection'; id: string; name: string; detail?: string };
export type PromptReferenceSearchResult = {
  entries: readonly PromptReferenceSearchEntry[];
  cacheable?: boolean;
};
export type PromptReferenceCache = Map<
  string,
  { revision: string; entries: readonly PromptReferenceSearchEntry[] }
>;
export {
  addPromptReference,
  joinPromptReferences,
  type PromptCapabilityReference,
  splitPromptReferences,
} from '@kite-ai/plugins';
