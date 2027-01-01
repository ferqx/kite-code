import { createHash, randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileChangePreviewCounts, isManagedWorkingFilePath } from '@kite-ai/agent/files';
import { inspectWorktreeExecutionRoot } from '@kite-ai/agent/shell';
import {
  type AgentClient,
  ClientError,
  type Execution,
  type Message,
  type OutputFileSummary,
  type Run,
  type Workspace,
} from '@kite-ai/client';
import {
  type DesktopEditor,
  isDesktopEditor,
  type NativeFileChange,
  type NativeFileChangeDetail,
  type NativeFileChangePage,
  type NativeFileChangeScope,
  type NativeFileTargetPage,
} from '../src/file-changes-bridge';
import { editorFileTarget, messageFileTarget } from './editor';
import { canonicalProtectedPath } from './protected-path';
import { turnFileDiff } from './turn-diff';
import { managedWorktreeName } from './workspace-changes/contracts';

type Root = {
  path: string;
  device: string;
  inode: string;
  rootUri: string;
  managed?: true;
  privateCheckout?: string;
  revision?: string;
};
type Entry = {
  public: NativeFileChange;
  scope: NativeFileChangeScope;
  message: Message;
  execution: Pick<Execution, 'id' | 'sessionId' | 'originStoreId' | 'executionRootEpoch'>;
  resultRevision: string;
  source: string;
  root?: Root;
};
type Lease = { readId: string; scope: NativeFileChangeScope; abort: AbortController };
function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function baseline(value: unknown) {
  const item = object(value);
  return item &&
    typeof item.hash === 'string' &&
    /^[a-f0-9]{64}$/.test(item.hash) &&
    Number.isSafeInteger(item.size) &&
    Number(item.size) >= 0 &&
    typeof item.device === 'string' &&
    /^(0|[1-9][0-9]*)$/.test(item.device) &&
    typeof item.inode === 'string' &&
    /^(0|[1-9][0-9]*)$/.test(item.inode)
    ? item
    : undefined;
}
export function nativeFileReceiptFacts(execution: Execution) {
  const result = object(execution.result);
  let content: Record<string, unknown> | undefined;
  try {
    content = object(JSON.parse(String(result?.content)));
  } catch {
    /* Old unreadable result. */
  }
  const path =
    ((['files.read', 'files.write', 'files.edit'].includes(execution.definitionId) &&
      execution.definitionVersion === '2') ||
      (execution.definitionId === 'files.write' && execution.definitionVersion === '3') ||
      (execution.definitionId === 'files.read' &&
        ['3', '4', '5'].includes(execution.definitionVersion))) &&
    baseline(content?.baseline) &&
    typeof content?.path === 'string'
      ? content.path
      : undefined;
  const change = object(object(result?.details)?.fileChange);
  const after = baseline(change?.after),
    expected = baseline(content?.baseline);
  const preview =
    path &&
    change?.version === 1 &&
    change.path === path &&
    ['line_diff', 'file_content'].includes(String(change.format)) &&
    typeof change.text === 'string' &&
    Buffer.byteLength(change.text) <= 65536 &&
    Buffer.from(change.text).toString('utf8') === change.text &&
    typeof change.truncated === 'boolean' &&
    (change.before === null || baseline(change.before)) &&
    after &&
    expected &&
    ['hash', 'size', 'device', 'inode'].every((key) => after[key] === expected[key])
      ? {
          text: change.text as string,
          truncated: change.truncated as boolean,
          format: change.format as 'line_diff' | 'file_content',
        }
      : undefined;
  const output = object(object(result?.details)?.fileOutput);
  const candidate = object(output?.snapshot),
    scope = object(candidate?.scope);
  const snapshot =
    path &&
    output?.path === path &&
    expected &&
    typeof candidate?.id === 'string' &&
    /^[A-Za-z0-9_-]{1,128}$/.test(candidate.id) &&
    candidate.mediaType === 'text/plain' &&
    candidate.size === String(expected.size) &&
    scope?.kind === 'execution' &&
    scope.id === execution.id &&
    Array.isArray(result?.artifactRefs) &&
    result.artifactRefs.some((value) => {
      const ref = object(value),
        source = object(ref?.scope);
      return (
        !!ref &&
        ref.id === candidate.id &&
        ref.mediaType === candidate.mediaType &&
        ref.size === candidate.size &&
        source?.kind === 'execution' &&
        source.id === execution.id
      );
    })
      ? {
          id: candidate.id,
          mediaType: 'text/plain',
          size: String(expected.size),
          hash: String(expected.hash),
          scope: { kind: 'execution' as const, id: execution.id },
          sessionId: execution.sessionId,
          storeId: execution.originStoreId,
        }
      : undefined;
  const original = baseline(change?.before);
  const identity = (b: Record<string, unknown>) =>
    JSON.stringify([b.hash, b.size, b.device, b.inode]);
  const before =
    preview && original
      ? { identity: identity(original), hash: String(original.hash), size: String(original.size) }
      : preview && change?.before === null
        ? null
        : undefined;
  return {
    path,
    ...(path ? { baseline: expected } : {}),
    preview,
    snapshot,
    ...(preview && after ? { before, after: identity(after) } : {}),
  };
}

