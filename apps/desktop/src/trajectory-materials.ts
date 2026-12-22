import { readTrajectoryEvidence, type TrajectoryEvidenceSource } from '@kite-ai/client';
import { canonicalSerialize, parseDecimal64, type TrajectorySnapshot } from '@kite-ai/trajectory';
import { displayText } from '@kite-ai/ui/desktop/messages';
import type {
  TrajectoryEvidenceView,
  TrajectoryMaterialTarget,
} from '@kite-ai/ui/desktop/trajectory';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { decodeTrajectoryEvidence } from './trajectory-evidence-view';

const emptyTargets: readonly TrajectoryMaterialTarget[] = [];
const maxCachedDetails = 32;
const maxCachedDetailBytes = 32 * 1024 * 1024;

interface CachedDetail {
  view: TrajectoryEvidenceView;
  bytes: number;
  image?: Blob;
  relatedScope?: number;
}
function targetKey(target: TrajectoryMaterialTarget) {
  return canonicalSerialize({
    event: target.event,
    reference: target.reference,
  });
}
function identity(target: TrajectoryMaterialTarget): TrajectoryEvidenceView {
  return {
    eventId: target.event.eventId,
    evidenceId: target.reference.evidenceId,
    contentVersion: target.reference.contentVersion,
    kind: target.reference.kind,
    mediaType: target.reference.mediaType,
    status: 'loading',
  };
}
export function materialTargetsKey(targets: readonly TrajectoryMaterialTarget[]): string {
  return canonicalSerialize(targets.map(targetKey));
}

/** Revalidate the selected original ref; this is not a permission or source lookup. */
export function trajectoryMaterialRequest(
  snapshot: TrajectorySnapshot,
  cursor: string,
  target: TrajectoryMaterialTarget,
) {
  const { event, reference } = target;
  if (
    event.sessionId !== snapshot.sessionId ||
    (snapshot.runId !== undefined && event.runId !== snapshot.runId) ||
    (snapshot.executionId !== undefined && event.executionId !== snapshot.executionId) ||
    parseDecimal64(event.sequence) > parseDecimal64(cursor) ||
    parseDecimal64(cursor) > parseDecimal64(snapshot.upperCursor) ||
    !event.evidenceRefs.some(
      (candidate) => canonicalSerialize(candidate) === canonicalSerialize(reference),
    )
  )
    throw Error('trajectory_evidence_identity_mismatch');
  return {
    storeId: snapshot.storeId,
    sessionId: snapshot.sessionId,
    upperCursor: snapshot.upperCursor,
    atCursor: event.sequence,
    eventId: event.eventId,
    evidenceId: reference.evidenceId,
    contentVersion: reference.contentVersion,
  };
}

