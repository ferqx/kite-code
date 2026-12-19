import { strict as assert } from 'node:assert';
import type { Run } from '@kite-ai/client';

export function streamOwner(
  marker: string,
  run: Pick<Run, 'id' | 'sessionId' | 'originStoreId' | 'originCommandId'>,
) {
  const identity = ['native-run', run.originStoreId, run.sessionId, run.id];
  return {
    marker,
    turn: `turn:${JSON.stringify(identity)}`,
    submission: `turn:submission:${JSON.stringify(run.originCommandId)}`,
  };
}

// CDP runs this function in the renderer with the queried divs as its receiver.
// Keep it self-contained so the test can inspect detached portals without retaining them.
export function readStreamCaches(
  this: HTMLDivElement[],
  streams: readonly ReturnType<typeof streamOwner>[],
) {
  function count(node: Element) {
    const walker = node.ownerDocument.createTreeWalker(node);
    let total = 1;
    while (walker.nextNode()) total++;
    return total;
  }
  const container = '.conversation-cache-container';
  return this.filter((node) => node.matches(container)).map((node) => {
    const keys = new Set(
      [...node.querySelectorAll('[data-conversation-entry-key]')]
        .filter((entry) => entry.closest(container) === node)
        .map((entry) => entry.getAttribute('data-conversation-entry-key')),
    );
    const owners = streams
      .filter(({ turn, submission }) => keys.has(turn) || keys.has(submission))
      .map(({ marker }) => marker);
    const ticks = [...node.querySelectorAll('article.message.assistant .typeset p')].filter(
      (p) =>
        /^(?:ROOT_[0-3]|CHILD_[0-3]_[0-2])_TICK_[0-9]+$/.test(p.textContent) &&
        p.closest(container) === node,
    );
    // Markdown also emits a text node between adjacent paragraphs. A separator
    // belongs to the stream only when both its immediate neighbors are ticks.
    const separators = ticks.filter((tick, index) => {
      const gap = tick.previousSibling;
      return (
        index > 0 &&
        gap?.nodeType === 3 &&
        gap.nodeValue === '\n' &&
        gap.previousSibling === ticks[index - 1]
      );
    });
    return {
      owners,
      connected: node.isConnected,
      nodes: count(node),
      ticks: ticks.map((p) => p.textContent),
      tickNodes: ticks.reduce((total, p) => total + count(p), 0),
      separatorNodes: separators.length,
    };
  });
}

/** Only verified, unique synthetic paragraphs and their separators count as live output. */
export function countDetachedStreamNodes(rows: ReturnType<typeof readStreamCaches>) {
  assert.ok(Array.isArray(rows));
  assert.ok(rows.length <= 9, 'at most eight inactive portals plus the active tree');
  const owners = rows.flatMap((row) => row.owners);
  assert.equal(new Set(owners).size, owners.length, 'one body tree per root or child');
  assert.ok(owners.filter((owner) => owner.startsWith('ROOT_')).length <= 4);
  let total = 0;
  for (const row of rows) {
    assert.ok(row.owners.length <= 1, 'a cached transcript cannot mix sessions');
    const owner = row.owners[0];
    if (owner?.startsWith('ROOT_'))
      assert.ok(row.ticks.length > 0, 'owned live root body tick measurement must be present');
    assert.equal(new Set(row.ticks).size, row.ticks.length, 'cached ticks are not duplicated');
    for (const tick of row.ticks)
      assert.ok(owner && tick.startsWith(`${owner}_TICK_`), `foreign tick ${tick} in ${owner}`);
    if (!row.connected && owner) total += row.tickNodes + row.separatorNodes;
  }
  return total;
}