export function nativeFileOperationMetadata(
  messageId: string,
  changeId: string,
  execution: Execution,
  { path, preview, snapshot } = nativeFileReceiptFacts(execution),
) {
  const operation = execution.definitionId.slice('files.'.length);
  if (!['read', 'write', 'edit'].includes(operation)) return;
  if (!path) return;
  const diffCounts =
    operation === 'edit' && preview ? fileChangePreviewCounts(preview.text) : undefined;
  return {
    changeId,
    messageId,
    path,
    operation: operation as NativeFileChange['operation'],
    preview: preview || snapshot ? 'available' : 'unavailable',
    openable: false,
    ...(preview ? { diff: true } : {}),
    ...(snapshot ? { snapshot: true } : {}),
    ...(diffCounts ? { diffCounts } : {}),
  } satisfies NativeFileChange;
}

function sourceIdentity(execution: Execution, run: Run) {
  return JSON.stringify({
    execution: {
      id: execution.id,
      originStoreId: execution.originStoreId,
      sessionId: execution.sessionId,
      runId: execution.runId,
      kind: execution.kind,
      definitionId: execution.definitionId,
      definitionVersion: execution.definitionVersion,
      executionRootEpoch: execution.executionRootEpoch,
      resultRevision: execution.resultRevision,
      resultDigest: createHash('sha256').update(JSON.stringify(execution.result)).digest('hex'),
    },
    run: {
      id: run.id,
      sessionId: run.sessionId,
      originStoreId: run.originStoreId,
      originCommandId: run.originCommandId,
      conversationTurnId: run.conversationTurnId,
    },
  });
}

/** Decode the same immutable receipt for the parent and child file cards. */
export async function nativeFileReceiptDetail(
  client: Pick<AgentClient, 'readArtifact'>,
  options: {
    facts: ReturnType<typeof nativeFileReceiptFacts>;
    changeId: string;
    storeId: string;
    signal: AbortSignal;
    offset: number;
    view?: 'diff' | 'snapshot';
    verify: (snapshot: boolean) => Promise<void>;
  },
): Promise<NativeFileChangeDetail> {
  const { facts, changeId, storeId, signal, offset, view, verify } = options;
  const detail = { kind: 'fileChanges.detail' as const, changeId };
  const ref = view === 'diff' ? undefined : facts.snapshot;
  if (!ref) {
    await verify(false);
    return { ...detail, ...(view === 'snapshot' ? {} : facts.preview) };
  }
  // The artifact transport materializes the full file before returning a page.
  if (BigInt(ref.size) > 1024n * 1024n)
    return { ...detail, unavailableReason: 'snapshot_too_large' };
  const { content } = await client.readArtifact(
    ref.sessionId,
    { expectedStoreId: storeId, refId: ref.id, scope: ref.scope },
    { signal, expectedReference: ref },
  );
  await verify(true);
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > content.length ||
    (offset < content.length && (content[offset]! & 0xc0) === 0x80)
  )
    throw new ClientError('file_snapshot_offset_invalid');
  let end = Math.min(offset + 65536, content.length);
  while (end < content.length && (content[end]! & 0xc0) === 0x80) end--;
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    content.subarray(offset, end),
  );
  return {
    ...detail,
    snapshot: true,
    text,
    offset,
    nextOffset: end < content.length ? end : null,
    truncated: false,
  };
}

