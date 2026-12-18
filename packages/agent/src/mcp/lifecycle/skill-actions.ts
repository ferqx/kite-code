import { randomUUID } from 'node:crypto';
import type { Json, PublicExecution, ToolResult } from '../../extensions';
import { McpAdapterError } from '../errors';
import { mcpUnconfirmedContent } from '../result-feedback';
import type {
  captureSkillReader,
  RemoteSkill,
  RemoteSkillFile,
  SkillAttempt,
  SkillRead,
} from '../skill-reader';
import { digest } from './shared';

export type McpSkillSource = {
  serverId: string;
  label: string;
  identity: string;
  configDigest: string;
  generation: number;
  reader: NonNullable<ReturnType<typeof captureSkillReader>>;
  assertFresh(): Promise<void>;
};
export type SkillActionScope = {
  storeId: string;
  sessionId: string;
  runId: string;
  parentExecutionId: string;
};
type Result = RemoteSkill[] | RemoteSkillFile;
type Listing = {
  controller: AbortController;
  consumers: number;
  attempt: SkillAttempt;
  work: Promise<RemoteSkill[]>;
};

export class UnconfirmedSkillRead extends McpAdapterError {
  readonly result: ToolResult;
  constructor(cancelled: boolean) {
    const code = cancelled ? 'mcp_cancel_unconfirmed' : 'mcp_read_unconfirmed';
    super(code);
    this.result = {
      outcome: 'outcome_unknown',
      content: mcpUnconfirmedContent(code),
      details: { code, adapterAttempted: true, remoteStopConfirmed: false },
    };
  }
}

export function createSkillActions() {
  const pending = new Map<
    string,
    (own: PublicExecution, signal: AbortSignal) => Promise<ToolResult>
  >();
  const listings = new Map<string, Listing>();
  // Share only overlapping, separately dispatched actions in the same Run and connection.
  function acquire(key: string, source: McpSkillSource, attempt: SkillAttempt) {
    const existing = listings.get(key);
    if (existing && !existing.controller.signal.aborted) return existing;
    const controller = new AbortController();
    const work = source.reader.list(controller.signal, attempt).finally(() => {
      if (listings.get(key)?.controller === controller) listings.delete(key);
    });
    const entry = { controller, consumers: 0, attempt, work };
    listings.set(key, entry);
    return entry;
  }
  async function consume(entry: Listing, signal: AbortSignal) {
    entry.consumers++;
    const cancelled = Promise.withResolvers<never>();
    const abort = () => cancelled.reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    try {
      return await Promise.race([entry.work, cancelled.promise]);
    } finally {
      signal.removeEventListener('abort', abort);
      if (--entry.consumers === 0 && signal.aborted) entry.controller.abort(signal.reason);
    }
  }
  return {
    async invoke(
      source: McpSkillSource,
      scope: SkillActionScope,
      selection: (SkillRead & { listingId: string }) | undefined,
      dispatch: (actionId: string, input: Record<string, Json>) => Promise<string | undefined>,
    ) {
      const actionId = selection ? 'mcp.resources.read' : 'mcp.resources.list';
      const input = {
        serverId: source.serverId,
        configDigest: source.configDigest,
        generation: source.generation,
        connectionKey: `skill_${randomUUID()}`,
        ...(selection
          ? {
              catalogueExecutionId: selection.listingId,
              descriptorDigest: selection.skill.version,
              uri: selection.file ?? selection.skill.uri,
            }
          : {}),
      };
      const key = digest([actionId, input]);
      let result: Result | undefined;
      let executionId: string | undefined;
      let unknown: UnconfirmedSkillRead | undefined;
      pending.set(key, async (own, signal) => {
        if (
          own.parentExecutionId !== scope.parentExecutionId ||
          own.sessionId !== scope.sessionId ||
          own.originStoreId !== scope.storeId ||
          own.definitionId !== `builtin.mcp/${actionId}`
        )
          throw new McpAdapterError('mcp_skill_scope_invalid');
        pending.delete(key);
        let attempt: SkillAttempt = {
          attempted: false,
          unconfirmed: false,
          assertFresh: () => source.assertFresh(),
        };
        try {
          await source.assertFresh();
          signal.throwIfAborted();
          let data: Result;
          if (selection) data = await source.reader.read(selection, signal, attempt);
          else {
            const listing = acquire(
              digest([scope.storeId, scope.sessionId, scope.runId, source.identity]),
              source,
              attempt,
            );
            attempt = listing.attempt;
            data = await consume(listing, signal);
          }
          await source.assertFresh();
          signal.throwIfAborted();
          result = data;
          executionId = own.id;
          return {
            outcome: 'succeeded',
            content: JSON.stringify({
              source: 'external_mcp_data',
              serverId: source.serverId,
              operation: selection ? 'skill_read' : 'skills_list',
              digest: digest(data),
              ...(Array.isArray(data) ? { count: data.length } : { verified: data.verified }),
            }),
          };
        } catch (error) {
          if (attempt.unconfirmed) {
            unknown = new UnconfirmedSkillRead(signal.aborted);
            return unknown.result;
          }
          const code = error instanceof McpAdapterError ? error.code : 'mcp_skill_unavailable';
          return {
            outcome: signal.aborted ? 'cancelled' : 'failed',
            content: code,
            details: { code, adapterAttempted: attempt.attempted },
          };
        }
      });
      try {
        const accepted = await dispatch(actionId, input);
        if (!result || !accepted || executionId !== accepted)
          throw new McpAdapterError('mcp_skill_unavailable');
        return { result, executionId: accepted };
      } catch (error) {
        throw unknown ?? error;
      } finally {
        pending.delete(key);
      }
    },
    async execute(id: string, input: Json, own: PublicExecution, signal: AbortSignal) {
      const handle = pending.get(digest([id, input]));
      if (!handle) return;
      try {
        return await handle(own, signal);
      } catch (error) {
        return {
          outcome: signal.aborted ? 'cancelled' : 'failed',
          content: error instanceof McpAdapterError ? error.code : 'mcp_skill_unavailable',
        } as ToolResult;
      }
    },
  };
}
