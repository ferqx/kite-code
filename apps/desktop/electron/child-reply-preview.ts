import { childReplySource, type NativeBackgroundChild } from '../src/background-bridge';
import type { NativeRequest } from '../src/native-bridge';
import type { NativeBackgroundScope as Scope } from './background';

type Request = Extract<NativeRequest, { method: 'reply.preview' }>;
const key = (scope: Scope) =>
  JSON.stringify([
    scope.generation,
    scope.storeId,
    scope.subjectId,
    scope.rootSessionId,
    scope.viewSelection,
    scope.historyEpoch,
  ]);

// Remember identifiers only. A delta that omits the active row leaves its binding intact.
export class ChildReplyPreviews {
  private readonly children = new Map<
    string,
    { root: string; context: string; cursor: string; source?: ReturnType<typeof childReplySource> }
  >();
  clear() {
    this.children.clear();
  }
  observe(scope: Scope, body: NativeBackgroundChild) {
    const id = body.session.id;
    const root = key(scope);
    const context = JSON.stringify([body.session.contextSelectionId, body.item.execution.id]);
    const last = this.children.get(id);
    const cursor = body.historyCursor;
    if (
      !cursor ||
      !scope.viewSelection ||
      scope.historyEpoch === undefined ||
      body.session.rootSessionId !== scope.rootSessionId ||
      body.session.deletedAt !== null ||
      body.presentation?.unavailable ||
      body.item.execution.childSessionId !== id ||
      body.item.execution.originStoreId !== scope.storeId
    ) {
      this.children.delete(id);
      return;
    }
    const previous = last?.root === root && last.context === context ? last : undefined;
    if (previous && BigInt(previous.cursor) > BigInt(cursor)) return;
    let source = body.changes ? previous?.source : undefined;
    if (source && body.changes?.removedIds.includes(source.messageId)) source = undefined;
    for (const row of body.messages) {
      if (source?.messageId === row.id) source = undefined;
      if (row.sessionId === id && row.status === 'incomplete' && !row.outputBody?.complete)
        source = childReplySource(row) ?? source;
    }
    this.children.delete(id);
    if (this.children.size >= 64) this.children.delete(this.children.keys().next().value!);
    this.children.set(id, { root, context, cursor, source });
  }
  admits(scope: Scope | undefined, input: Request) {
    const child = this.children.get(input.sessionId);
    return (
      !!scope &&
      child?.root === key(scope) &&
      scope.storeId === input.expectedStoreId &&
      scope.generation === input.generation &&
      scope.viewSelection === input.viewSelection &&
      scope.historyEpoch === input.historyEpoch &&
      child.source?.messageId === input.messageId &&
      child.source.runId === input.runId &&
      child.source.executionId === input.executionId
    );
  }
}
