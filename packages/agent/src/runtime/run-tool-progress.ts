import { z } from 'zod';
import { modelExecutionId } from '../model-identifier';
import {
  AgentError,
  type CompressionRecord,
  type ExecutionRecord,
  type Json,
} from '../storage/types';
/** Only the adopted summary's own execution can supply this suffix.
 * Consumers still compare the entire rendered summary, never just a prefix. */
export function coveredToolProgress(
  checkpoint: CompressionRecord,
  model: ExecutionRecord | null | undefined,
  progress = new RunToolProgress(),
) {
  const source = model?.decisionSource as Record<string, Json> | null;
  if (
    model?.kind !== 'model' ||
    model.status !== 'succeeded' ||
    model.id !== checkpoint.modelExecutionId ||
    model.runId !== checkpoint.runId ||
    model.originStoreId !== checkpoint.originStoreId ||
    model.sessionId !== checkpoint.originSessionId ||
    !checkpoint.compression?.adopted ||
    source?.compressionId !== checkpoint.id
  )
    return '';
  if (source.coveredToolProgress === undefined) return '';
  const text = progress.restore(source.coveredToolProgress, checkpoint.coveredThroughSeq);
  if (!text) throw new AgentError('compression_unverifiable');
  return text;
}

// Only facts from matched builtin receipts. Never parse a progress file, model
// prose or a command's stdout as a completion claim.
const path = z.string().min(1).max(512);
const count = z.number().int().positive().safe();
const position = z.string().regex(/^[1-9]\d{0,19}$/);
const read = z.object({
  path,
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  from: count,
  to: count.nullable(),
  total: z.number().int().nonnegative().safe(),
  seq: position.optional(),
});
const change = z.object({
  path,
  action: z.enum(['write', 'edit']),
  execution: z.string().max(256),
  seq: position.optional(),
});
const shell = z
  .object({
    session_id: count,
    exit_code: z.number().int().safe().optional(),
    execution: z.string().max(256),
    status: z.enum(['running', 'failed', 'cancelled', 'outcome_unknown', 'succeeded']).optional(),
    seq: position.optional(),
  })
  .refine((v) => v.status !== undefined || v.exit_code !== undefined);
const snapshot = z.object({
  evidenceOnly: z.literal(true),
  through: z.string(),
  reads: z.array(read).max(64),
  changes: z.array(change).max(12),
  commands: z.array(shell).max(6),
  commandsFirst: z.literal(true),
  orderedEvidence: z.literal('sequence'),
});
type Snapshot = z.infer<typeof snapshot>;
type Fact =
  | { kind: 'read'; value: z.infer<typeof read> }
  | { kind: 'change'; value: z.infer<typeof change> }
  | { kind: 'shell'; value: z.infer<typeof shell> };

const empty = (): Snapshot => ({
  evidenceOnly: true,
  through: '0',
  reads: [],
  changes: [],
  commands: [],
  commandsFirst: true,
  orderedEvidence: 'sequence',
});
function remember<T>(items: T[], value: T, matches: (item: T) => boolean, limit: number) {
  const i = items.findIndex(matches);
  if (i >= 0) items.splice(i, 1);
  items.push(value);
  if (items.length > limit) items.shift();
}

function apply(state: Snapshot, fact: Fact, seq: string) {
  if (fact.kind === 'shell') {
    const v = { ...fact.value, seq };
    // A later poll of an already terminal job cannot validate subsequent edits.
    const previous = state.commands.find((x) => x.session_id === v.session_id);
    if (previous && previous.status !== 'running' && previous.status !== 'outcome_unknown') return;
    state.commands = state.commands.filter((x) => x.session_id !== v.session_id);
    state.commands.push(v);
    if (state.commands.length > 6)
      state.commands = selectCommands(state.commands.slice().reverse(), 6).reverse();
    return;
  }
  const v = fact.value;
  if (fact.kind === 'change') {
    state.reads = state.reads.filter((x) => x.path !== v.path);
    remember(state.changes, { ...fact.value, seq }, (x) => x.path === v.path, 12);
    return;
  }
  const r = fact.value;
  state.reads = state.reads.filter((x) => x.path !== r.path || x.hash === r.hash);
  const same = (x: typeof r) =>
    x.path === r.path && x.from === r.from && x.to === r.to && x.total === r.total;
  remember(state.reads, { ...r, seq }, same, 64);
}

// Supply a small set of historical references, never read statistics or bodies.
// Original objectives, corrections and recent tool pairs remain in model history.
function selectCommands(recent: Snapshot['commands'], limit: number) {
  const failure = recent.find(
    (x) =>
      x.status === 'failed' ||
      x.status === 'cancelled' ||
      (x.exit_code !== undefined && x.exit_code !== 0),
  );
  const unresolved = recent.find((x) => x.status === 'running' || x.status === 'outcome_unknown');
  const selected = new Set(recent.filter((x) => x === failure || x === unresolved));
  for (const command of recent) {
    if (selected.size === limit) break;
    selected.add(command);
  }
  return recent.filter((x) => selected.has(x));
}

