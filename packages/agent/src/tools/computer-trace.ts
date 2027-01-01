import type { ArtifactRef, Json, ToolContext, ToolResult } from '../extensions';
import {
  computerScriptMethods,
  macComputerScriptMethods,
} from './browser/executor/computer-methods';

const source = 'kite.computer.execute';
const maximum = 32;
const mediaType = 'application/json';
const deliveries = new Set([
  'not_delivered',
  'delivered_verified',
  'delivered_unverified',
  'delivery_uncertain',
  'sent_unverified',
]);
type Event = {
  sequence: number;
  action: string;
  outcome: 'succeeded' | 'failed' | 'cancelled';
  delivery?: string;
};
type TraceContext = Pick<ToolContext, 'executionId' | 'sessionId' | 'signal' | 'artifacts'>;

function deliveryOf(value: Json) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const delivery = value.delivery;
  return typeof delivery === 'string' && deliveries.has(delivery) ? delivery : undefined;
}

// One instance per isolated script. This is the Kite host's call history,
// not agent-desktop telemetry. Never keep request bodies or native results.
export class ComputerTrace {
  private readonly events: Event[] = [];
  private readonly methods: Set<string>;
  private readonly executionId: string;
  private readonly sessionId: string;
  private busy = false;
  private exported = false;
  private artifact?: ArtifactRef;
  private readonly context: TraceContext;
  constructor(context: TraceContext, platform: 'win32' | 'darwin') {
    this.context = context;
    this.executionId = context.executionId;
    this.sessionId = context.sessionId;
    this.methods = new Set(platform === 'win32' ? computerScriptMethods : macComputerScriptMethods);
    this.methods.delete('traceShow');
    this.methods.delete('traceExport');
  }

  private current() {
    this.context.signal.throwIfAborted();
    if (
      !this.executionId ||
      !this.sessionId ||
      this.executionId !== this.context.executionId ||
      this.sessionId !== this.context.sessionId
    )
      throw Error('computer_trace_scope_changed');
  }
  get remaining() {
    return maximum - this.events.length;
  }

  // One trace entry per isolated, read-only window. Do not allow guest
  // concurrency or let a rejected lookup abandon another native read.
  async snapshots(ids: string[], read: (id: string) => Promise<string[]>) {
    this.current();
    if (this.busy || ids.length > this.remaining) throw Error('computer_action_limit');
    this.busy = true;
    try {
      const wave = await Promise.allSettled(ids.map(read));
      for (const result of wave)
        this.events.push({
          sequence: this.events.length + 1,
          action: 'snapshot',
          outcome:
            result.status === 'fulfilled'
              ? 'succeeded'
              : this.context.signal.aborted
                ? 'cancelled'
                : 'failed',
        });
      this.current();
      return wave.map((result) => {
        if (result.status === 'rejected') throw result.reason;
        return result.value;
      });
    } finally {
      this.busy = false;
    }
  }

  private select(args: Json) {
    if (
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args) ||
      Object.keys(args).some((key) => key !== 'action' && key !== 'limit')
    )
      throw Error('invalid_computer_arguments');
    const { action, limit = maximum } = args;
    if (
      (action !== undefined && (typeof action !== 'string' || !this.methods.has(action))) ||
      typeof limit !== 'number' ||
      !Number.isInteger(limit) ||
      limit < 0 ||
      limit > maximum
    )
      throw Error('invalid_computer_arguments');
    const matches = this.events.filter((event) => action === undefined || event.action === action);
    const events = matches.slice(-(limit || maximum)).map((event) => ({ ...event }));
    return {
      source,
      totalEvents: this.events.length,
      matchedEvents: matches.length,
      truncated: events.length < matches.length,
      events,
    };
  }

  async run(
    method: string,
    args: Json,
    dispatch: () => Promise<Json>,
    authorize: () => Promise<void>,
  ): Promise<Json> {
    if (this.busy) throw Error('computer_action_stopped');
    this.busy = true;
    try {
      if (method === 'traceShow' || method === 'traceExport') {
        this.current();
        const report = this.select(args);
        await authorize();
        this.current();
        if (method === 'traceShow') return report;
        if (this.exported) throw Error('computer_trace_already_exported');
        const writer = this.context.artifacts;
        if (!writer) throw Error('computer_trace_unavailable');
        // Never retry a publication whose receipt could have been lost.
        this.exported = true;
        const content = Buffer.from(JSON.stringify(report), 'utf8');
        const bytes = String(content.length);
        let artifact: ArtifactRef;
        try {
          const ref = await writer.publish({
            key: 'computer-trace',
            mediaType,
            content: Uint8Array.from(content),
          });
          this.current();
          if (
            !ref ||
            typeof ref.id !== 'string' ||
            !ref.id ||
            ref.mediaType !== mediaType ||
            ref.size !== bytes ||
            ref.scope?.kind !== 'execution' ||
            ref.scope.id !== this.executionId
          )
            throw Error();
          artifact = {
            id: ref.id,
            scope: { kind: 'execution', id: this.executionId },
            size: bytes,
            mediaType,
          };
          const read = await writer.read(structuredClone(artifact));
          if (!(read instanceof Uint8Array) || !content.equals(read)) throw Error();
        } catch {
          this.current();
          throw Error('computer_trace_export_failed');
        }
        await authorize();
        this.current();
        this.artifact = artifact;
        return {
          source,
          exported: true,
          mediaType,
          bytes,
          totalEvents: report.totalEvents,
          matchedEvents: report.matchedEvents,
          truncated: report.truncated,
        };
      }
      if (!this.methods.has(method)) throw Error('invalid_computer_action');
      if (this.events.length >= maximum) throw Error('computer_action_limit');
      const sequence = this.events.length + 1;
      try {
        const result = await dispatch();
        const delivery = deliveryOf(result);
        this.events.push({
          sequence,
          action: method,
          outcome: 'succeeded',
          ...(delivery ? { delivery } : {}),
        });
        return result;
      } catch (error) {
        this.events.push({
          sequence,
          action: method,
          outcome: this.context.signal.aborted ? 'cancelled' : 'failed',
        });
        throw error;
      }
    } finally {
      this.busy = false;
    }
  }

  attach(result: ToolResult): ToolResult {
    const artifact = this.artifact;
    if (
      !artifact ||
      result.outcome !== 'succeeded' ||
      this.context.signal.aborted ||
      this.executionId !== this.context.executionId ||
      this.sessionId !== this.context.sessionId
    )
      return result;
    const details = result.details;
    return {
      ...result,
      artifactRefs: [...(result.artifactRefs ?? []), structuredClone(artifact)],
      details: {
        ...(details && typeof details === 'object' && !Array.isArray(details) ? details : {}),
        computerTrace: {
          artifactId: artifact.id,
          name: 'computer-trace.json',
          bytes: artifact.size,
        },
      },
    };
  }
}
