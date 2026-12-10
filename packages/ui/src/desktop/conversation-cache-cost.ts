import type { RetainedConversationResource } from '../conversation-activity';

export const CONVERSATION_CACHE_ENTRY_BYTES = 8 * 1024 * 1024;
export const CONVERSATION_CACHE_ENTRY_NODES = 10_000;
const NODES_PER_TASK = 1024;

export type ConversationCacheCostSnapshot = { bytes: number; nodes: number };
export type ConversationCacheCostScheduler = (task: () => void) => () => void;
type ResourceCost = { readonly bytes: number };

function changesCost(records: MutationRecord[], measured: boolean) {
  return records.some((record) => {
    if (record.type === 'characterData')
      return (record.oldValue?.length ?? 0) !== (record.target.nodeValue?.length ?? 0);
    // A replacement can detach the current node of an in-flight TreeWalker.
    // Only a complete estimate can reuse a topology-changing equal-cost edit.
    if (!measured) return true;
    // React may replace a textarea's default text node with an equal copy.
    // Equal leaf-text replacement preserves the exact node/UTF-16 estimate.
    if (record.addedNodes.length !== record.removedNodes.length) return true;
    let delta = 0;
    for (const node of record.addedNodes) {
      if (node.nodeType !== 3) return true;
      delta += node.nodeValue?.length ?? 0;
    }
    for (const node of record.removedNodes) {
      if (node.nodeType !== 3) return true;
      delta -= node.nodeValue?.length ?? 0;
    }
    return delta !== 0;
  });
}

/** A DOM estimate is eligible only after a complete, unchanged background scan. */
export class ConversationCacheCost {
  private observer?: MutationObserver;
  private cancel?: () => void;
  private revision = 0;
  private measured?: { revision: number; bytes: number; nodes: number };
  private resources = new Map<RetainedConversationResource, ResourceCost>();
  private resourceBytes = 0;
  private changed?: () => void;
  private schedule: ConversationCacheCostScheduler;
  private container: HTMLElement;

  constructor(container: HTMLElement, schedule?: ConversationCacheCostScheduler) {
    this.container = container;
    this.schedule =
      schedule ??
      ((task) => {
        const view = container.ownerDocument.defaultView!;
        const id = view.setTimeout(task, 0);
        return () => view.clearTimeout(id);
      });
  }

  start(changed?: () => void) {
    if (this.observer) return;
    this.changed = changed;
    const Observer = this.container.ownerDocument.defaultView!.MutationObserver;
    this.observer = new Observer((records) => {
      if (changesCost(records, this.measured?.revision === this.revision)) this.invalidate();
    });
    this.observer.observe(this.container, {
      childList: true,
      characterData: true,
      characterDataOldValue: true,
      subtree: true,
    });
    this.invalidate(false);
  }

  stop() {
    this.observer?.disconnect();
    this.observer = undefined;
    this.changed = undefined;
    this.revision++;
    this.measured = undefined;
    this.cancel?.();
    this.cancel = undefined;
    this.resources.clear();
    this.resourceBytes = 0;
  }

  /** Verify a tree whose cost was invalidated by a streaming update just before it detached. */
  snapshot(measureMissing = false): ConversationCacheCostSnapshot | undefined {
    this.drain(false);
    if (measureMissing && this.observer && this.measured?.revision !== this.revision) {
      const cost = { nodes: 0, bytes: 0 };
      const walker = this.container.ownerDocument.createTreeWalker(this.container, 0xffffffff);
      // An extra step distinguishes an exact fit from a tree over the admission limit.
      if (this.measure(walker, cost, CONVERSATION_CACHE_ENTRY_NODES + 1)) {
        this.cancel?.();
        this.cancel = undefined;
        this.measured = { revision: this.revision, ...cost };
      }
    }
    const measured = this.measured;
    return measured?.revision === this.revision
      ? { nodes: measured.nodes, bytes: measured.bytes + this.resourceBytes }
      : undefined;
  }

  retain(resource: RetainedConversationResource) {
    this.remove(resource);
    const bytes =
      Number.isFinite(resource.bytes) && resource.bytes >= 0 ? resource.bytes : Infinity;
    const entry = { bytes };
    this.resources.set(resource, entry);
    this.resourceBytes += bytes;
    this.changed?.();
    return () => {
      if (this.resources.get(resource) !== entry) return false;
      this.remove(resource);
      return true;
    };
  }

  remove(resource: RetainedConversationResource) {
    const entry = this.resources.get(resource);
    if (!entry) return;
    this.resources.delete(resource);
    // Invalid estimates remain conservative without Infinity - Infinity becoming NaN.
    this.resourceBytes = Number.isFinite(this.resourceBytes)
      ? this.resourceBytes - entry.bytes
      : [...this.resources.values()].reduce((sum, value) => sum + value.bytes, 0);
  }

  private drain(notify = true) {
    if (
      this.observer &&
      changesCost(this.observer.takeRecords(), this.measured?.revision === this.revision)
    )
      this.invalidate(notify);
  }

  private measure(walker: TreeWalker, cost: ConversationCacheCostSnapshot, budget: number) {
    for (let count = 0; count < budget; count++) {
      const node = walker.nextNode();
      if (!node) return true;
      cost.nodes++;
      cost.bytes += 96 + (node.nodeValue?.length ?? 0) * 2;
      if (
        cost.nodes > CONVERSATION_CACHE_ENTRY_NODES ||
        cost.bytes > CONVERSATION_CACHE_ENTRY_BYTES
      )
        return true;
    }
    return false;
  }

  private invalidate(notify = true) {
    if (!this.observer) return;
    this.revision++;
    this.measured = undefined;
    this.cancel?.();
    if (notify) this.changed?.();
    if (!this.observer) return;
    const revision = this.revision;
    let walker: TreeWalker | undefined;
    const cost = { nodes: 0, bytes: 0 };
    const step = () => {
      if (!this.observer || revision !== this.revision) return;
      this.cancel = undefined;
      this.drain();
      if (!this.observer || revision !== this.revision) return;
      walker ??= this.container.ownerDocument.createTreeWalker(this.container, 0xffffffff);
      if (this.measure(walker, cost, NODES_PER_TASK)) this.measured = { revision, ...cost };
      else this.cancel = this.schedule(step);
    };
    this.cancel = this.schedule(step);
  }
}
