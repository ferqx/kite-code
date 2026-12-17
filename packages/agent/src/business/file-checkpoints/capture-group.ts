import type { ExtensionRecord, ToolContext } from '../../extensions';
import { AgentError } from '../../storage/types';
import { decode, headType, write } from './records';

interface Group {
  tail: Promise<void>;
  head?: ExtensionRecord;
  active: number;
  unknown: boolean;
}
const groups = new WeakMap<object, Group>();

// Each adapter opens its own checkpoint instance. Only the response identity is
// shared. Serialize journal transitions, never the file reads or publications.
export async function withCaptureGroup<T>(
  context: ToolContext,
  work: (group: Group) => Promise<T>,
) {
  const token = context.fileCaptureGroup ?? context;
  let group = groups.get(token);
  if (!group) {
    group = { tail: Promise.resolve(), active: 0, unknown: false };
    groups.set(token, group);
  }
  const prior = group.tail;
  const next = Promise.withResolvers<void>();
  group.tail = next.promise;
  await prior;
  try {
    return await work(group);
  } finally {
    next.resolve();
  }
}

export async function beginCapture(context: ToolContext, group: Group, checkpointId: string) {
  const key = `checkpoint/${checkpointId}/head`;
  const old = await context.records.get(key);
  if (group.unknown) throw new AgentError('checkpoint_capture_unconfirmed');
  if (group.head) {
    if (group.head.key !== key || group.head.revision !== old?.revision)
      throw new AgentError('checkpoint_capture_unconfirmed');
  } else {
    if (old && decode<{ state: string }>(old, headType).state !== 'idle')
      throw new AgentError('checkpoint_capture_unconfirmed');
    group.head = await write(
      context,
      key,
      headType,
      { checkpointId, executionId: context.executionId, state: 'pending' },
      old,
    );
  }
  group.active++;
  return group.head;
}

export async function finishCapture(
  context: ToolContext,
  checkpointId: string,
  head: ExtensionRecord,
  unknown: boolean,
) {
  await withCaptureGroup(context, async (group) => {
    if (group.head !== head || group.active < 1)
      throw new AgentError('checkpoint_capture_unconfirmed');
    group.unknown ||= unknown;
    if (group.active === 1) {
      await write(
        context,
        head.key,
        headType,
        {
          checkpointId,
          executionId: context.executionId,
          state: group.unknown ? 'unknown' : 'idle',
        },
        head,
      );
      group.head = undefined;
    }
    group.active--;
  });
}
