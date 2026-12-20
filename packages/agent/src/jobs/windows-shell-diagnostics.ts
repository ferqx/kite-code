import type { JobContext } from '../extensions';

const maxSnapshotBytes = 64 * 1024;
const maxRows = 200;
const phases = [
  'gateEntered',
  'policyStarted',
  'policyReturned',
  'reviewStarted',
  'reviewReturned',
  'policyResolved',
  'resourcesReady',
  'authorizationResolved',
  'storeDispatchStarted',
  'dispatchAccepted',
  'adapterEnter',
  'classificationDone',
  'stageReady',
  'sourceVerified',
  'jobCreated',
  'hostAssetsVerified',
  'launchRuntimeVerified',
  'runnerSpawned',
  'runnerReady',
  'goSent',
  'storeRunning',
  'firstOutput',
  'exitFrame',
  'runnerExited',
  'runnerCleanupDone',
] as const;
type Phase = (typeof phases)[number];
type Status = 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
type ShellKind = 'git-bash' | 'powershell';
export interface NativeShellPreparation {
  readonly aclPreparedMs: number | null;
  readonly childStartedMs: number | null;
}

export function parseNativeShellPreparation(
  lines: readonly string[],
): NativeShellPreparation | undefined {
  const prefix = 'kite-windows-runner[preparation]: ';
  const matches = lines.filter((line) => line.startsWith(prefix));
  if (matches.length !== 1) return;
  const found = /^(-|[0-9]{1,12}),(-|[0-9]{1,12})$/u.exec(matches[0]!.slice(prefix.length));
  if (!found) return;
  const aclPreparedMs = found[1] === '-' ? null : Number(found[1]);
  const childStartedMs = found[2] === '-' ? null : Number(found[2]);
  if (childStartedMs !== null && (aclPreparedMs === null || childStartedMs < aclPreparedMs)) return;
  return { aclPreparedMs, childStartedMs };
}

export function createShellDiagnosticBuffer(publish: (bytes: Uint8Array) => void) {
  const rows: { key?: string; line: Buffer }[] = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disabled = false;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (disabled || !size) return;
    try {
      publish(
        Buffer.concat(
          rows.map(({ line }) => line),
          size,
        ),
      );
    } catch {
      // Never let logging change admission, terminal results or cleanup.
      disabled = true;
    }
  };
  return {
    append(row: object, key?: string) {
      if (disabled) return;
      const line = Buffer.from(`${JSON.stringify(row)}\n`);
      if (line.length > 2048) return;
      if (key !== undefined) {
        const previous = rows.findIndex((entry) => entry.key === key);
        if (previous !== -1) size -= rows.splice(previous, 1)[0]!.line.length;
      }
      while (rows.length >= maxRows || size + line.length > maxSnapshotBytes)
        size -= rows.shift()!.line.length;
      rows.push({ key, line });
      size += line.length;
      if (!timer) {
        timer = setTimeout(flush, 2000);
        timer.unref();
      }
    },
    close() {
      if (timer) flush();
      disabled = true;
    },
  };
}

const contexts = new WeakMap<JobContext, WindowsShellDiagnostic>();
let active: ReturnType<typeof createShellDiagnosticBuffer> | undefined;
let sampling: ReturnType<typeof setInterval> | undefined;
const observed = new Set<(rss: number) => void>();

function sampleService() {
  const rss = process.memoryUsage.rss();
  for (const collect of observed) collect(rss);
}

export function enableWindowsShellDiagnosticPublisher(publish: (bytes: Uint8Array) => void) {
  if (active) return () => {};
  const buffer = createShellDiagnosticBuffer(publish);
  active = buffer;
  return () => {
    if (active !== buffer) return;
    active = undefined;
    if (sampling) clearInterval(sampling);
    sampling = undefined;
    observed.clear();
    buffer.close();
  };
}

interface WindowsShellUsage {
  readonly cpuMs: number | null;
  readonly peakCommittedBytes: number | null;
  readonly totalProcesses: number | null;
}

interface WindowsShellDiagnostic {
  mark(phase: Phase): void;
  output(bytes: number): void;
  dropped(bytes: number): void;
  setKind(kind: ShellKind): void;
  setUsage(usage: WindowsShellUsage | undefined): void;
  setNativePreparation(value: NativeShellPreparation | undefined): void;
  finish(status: Status): void;
}

export function beginWindowsShellDiagnostic(id: string): WindowsShellDiagnostic | undefined {
  const buffer = active;
  // The durable Workspace Job id is the only correlation value; no arbitrary strings.
  if (!buffer || !/^[a-z0-9_:.-]{1,128}$/iu.test(id) || observed.size >= 128) return;
  const start = performance.now();
  const hostCpuStarted = process.cpuUsage();
  const durations: Partial<Record<Phase, number>> = {};
  let outputBytes = 0,
    droppedBytes = 0,
    samples = 0,
    peakServiceRssBytes = 0;
  let kind: ShellKind | undefined;
  let usage: WindowsShellUsage | undefined;
  let nativePreparation: NativeShellPreparation | undefined;
  let ended = false;
  let nextAliveLog = start + 5000;
  const snapshot = (status: Status | 'in_progress', now: number) => {
    const hostCpu = process.cpuUsage(hostCpuStarted);
    buffer.append(
      {
        version: 1,
        executionId: id,
        at: Date.now(),
        status,
        kind,
        elapsedMs: Math.round(now - start),
        elapsedAtMs: durations,
        outputBytes,
        droppedBytes,
        service: {
          samples,
          peakRssBytes: peakServiceRssBytes,
          cpuMsAcrossService: Math.round((hostCpu.user + hostCpu.system) / 1000),
        },
        runnerAndJobTree: usage,
        nativePreparation,
      },
      id,
    );
  };
  const collect = (rss: number) => {
    samples++;
    peakServiceRssBytes = Math.max(peakServiceRssBytes, rss);
    const now = performance.now();
    if (!ended && now >= nextAliveLog) {
      nextAliveLog = now + 15000;
      snapshot('in_progress', now);
    }
  };
  observed.add(collect);
  collect(process.memoryUsage.rss());
  if (!sampling) {
    sampling = setInterval(sampleService, 1000);
    sampling.unref();
  }
  return {
    mark(phase) {
      durations[phase] ??= Math.round(performance.now() - start);
    },
    output(bytes) {
      outputBytes = Math.min(Number.MAX_SAFE_INTEGER, outputBytes + bytes);
    },
    dropped(bytes) {
      droppedBytes = Math.min(Number.MAX_SAFE_INTEGER, droppedBytes + bytes);
    },
    setKind(value) {
      kind = value;
    },
    setUsage(value) {
      usage = value;
    },
    setNativePreparation(value) {
      nativePreparation = value;
    },
    finish(status) {
      if (ended) return;
      ended = true;
      observed.delete(collect);
      if (observed.size === 0 && sampling) {
        clearInterval(sampling);
        sampling = undefined;
      }
      if (active !== buffer) return;
      collect(process.memoryUsage.rss());
      snapshot(status, performance.now());
    },
  };
}

export function bindWindowsShellDiagnostic(
  context: JobContext,
  diagnostic: WindowsShellDiagnostic | undefined,
): JobContext {
  if (diagnostic) contexts.set(context, diagnostic);
  return context;
}

export function windowsShellDiagnostic(context: JobContext) {
  return contexts.get(context);
}