/** Read exact saved Tool receipts. An observed path is never renderer filesystem authority. */
export class NativeFileChanges {
  private readonly entries = new Map<string, Entry>();
  private readonly reads = new Map<string, Lease>();
  private readonly byMessage = new Map<string, string>();
  private readonly client: AgentClient;
  private readonly current: () => NativeFileChangeScope | undefined;
  private readonly message: (id: string) => Message | undefined;
  private readonly workspace: (id: string) => Workspace | undefined;
  private readonly protectedRoots: readonly string[];
  constructor(
    client: AgentClient,
    current: () => NativeFileChangeScope | undefined,
    message: (id: string) => Message | undefined,
    workspace: (id: string) => Workspace | undefined,
    protectedRoots: readonly string[] = [],
  ) {
    this.client = client;
    this.current = current;
    this.message = message;
    this.workspace = workspace;
    this.protectedRoots = protectedRoots;
  }
  private check(lease: Lease) {
    const now = this.current();
    if (
      this.reads.get(lease.readId) !== lease ||
      lease.abort.signal.aborted ||
      !now ||
      Object.keys(lease.scope).some(
        (key) =>
          now[key as keyof NativeFileChangeScope] !==
          lease.scope[key as keyof NativeFileChangeScope],
      )
    )
      throw new ClientError('native_selection_changed');
  }
  private begin(readId: string, scope: NativeFileChangeScope) {
    if (this.reads.has(readId) || this.reads.size >= 64)
      throw new ClientError('file_change_read_busy');
    const lease = { readId, scope: { ...scope }, abort: new AbortController() };
    this.reads.set(readId, lease);
    return lease;
  }
  private async receipt(lease: Lease, message: Message, includeRead = false) {
    this.check(lease);
    if (
      message.role !== 'tool' ||
      message.status !== 'complete' ||
      message.sessionId !== lease.scope.sessionId ||
      message.sourceIds?.length !== 1 ||
      message.contentFormat === 'unsupported'
    )
      return undefined;
    const origin = message.originMessage;
    const runId = origin ? origin.runId : message.runId;
    if (!runId) return undefined;
    const run = await this.client.getRun(runId, { signal: lease.abort.signal });
    this.check(lease);
    if (
      run.id !== runId ||
      run.sessionId !== (origin?.sessionId ?? message.sessionId) ||
      !run.originStoreId ||
      (origin && run.originStoreId !== origin.storeId)
    )
      throw new ClientError('file_change_identity_mismatch');
    const execution = await this.client.getExecution(message.sourceIds[0]!, {
      signal: lease.abort.signal,
    });
    this.check(lease);
    if (
      execution.id !== message.sourceIds[0] ||
      execution.originStoreId !== run.originStoreId ||
      execution.sessionId !== (origin?.sessionId ?? message.sessionId) ||
      execution.runId !== runId
    )
      throw new ClientError('file_change_identity_mismatch');
    const result = object(execution.result);
    return execution.kind === 'tool' &&
      (['files.write', 'files.edit'].includes(execution.definitionId) ||
        (includeRead && execution.definitionId === 'files.read')) &&
      execution.status === 'succeeded' &&
      result?.outcome === 'succeeded' &&
      result.content === message.content
      ? {
          execution,
          source: sourceIdentity(execution, run),
          turnOwner: run.conversationTurnId ?? run.id,
        }
      : undefined;
  }
  private async root(lease: Lease): Promise<Root | undefined> {
    const observed = this.workspace(lease.scope.workspaceId);
    if (!observed) return undefined;
    let actual: Workspace;
    try {
      actual = await this.client.getWorkspace(observed.id, { signal: lease.abort.signal });
    } catch {
      this.check(lease);
      return undefined;
    }
    this.check(lease);
    if (actual.id !== observed.id || actual.rootUri !== observed.rootUri)
      throw new ClientError('workspace_directory_unavailable');
    try {
      const path = fileURLToPath(actual.rootUri);
      if (realpathSync.native(path) !== path) return undefined;
      const stat = statSync(path, { bigint: true });
      return stat.isDirectory()
        ? { path, device: String(stat.dev), inode: String(stat.ino), rootUri: actual.rootUri }
        : undefined;
    } catch {
      return undefined;
    }
  }
  private async receiptRoot(
    lease: Lease,
    project: Root | undefined,
    execution: Entry['execution'],
  ): Promise<Root | undefined> {
    if (!project) return;
    // Legacy records need an exact file identity match at handoff.
    if (execution.executionRootEpoch === undefined) return project;
    try {
      const binding = await this.client.getSessionExecutionRoot(execution.sessionId, {
        storeId: lease.scope.storeId,
        workspaceId: lease.scope.workspaceId,
        executionId: execution.id,
        signal: lease.abort.signal,
      });
      this.check(lease);
      if (binding.epoch !== execution.executionRootEpoch) return;
      const path = fileURLToPath(binding.rootUri);
      if (path === project.path) return { ...project, revision: binding.revision };
      if (realpathSync.native(path) !== path) return;
      const stat = statSync(path, { bigint: true });
      if (!stat.isDirectory()) return;
      const privateData = canonicalProtectedPath(join(homedir(), '.kite-code'));
      const managed = join(privateData, 'worktrees');
      const privateCheckout =
        managedWorktreeName.test(basename(path)) &&
        (dirname(path) === managed ||
          (process.platform === 'win32' && dirname(path) === join(managed, 'new-conversation')));
      if (privateCheckout) inspectWorktreeExecutionRoot(project.path, path);
      return {
        path,
        rootUri: binding.rootUri,
        device: String(stat.dev),
        inode: String(stat.ino),
        revision: binding.revision,
        ...(privateCheckout && { privateCheckout: privateData }),
      };
    } catch {
      this.check(lease);
      return;
    }
  }
  private async managedRoot(lease: Lease, path: string | undefined): Promise<Root | undefined> {
    if (
      !path ||
      !isAbsolute(path) ||
      ![5, 6].some((count) =>
        isManagedWorkingFilePath(path.replaceAll('\\', '/').split('/').slice(-count).join('/')),
      )
    )
      return undefined;
    let found = false;
    for (const [extension, query] of [
      ['builtin.files', 'files.outputs'],
      ['builtin.planning', 'planning.file'],
    ] as const) {
      try {
        const views = await this.client.queryExtension(
          lease.scope.sessionId,
          extension,
          query,
          extension === 'builtin.files' ? { path } : {},
          { signal: lease.abort.signal },
        );
        this.check(lease);
        const payload = views[0]?.payload;
        const entries = Array.isArray(payload) ? payload : [payload];
        if (entries.some((value) => object(value)?.path === path)) {
          found = true;
          break;
        }
      } catch {
        this.check(lease);
      }
    }
    if (!found) return undefined;
    try {
      const parent = dirname(path);
      if (realpathSync.native(parent) !== parent || realpathSync.native(path) !== path)
        return undefined;
      const file = statSync(path, { bigint: true }),
        directory = statSync(parent, { bigint: true });
      if (!file.isFile() || file.nlink !== 1n || !directory.isDirectory()) return undefined;
      return {
        path: parent,
        device: String(directory.dev),
        inode: String(directory.ino),
        rootUri: path,
        managed: true,
      };
    } catch {
      return undefined;
    }
  }
  private async sameWorkspace(lease: Lease, message: Message) {
    if (!message.originMessage) return true;
    try {
      const source = await this.client.getView(message.originMessage.sessionId, {
        signal: lease.abort.signal,
      });
      this.check(lease);
      return (
        source.storeId === lease.scope.storeId &&
        source.session.id === message.originMessage.sessionId &&
        source.session.workspaceId === lease.scope.workspaceId
      );
    } catch {
      this.check(lease);
      return false;
    }
  }
  async list(
    input: {
      readId: string;
      messageIds: string[];
      viewSelection: number;
      historyEpoch: number;
    },
    includeRead = false,
  ): Promise<NativeFileChangePage | NativeFileTargetPage> {
    if (
      input.messageIds.length < 1 ||
      input.messageIds.length > 32 ||
      new Set(input.messageIds).size !== input.messageIds.length
    )
      throw new ClientError('invalid_native_request');
    const scope = this.current();
    if (
      !scope ||
      scope.viewSelection !== input.viewSelection ||
      scope.historyEpoch !== input.historyEpoch
    )
      throw new ClientError('native_selection_changed');
    const lease = this.begin(input.readId, scope);
    try {
      await this.client.verifyConnection({ signal: lease.abort.signal });
      this.check(lease);
      const project = await this.root(lease);
      const entries: NativeFileChange[] = [];
      for (const id of input.messageIds) {
        const message = this.message(id);
        if (!message) throw new ClientError('file_change_message_unavailable');
        const receipt = await this.receipt(lease, message, includeRead);
        if (!receipt) continue;
        const { execution, source } = receipt;
        const facts = nativeFileReceiptFacts(execution),
          changeId = randomUUID();
        const operation = execution.definitionId.slice('files.'.length) as
          | 'read'
          | 'write'
          | 'edit';
        const metadata = nativeFileOperationMetadata(message.id, changeId, execution, facts);
        const managed = await this.managedRoot(lease, facts.path);
        const root =
          managed ??
          (facts.path && (await this.sameWorkspace(lease, message))
            ? await this.receiptRoot(lease, project, execution)
            : undefined);
        const entry: Entry = {
          public: {
            changeId,
            messageId: message.id,
            ...(operation !== 'read' && facts.path
              ? {
                  turnOwner: message.originMessage
                    ? JSON.stringify([
                        'sealed-run',
                        scope.storeId,
                        scope.sessionId,
                        message.originMessage.storeId,
                        message.originMessage.sessionId,
                        message.originMessage.runId,
                      ])
                    : receipt.turnOwner,
                  turnSeq: message.seq,
                }
              : {}),
            ...(facts.path ? { path: facts.path } : {}),
            preview: facts.preview || facts.snapshot ? 'available' : 'unavailable',
            ...(facts.snapshot ? { snapshot: true } : {}),
            ...(facts.preview ? { diff: true } : {}),
            ...(metadata?.diffCounts ? { diffCounts: metadata.diffCounts } : {}),
            // Reading Fork provenance does not bind another physical Workspace.
            openable: !!root && !execution.definitionId.endsWith('_path'),
            operation,
          },
          scope: lease.scope,
          message: structuredClone(message),
          execution: {
            id: execution.id,
            sessionId: execution.sessionId,
            originStoreId: execution.originStoreId,
            executionRootEpoch: execution.executionRootEpoch,
          },
          resultRevision: execution.resultRevision,
          source,
          root,
        };
        const previous = this.byMessage.get(message.id);
        const original = previous ? this.entries.get(previous) : undefined;
        // Two retained UI consumers may read the same immutable receipt. Keep its observation stable.
        if (
          original &&
          original.source === entry.source &&
          original.resultRevision === entry.resultRevision &&
          original.execution.id === entry.execution.id &&
          original.message.content === entry.message.content &&
          original.message.runId === entry.message.runId &&
          JSON.stringify(original.message.originMessage) ===
            JSON.stringify(entry.message.originMessage) &&
          original.public.path === entry.public.path &&
          original.public.preview === entry.public.preview &&
          original.public.openable === entry.public.openable &&
          original.public.operation === entry.public.operation &&
          JSON.stringify(original.scope) === JSON.stringify(entry.scope) &&
          JSON.stringify(original.root) === JSON.stringify(entry.root)
        ) {
          entries.push({ ...original.public });
        } else {
          if (previous) this.entries.delete(previous);
          this.byMessage.set(message.id, changeId);
          this.entries.set(changeId, entry);
          entries.push({ ...entry.public });
        }
      }
      await this.client.verifyConnection({ signal: lease.abort.signal });
      this.check(lease);
      return {
        kind: includeRead ? 'fileTargets.page' : 'fileChanges.page',
        readId: input.readId,
        scope: { ...scope },
        entries,
      };
    } finally {
      this.close(input.readId);
    }
  }
  private entry(changeId: string) {
    const entry = this.entries.get(changeId),
      now = this.current();
    if (
      !entry ||
      !now ||
      Object.keys(entry.scope).some(
        (key) =>
          now[key as keyof NativeFileChangeScope] !==
          entry.scope[key as keyof NativeFileChangeScope],
      )
    )
      throw new ClientError('file_change_observation_unavailable');
    return entry;
  }
  private async original(lease: Lease, entry: Entry) {
    await this.client.verifyConnection({ signal: lease.abort.signal });
    this.check(lease);
    const receipt = await this.receipt(lease, entry.message, true);
    const execution = receipt?.execution;
    if (
      !execution ||
      receipt?.source !== entry.source ||
      execution.id !== entry.execution.id ||
      execution.resultRevision !== entry.resultRevision
    )
      throw new ClientError('file_change_observation_unavailable');
    return nativeFileReceiptFacts(execution);
  }
  async detail(
    changeId: string,
    readId: string,
    offset = 0,
    view?: 'diff' | 'snapshot' | 'turn',
  ): Promise<NativeFileChangeDetail> {
    const entry = this.entry(changeId),
      lease = this.begin(readId, entry.scope);
    try {
      if (view === 'turn') {
        if (!entry.public.turnOwner) throw new ClientError('file_change_observation_unavailable');
        const entries = [...this.entries.values()]
          .filter(
            (item) =>
              item.public.turnOwner === entry.public.turnOwner &&
              item.public.path === entry.public.path &&
              JSON.stringify(item.scope) === JSON.stringify(entry.scope),
          )
          .sort((a, b) => Number(BigInt(a.message.seq) - BigInt(b.message.seq)));
        if (entries.at(-1) !== entry) throw new ClientError('file_change_observation_unavailable');
        const chain = [];
        for (const item of entries) chain.push(await this.original(lease, item));
        const turn = await turnFileDiff(
          this.client,
          lease.scope.storeId,
          lease.abort.signal,
          chain,
        );
        await this.client.verifyConnection({ signal: lease.abort.signal });
        this.check(lease);
        for (const item of entries) this.entry(item.public.changeId);
        return { kind: 'fileChanges.detail', changeId, turn };
      }
      const facts = await this.original(lease, entry);
      return await nativeFileReceiptDetail(this.client, {
        facts,
        changeId,
        offset,
        view,
        storeId: lease.scope.storeId,
        signal: lease.abort.signal,
        verify: async (snapshot) => {
          this.check(lease);
          if (snapshot) await this.original(lease, entry);
          await this.client.verifyConnection({ signal: lease.abort.signal });
          this.check(lease);
        },
      });
    } finally {
      this.close(readId);
    }
  }
  async open(
    changeId: string,
    editor: DesktopEditor,
    perform: (
      editor: DesktopEditor,
      path: string,
      line: undefined,
      check: () => void,
    ) => Promise<void>,
  ) {
    if (!isDesktopEditor(editor)) throw new ClientError('invalid_native_request');
    const entry = this.entry(changeId),
      lease = this.begin(randomUUID(), entry.scope);
    try {
      if (!entry.public.openable || !entry.root || !entry.public.path)
        throw new ClientError('file_editor_target_unavailable');
      const facts = await this.original(lease, entry);
      const root = entry.root.managed
        ? await this.managedRoot(lease, facts.path)
        : await this.receiptRoot(lease, await this.root(lease), entry.execution);
      if (
        !root ||
        root.path !== entry.root.path ||
        root.device !== entry.root.device ||
        root.inode !== entry.root.inode ||
        root.rootUri !== entry.root.rootUri ||
        root.revision !== entry.root.revision ||
        facts.path !== entry.public.path
      )
        throw new ClientError('workspace_directory_unavailable');
      if (!root.managed && !(await this.sameWorkspace(lease, entry.message)))
        throw new ClientError('file_editor_target_unavailable');
      let target: string;
      try {
        target = editorFileTarget(root.path, root.managed ? basename(facts.path!) : facts.path!);
        if (!root.managed && entry.execution.executionRootEpoch === undefined) {
          const file = statSync(target, { bigint: true });
          if (
            String(file.dev) !== facts.baseline?.device ||
            String(file.ino) !== facts.baseline?.inode
          )
            throw new ClientError('file_editor_target_unavailable');
        }
      } catch {
        throw new ClientError('file_editor_target_unavailable');
      }
      if (
        !root.managed &&
        this.protectedRoots.some((protectedRoot) => {
          if (protectedRoot === root.privateCheckout) return false;
          const path = relative(protectedRoot, target);
          return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
        })
      )
        throw new ClientError('file_editor_target_unavailable');
      this.check(lease);
      await perform(editor, target, undefined, () => this.checkOpenTarget(lease, root, target));
    } finally {
      this.close(lease.readId);
    }
  }
  /** A link can select a visible delivery, but never grant filesystem access.
   * Match the decoded Markdown target once, within the observed assistant Run. */
  async replyDelivery(input: {
    messageId: string;
    path: string;
    viewSelection: number;
    historyEpoch: number;
  }) {
    const scope = this.current();
    if (
      !scope ||
      scope.viewSelection !== input.viewSelection ||
      scope.historyEpoch !== input.historyEpoch
    )
      throw new ClientError('native_selection_changed');
    const message = this.message(input.messageId);
    if (
      message?.role !== 'assistant' ||
      !message.runId ||
      message.originMessage ||
      message.sessionId !== scope.sessionId ||
      message.contentFormat === 'unsupported'
    )
      return;
    const { storeId, sessionId } = scope;
    const runId = message.runId;
    const destination =
      process.platform === 'win32' ? input.path.replaceAll('\\', '/') : input.path;
    const targetKey = createHash('sha256')
      .update(JSON.stringify([storeId, sessionId, message.id, destination]))
      .digest('hex');
    const path = destination.replace(/^\.\//, '');
    if (path.split('/').includes('..') || path.startsWith('//')) return;
    const key = createHash('sha256')
      .update(JSON.stringify([storeId, sessionId, path]))
      .digest('hex');
    const lease = this.begin(randomUUID(), scope);
    try {
      const signal = AbortSignal.any([lease.abort.signal, AbortSignal.timeout(5000)]);
      let matched: OutputFileSummary | undefined;
      let beforeKey: string | undefined;
      let revision: string | undefined;
      const cursors = new Set<string>();
      do {
        const page = await this.client.queryOutputFiles(
          { scope: { storeId, sessionId }, runId, beforeKey, limit: 50 },
          { signal, includeStagingKey: true },
        );
        this.check(lease);
        if (revision !== undefined && revision !== page.revision)
          throw new ClientError('output_source_observation_changed');
        revision = page.revision;
        for (const file of page.items) {
          if (
            file.locator.kind !== 'delivery' ||
            (file.replyTargetKeys
              ? !file.replyTargetKeys.includes(targetKey)
              : file.stagingKey !== key && !file.replyKeys?.includes(key))
          )
            continue;
          if (
            matched ||
            file.storeId !== storeId ||
            file.sessionId !== sessionId ||
            file.ownerRunId !== runId ||
            (!file.replyTargetKeys && path.split('/').at(-1) !== file.name)
          )
            throw new ClientError('file_editor_target_unavailable');
          matched = file;
        }
        beforeKey = page.nextCursor;
        if (beforeKey && cursors.has(beforeKey))
          throw new ClientError('output_source_observation_changed');
        if (beforeKey) cursors.add(beforeKey);
      } while (beforeKey);
      if (!matched) return;
      const run = await this.client.getRun(runId, { signal });
      this.check(lease);
      if (run.id !== runId || run.sessionId !== sessionId || run.originStoreId !== storeId)
        throw new ClientError('file_change_message_unavailable');
      return matched;
    } finally {
      this.close(lease.readId);
    }
  }
  /** Resolve a clicked Markdown path under the original message reading scope. */
  async openMessageFile(
    input: {
      messageId: string;
      path: string;
      line?: number;
      editor: DesktopEditor;
      viewSelection: number;
      historyEpoch: number;
    },
    perform: (
      editor: DesktopEditor,
      path: string,
      line: number | undefined,
      check: () => void,
    ) => Promise<void>,
  ) {
    const scope = this.current();
    if (
      !scope ||
      scope.viewSelection !== input.viewSelection ||
      scope.historyEpoch !== input.historyEpoch
    )
      throw new ClientError('native_selection_changed');
    const message = this.message(input.messageId);
    if (
      !message ||
      message.sessionId !== scope.sessionId ||
      message.contentFormat === 'unsupported'
    )
      throw new ClientError('file_change_message_unavailable');
    if (!isDesktopEditor(input.editor)) throw new ClientError('invalid_native_request');
    const lease = this.begin(randomUUID(), scope);
    try {
      await this.client.verifyConnection({ signal: lease.abort.signal });
      this.check(lease);
      const origin = message.originMessage,
        runId = origin ? origin.runId : message.runId;
      if (runId) {
        const run = await this.client.getRun(runId, { signal: lease.abort.signal });
        this.check(lease);
        if (
          run.id !== runId ||
          run.sessionId !== (origin?.sessionId ?? message.sessionId) ||
          !run.originStoreId ||
          (origin && run.originStoreId !== origin.storeId)
        )
          throw new ClientError('file_change_message_unavailable');
      }
      const managed = await this.managedRoot(lease, input.path);
      const root = managed ?? (await this.root(lease));
      if (!root || (!managed && !(await this.sameWorkspace(lease, message))))
        throw new ClientError('file_editor_target_unavailable');
      await this.client.verifyConnection({ signal: lease.abort.signal });
      this.check(lease);
      let target: string;
      try {
        const current = statSync(root.path, { bigint: true });
        if (
          realpathSync.native(root.path) !== root.path ||
          String(current.dev) !== root.device ||
          String(current.ino) !== root.inode
        )
          throw new ClientError('workspace_directory_unavailable');
        target = managed
          ? editorFileTarget(root.path, basename(input.path))
          : messageFileTarget(root.path, input.path);
      } catch (cause) {
        if (cause instanceof ClientError) throw cause;
        throw new ClientError('file_editor_target_unavailable');
      }
      if (
        !managed &&
        this.protectedRoots.some((root) => {
          const path = relative(root, target);
          return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
        })
      )
        throw new ClientError('file_editor_target_unavailable');
      this.check(lease);
      await perform(input.editor, target, input.line, () =>
        this.checkOpenTarget(lease, root, target),
      );
    } finally {
      this.close(lease.readId);
    }
  }
  private checkOpenTarget(lease: Lease, root: Root, target: string) {
    this.check(lease);
    try {
      const current = statSync(root.path, { bigint: true });
      if (
        realpathSync.native(root.path) !== root.path ||
        String(current.dev) !== root.device ||
        String(current.ino) !== root.inode ||
        realpathSync.native(target) !== target ||
        !statSync(target).isFile()
      )
        throw Error('file_editor_target_unavailable');
    } catch {
      throw new ClientError('file_editor_target_unavailable');
    }
  }
  close(readId: string) {
    const lease = this.reads.get(readId);
    if (lease) {
      this.reads.delete(readId);
      lease.abort.abort();
    }
  }
  release() {
    for (const id of this.reads.keys()) this.close(id);
    this.entries.clear();
    this.byMessage.clear();
  }
}