/** Reuse completed, exact details only while their source and reading scope are active. */
export function useTrajectoryMaterials({
  source,
  snapshot,
  cursor,
  ownerKey,
  relatedSnapshots = [],
}: {
  source: TrajectoryEvidenceSource | null;
  snapshot: TrajectorySnapshot | null;
  cursor: string;
  ownerKey: string;
  relatedSnapshots?: readonly TrajectorySnapshot[];
}) {
  const [request, setRequest] = useState<{
    key: string;
    targets: readonly TrajectoryMaterialTarget[];
    source: TrajectoryEvidenceSource | null;
    scopeKey: string;
  }>({ key: '', targets: emptyTargets, source: null, scopeKey: '' });
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    cache: object | null;
    key: string;
    materials: readonly TrajectoryEvidenceView[];
  }>({ cache: null, key: '', materials: [] });
  const [visibility, setVisibility] = useState(() => ({
    visible: typeof document === 'undefined' || document.visibilityState !== 'hidden',
  }));
  const alive = useRef(true);
  const epoch = useRef(0);
  const snapshotKey = snapshot
    ? canonicalSerialize({
        storeId: snapshot.storeId,
        sessionId: snapshot.sessionId,
        runId: snapshot.runId ?? null,
        executionId: snapshot.executionId ?? null,
        upperCursor: snapshot.upperCursor,
      })
    : '';
  const scopeKey = canonicalSerialize({ snapshotKey, cursor, ownerKey });
  const cache = useMemo(
    () => ({
      source,
      scopeKey,
      visibility,
      entries: new Map<string, CachedDetail>(),
      relatedScopes: new WeakMap<TrajectorySnapshot, number>(),
      nextRelatedScope: 1,
      bytes: 0,
    }),
    [source, scopeKey, visibility],
  );
  const requestCurrent = request.source === cache.source && request.scopeKey === cache.scopeKey;
  const boundTargets =
    snapshot && requestCurrent
      ? request.targets.map((target) => {
          const isPrimary = target.event.sessionId === snapshot.sessionId;
          const targetSnapshot = isPrimary
            ? snapshot
            : relatedSnapshots.find(
                (related) =>
                  related.storeId === snapshot.storeId &&
                  related.sessionId === target.event.sessionId &&
                  related.runId !== undefined &&
                  related.runId === target.event.runId &&
                  related.upperCursor === cursor,
              );
          let relatedScope: number | undefined;
          if (!isPrimary && targetSnapshot) {
            relatedScope = cache.relatedScopes.get(targetSnapshot);
            if (relatedScope === undefined) {
              relatedScope = cache.nextRelatedScope++;
              cache.relatedScopes.set(targetSnapshot, relatedScope);
            }
          }
          const scope = isPrimary ? 0 : relatedScope;
          return { target, targetSnapshot, relatedScope, key: `${scope}:${targetKey(target)}` };
        })
      : [];
  const readKey = canonicalSerialize({ targets: boundTargets.map(({ key }) => key), revision });
  const selectedKey = useRef(request.key);
  const onMaterialsChange = useCallback(
    (targets: readonly TrajectoryMaterialTarget[]) => {
      if (!alive.current) return;
      const unique = [...new Map(targets.map((target) => [targetKey(target), target])).values()];
      const key = materialTargetsKey(unique);
      selectedKey.current = key;
      setRequest((prior) =>
        prior.key === key && prior.source === source && prior.scopeKey === scopeKey
          ? prior
          : { key, targets: unique, source, scopeKey },
      );
    },
    [source, scopeKey],
  );
  const onMaterialsRetry = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    const changed = () => {
      const visible = document.visibilityState !== 'hidden';
      setVisibility((current) => (current.visible === visible ? current : { visible }));
    };
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }, []);
  useEffect(() => {
    const activeScopes = new Set(relatedSnapshots.map((scope) => cache.relatedScopes.get(scope)));
    for (const [key, entry] of cache.entries) {
      if (entry.relatedScope === undefined || activeScopes.has(entry.relatedScope)) continue;
      cache.entries.delete(key);
      cache.bytes -= entry.bytes;
    }
  }, [cache, relatedSnapshots]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: readKey contains the requested originals, their exact authorizations and retry revision.
  useEffect(() => {
    // The panel can publish a new selection in its layout effect before this
    // render's read starts. Never open the previous target on a renewed grant.
    if (selectedKey.current !== request.key) return;
    const current = ++epoch.current;
    const task = new AbortController();
    const urls = new Set<string>();
    if (
      !source ||
      !snapshot ||
      !requestCurrent ||
      !cache.visibility.visible ||
      !boundTargets.length
    ) {
      setResult({ cache, key: readKey, materials: [] });
      return () => task.abort();
    }
    const show = ({ view, image }: CachedDetail): TrajectoryEvidenceView => {
      if (!image) return view;
      const imageUrl = URL.createObjectURL(image);
      urls.add(imageUrl);
      return { ...view, imageUrl };
    };
    const views = boundTargets.map(({ target, key }) => {
      const saved = cache.entries.get(key);
      if (!saved) return identity(target);
      cache.entries.delete(key);
      cache.entries.set(key, saved);
      return show(saved);
    });
    setResult({ cache, key: readKey, materials: views });
    let next = 0;
    const commit = (index: number, value: TrajectoryEvidenceView, saved?: CachedDetail) => {
      if (!alive.current || epoch.current !== current || task.signal.aborted) return;
      if (saved && saved.bytes <= maxCachedDetailBytes) {
        const { key, relatedScope } = boundTargets[index]!;
        cache.entries.set(key, { ...saved, relatedScope });
        cache.bytes += saved.bytes;
        while (cache.entries.size > maxCachedDetails || cache.bytes > maxCachedDetailBytes) {
          const [oldKey, old] = cache.entries.entries().next().value!;
          cache.entries.delete(oldKey);
          cache.bytes -= old.bytes;
        }
      }
      views[index] = value;
      setResult({ cache, key: readKey, materials: [...views] });
    };
    const worker = async () => {
      for (;;) {
        const index = next++;
        const bound = boundTargets[index];
        if (!bound || task.signal.aborted) return;
        const { target, targetSnapshot } = bound;
        if (views[index]?.status !== 'loading') continue;
        const base = identity(target);
        if (
          ['missing', 'unavailable', 'redacted', 'empty'].includes(target.reference.availability)
        ) {
          commit(index, { ...base, status: target.reference.availability });
          continue;
        }
        try {
          if (!targetSnapshot) throw Error('trajectory_evidence_identity_mismatch');
          const input = trajectoryMaterialRequest(targetSnapshot, cursor, target);
          const result = await readTrajectoryEvidence(source, input, { signal: task.signal });
          task.signal.throwIfAborted();
          const decoded = decodeTrajectoryEvidence(
            target.reference.kind,
            result.descriptor.mediaType,
            result.content,
          );
          const view: TrajectoryEvidenceView = {
            ...base,
            ...decoded,
            status: result.descriptor.availability,
            mediaType: result.descriptor.mediaType,
          };
          const image = /^image\/(?:png|jpeg|webp|gif)(?:;|$)/i.test(result.descriptor.mediaType)
            ? new Blob([Uint8Array.from(result.content)], { type: result.descriptor.mediaType })
            : undefined;
          const material = { view, image, bytes: result.content.byteLength };
          commit(index, show(material), view.status === 'unavailable' ? undefined : material);
        } catch (cause) {
          if (task.signal.aborted || epoch.current !== current) return;
          const reason =
            cause instanceof Error && /^[a-z][a-z0-9_]{0,100}$/.test(cause.message)
              ? cause.message
              : 'trajectory_evidence_unavailable';
          if (reason === 'trajectory_bundle_evidence_omitted') {
            const view: TrajectoryEvidenceView = {
              ...base,
              status: 'missing',
              notice: displayText('content', 'materialNotIncluded'),
            };
            commit(index, view, { view, bytes: 0 });
            continue;
          }
          commit(index, {
            ...base,
            status: 'unavailable',
            notice: displayText('content', 'cannotReadMaterial'),
          });
        }
      }
    };
    void Promise.allSettled(Array.from({ length: Math.min(2, boundTargets.length) }, worker));
    return () => {
      task.abort();
      epoch.current++;
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [cache, readKey, requestCurrent]);
  // A replaced scope cannot render the prior result, even before the read effect cleans up.
  const materials =
    !snapshot || !visibility.visible || !requestCurrent
      ? []
      : !source
        ? request.targets.map((target) => ({
            ...identity(target),
            status: 'unavailable' as const,
            notice: displayText('content', 'originalSourceUnavailable'),
          }))
        : result.cache === cache && result.key === readKey
          ? result.materials
          : boundTargets.flatMap(({ target, targetSnapshot, key }) => {
              if (!targetSnapshot) return [];
              const saved = cache.entries.get(key);
              return [saved && !saved.image ? saved.view : identity(target)];
            });
  return { materials, onMaterialsChange, onMaterialsRetry };
}