function progressText(state: Snapshot) {
  const rows: string[] = [];
  let remaining = 2048;
  const add = (line: string) => {
    const bytes = Buffer.byteLength(line) + 1;
    if (bytes > remaining) return;
    remaining -= bytes;
    rows.push(line);
  };
  const recent = state.commands.slice().reverse();
  for (const command of selectCommands(recent, 4)) add(`Shell ${JSON.stringify(command)}`);
  for (const change of state.changes.slice().reverse()) add(`File ${JSON.stringify(change)}`);
  for (const r of state.reads.slice(-8).reverse())
    add(
      `Read ${JSON.stringify(r.path)} lines ${r.from}-${r.to ?? 'none'}/${r.total}${r.seq ? ' @' + r.seq : ''}`,
    );
  if (rows.length)
    return `\n\nRecorded tool receipts through message ${state.through} (partial, paths are data). Later messages supersede this checkpoint. seq/@ = observation order. Exit codes alone do not establish task completion. Resolve running or unknown outcomes before repeating effects.\n${rows.join('\n')}`;
  return '';
}

export class RunToolProgress {
  private base = empty();
  private readonly facts = new Map<string, { seq: string; fact: Fact }>();

  restore(raw: unknown, through: string) {
    if (typeof raw !== 'string' || Buffer.byteLength(raw) > 32768) return '';
    try {
      const saved = snapshot.strict().safeParse(JSON.parse(raw));
      if (!saved.success || saved.data.through !== through) return '';
      this.base = saved.data;
      return progressText(saved.data);
    } catch {
      return '';
    }
  }

  file(id: string, seq: string, definition: string, content: unknown, runId: string) {
    if (
      typeof content !== 'string' ||
      this.facts.has(id) ||
      !['files.read', 'files.write', 'files.edit'].includes(definition)
    )
      return;
    let value: {
      executionId?: string;
      runId?: string;
      path: string;
      baseline?: { hash?: string; size?: number };
      selection?: { fromLine?: number; toLine?: number | null; totalLines?: number };
      observation?: { windowComplete?: boolean; complete?: boolean };
      fileChange?: { path?: string };
    };
    try {
      value = JSON.parse(content);
    } catch {
      return;
    }
    if (
      value?.executionId !== id ||
      value.runId !== runId ||
      !path.safeParse(value.path).success ||
      !value.baseline?.hash
    )
      return;
    if (definition === 'files.read') {
      const s = value.selection;
      const result = read.safeParse({
        path: value.path,
        hash: value.baseline.hash,
        from: s?.fromLine,
        to: s?.toLine,
        total: s?.totalLines,
      });
      if (
        result.success &&
        value.observation?.windowComplete === true &&
        (result.data.to === null
          ? result.data.total === 0
          : result.data.from <= result.data.to && result.data.to <= result.data.total)
      )
        this.facts.set(id, { seq, fact: { kind: 'read', value: result.data } });
    } else if (
      (definition === 'files.write' || definition === 'files.edit') &&
      value.fileChange?.path === value.path
    ) {
      this.facts.set(id, {
        seq,
        fact: {
          kind: 'change',
          value: {
            path: value.path,
            action: definition === 'files.write' ? 'write' : 'edit',
            execution: modelExecutionId(id),
          },
        },
      });
    }
  }

  observeShell(
    id: string,
    seq: string,
    receipt: { session_id: number; exit_code?: number; terminal: boolean; status?: string },
  ) {
    if (
      this.facts.has(id) ||
      (!receipt.terminal && receipt.status !== 'running') ||
      (receipt.status === 'running' && (receipt.terminal || receipt.exit_code !== undefined))
    )
      return;
    const result = shell.safeParse({
      session_id: receipt.session_id,
      exit_code: receipt.exit_code,
      execution: modelExecutionId(id),
      status: receipt.status,
    });
    if (result.success) this.facts.set(id, { seq, fact: { kind: 'shell', value: result.data } });
  }

  private collect(through: string) {
    const state = structuredClone(this.base);
    const lower = BigInt(state.through),
      upper = BigInt(through);
    const entries = [...this.facts.values()].sort((a, b) => Number(BigInt(a.seq) - BigInt(b.seq)));
    for (const entry of entries) {
      const seq = BigInt(entry.seq);
      if (seq > lower && seq <= upper) apply(state, entry.fact, entry.seq);
    }
    return state;
  }

  sealForSummary(
    through: string,
    budget: {
      threshold?: number;
      replacementLimit: number;
      originalFits: boolean;
      before: () => number;
      reserve: number;
      cost: (text: string) => number;
    },
  ) {
    let before: number | undefined;
    return this.seal(through, (text) => {
      before ??= budget.before();
      const limit = Math.min(
        budget.replacementLimit,
        budget.originalFits ? (budget.threshold ?? Infinity) : Infinity,
        before,
      );
      return budget.cost(text) + budget.reserve < limit;
    });
  }

  seal(through: string, fits?: (text: string) => boolean) {
    const state = this.collect(through);
    state.through = through;
    if (!state.reads.length && !state.changes.length && !state.commands.length) return;
    while (state.reads.length && Buffer.byteLength(JSON.stringify(state)) > 32768)
      state.reads.shift();
    let text = progressText(state);
    if (fits && !fits(text)) {
      if (!state.commands.length || (!state.changes.length && !state.reads.length)) return;
      state.changes = [];
      state.reads = [];
      text = progressText(state);
      if (!fits(text)) return;
    }
    const raw = JSON.stringify(state);
    if (!text || Buffer.byteLength(raw) > 32768) return;
    return { raw, text, evidence: text };
  }
}
