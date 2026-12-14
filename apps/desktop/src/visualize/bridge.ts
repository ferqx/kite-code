import type { PublicView } from '@kite-ai/client';
import {
  isVisualRevision,
  type VisualRevision,
  visualObject,
  visualOwner,
  visualType,
} from '@kite-ai/client/visualize';

export type VisualHistoryRequest = {
  method: 'visualize.history';
  generation: number;
  viewSelection: number;
  historyEpoch: number;
  afterKey?: string;
};
export type VisualHistoryPage = {
  kind: 'visualize.history';
  storeId: string;
  sessionId: string;
  rows: VisualRevision[];
  unavailable: string[];
  next: string | null;
};
export function visualHistoryPage(
  views: readonly PublicView[],
  scope: { storeId: string; sessionId: string },
): VisualHistoryPage {
  const view = views[0];
  const data = view?.payload;
  if (
    views.length !== 1 ||
    view?.extensionId !== visualOwner ||
    view.contentType !== visualType ||
    view.contentVersion !== 1 ||
    !visualObject(data) ||
    data.sessionId !== scope.sessionId ||
    !Array.isArray(data.rows) ||
    !Array.isArray(data.unavailable) ||
    !data.unavailable.every(
      (id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 256,
    ) ||
    data.rows.length + data.unavailable.length > 64 ||
    !data.rows.every(isVisualRevision) ||
    (data.next !== null &&
      (typeof data.next !== 'string' || !/^revision-[a-f0-9]{64}$/.test(data.next)))
  )
    throw Error('invalid_visual_history');
  return {
    kind: 'visualize.history',
    ...scope,
    rows: data.rows,
    unavailable: data.unavailable,
    next: data.next,
  };
}
