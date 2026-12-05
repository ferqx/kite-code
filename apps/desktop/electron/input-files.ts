import { createHash, type Hash } from 'node:crypto';
import {
  type AgentClient,
  ClientError,
  type InputFileReference,
  type OutputFileTarget,
} from '@kite-ai/client';

type Draft = {
  id: string;
  name: string;
  mediaType: string;
  size: number;
  received: number;
  digest: Hash;
  hash?: string;
  chunks: Uint8Array[];
  publications: Map<string, Promise<InputFileReference>>;
  inFlight: number;
  released: boolean;
};

export function worktreeAttachmentId(commandId: string, draftId: string) {
  return createHash('sha256')
    .update(JSON.stringify([commandId, draftId]))
    .digest('hex');
}

export function inputFileImportId(storeId: string, sessionId: string, draftId: string) {
  return createHash('sha256')
    .update(JSON.stringify([storeId, sessionId, draftId]))
    .digest('hex');
}

/** Window-owned byte preparation before a Session exists. Bounded chunks never become a
 * Base64 document or a renderer-selected filesystem read; published originals live in Artifact. */
export class NativeInputFiles {
  private readonly outputs = new Map<
    string,
    {
      target: OutputFileTarget;
      name: string;
      publications: Map<string, Promise<InputFileReference>>;
      local?: {
        identity: string;
        publish(
          client: AgentClient,
          storeId: string,
          sessionId: string,
          importId: string,
        ): Promise<InputFileReference>;
      };
    }
  >();
  fromOutput(
    id: string,
    target: OutputFileTarget,
    name: string,
    local?: {
      identity: string;
      publish(
        client: AgentClient,
        storeId: string,
        sessionId: string,
        importId: string,
      ): Promise<InputFileReference>;
    },
  ) {
    if (this.closed || this.drafts.has(id)) throw new ClientError('native_file_invalid');
    const existing = this.outputs.get(id);
    if (existing) {
      if (
        JSON.stringify(existing.target) !== JSON.stringify(target) ||
        existing.local?.identity !== local?.identity
      )
        throw new ClientError('native_file_invalid');
      return;
    }
    if (this.outputs.size + this.drafts.size >= 128)
      throw new ClientError('native_file_budget_unavailable');
    this.outputs.set(id, { target: structuredClone(target), name, publications: new Map(), local });
  }
  private readonly drafts = new Map<string, Draft>();
  private readonly pending = new Set<Promise<InputFileReference>>();
  private readonly owned = new Set<Draft>();
  private reserved = 0;
  private closed = false;
  begin(input: { id: string; name: string; mediaType: string; size: number }) {
    if (
      this.closed ||
      this.outputs.has(input.id) ||
      this.owned.size >= 128 ||
      [...this.owned].some((draft) => draft.id === input.id) ||
      !Number.isSafeInteger(input.size) ||
      input.size < 0 ||
      input.size > 256 * 1024 * 1024 ||
      this.reserved + input.size > 256 * 1024 * 1024
    )
      throw new ClientError('native_file_budget_unavailable');
    this.reserved += input.size;
    const draft: Draft = {
      ...input,
      received: 0,
      digest: createHash('sha256'),
      chunks: [],
      publications: new Map(),
      inFlight: 0,
      released: false,
    };
    this.drafts.set(input.id, draft);
    this.owned.add(draft);
  }
  append(id: string, offset: number, data: Uint8Array) {
    const draft = this.drafts.get(id);
    if (
      this.closed ||
      !draft ||
      draft.hash ||
      draft.received !== offset ||
      !(data instanceof Uint8Array) ||
      !data.byteLength ||
      data.byteLength > 65536 ||
      draft.received + data.byteLength > draft.size
    )
      throw new ClientError('native_file_chunk_invalid');
    const bytes = Uint8Array.from(data);
    draft.digest.update(bytes);
    draft.chunks.push(bytes);
    draft.received += bytes.byteLength;
  }
  finish(id: string) {
    const draft = this.drafts.get(id);
    if (this.closed || !draft || draft.received !== draft.size)
      throw new ClientError('native_file_incomplete');
    draft.hash ??= draft.digest.digest('hex');
  }
  snapshot(id: string) {
    const draft = this.drafts.get(id);
    if (!draft?.hash) throw new ClientError('native_file_missing');
    return {
      id,
      kind: 'file' as const,
      name: draft.name,
      mediaType: draft.mediaType,
      size: draft.size,
      hash: draft.hash,
      state: 'ready' as const,
      chunks: draft.chunks,
    };
  }
  restore(
    item: { id: string; name: string; mediaType: string; size: number; hash: string },
    chunks: readonly Uint8Array[],
  ) {
    const existing = this.drafts.get(item.id);
    if (existing) {
      if (
        !existing.hash ||
        existing.hash !== item.hash ||
        existing.size !== item.size ||
        existing.name !== item.name ||
        existing.mediaType !== item.mediaType
      )
        throw new ClientError('native_file_invalid');
      return;
    }
    this.begin({ id: item.id, name: item.name, mediaType: item.mediaType, size: item.size });
    try {
      let offset = 0;
      for (const chunk of chunks) {
        this.append(item.id, offset, chunk);
        offset += chunk.byteLength;
      }
      this.finish(item.id);
      if (this.drafts.get(item.id)?.hash !== item.hash)
        throw new ClientError('native_file_invalid');
    } catch (error) {
      this.release(item.id);
      throw error;
    }
  }
  async publish(
    client: AgentClient,
    storeId: string,
    sessionId: string,
    ids: readonly string[],
    verifyOutput?: (target: OutputFileTarget) => Promise<unknown>,
  ) {
    if (this.closed || ids.length > 128 || new Set(ids).size !== ids.length)
      throw new ClientError('native_file_invalid');
    const result: InputFileReference[] = [];
    for (const id of ids) {
      const output = this.outputs.get(id);
      if (output) {
        await verifyOutput?.(output.target);
        if (this.closed || this.outputs.get(id) !== output)
          throw new ClientError('native_file_missing');
        const key = JSON.stringify([storeId, sessionId]);
        let pending = output.publications.get(key);
        if (!pending) {
          const importId = inputFileImportId(storeId, sessionId, id);
          pending = output.local
            ? output.local.publish(client, storeId, sessionId, importId)
            : client.prepareInputFromOutput({
                expectedStoreId: storeId,
                targetSessionId: sessionId,
                importId,
                preparationId: id,
                source: output.target,
              });
          output.publications.set(key, pending);
          this.pending.add(pending);
          void pending.then(
            () => this.pending.delete(pending!),
            () => {
              this.pending.delete(pending!);
              output.publications.delete(key);
            },
          );
        }
        const reference = await pending;
        await verifyOutput?.(output.target);
        if (this.closed || this.outputs.get(id) !== output)
          throw new ClientError('native_file_missing');
        result.push(reference);
        continue;
      }
      const draft = this.drafts.get(id);
      if (!draft?.hash) throw new ClientError('native_file_missing');
      const key = JSON.stringify([storeId, sessionId]);
      let pending = draft.publications.get(key);
      if (!pending) {
        draft.inFlight++;
        // Hold the original chunk set through ACK/unknown resolution even if the UI releases its draft.
        const chunks = draft.chunks;
        const importId = inputFileImportId(storeId, sessionId, id);
        pending = (async () => {
          // Query the same original identity before retrying an upload whose ACK may be lost.
          try {
            const existing = await client.getInputFileImport(sessionId, importId);
            if (
              existing.originStoreId !== storeId ||
              existing.sessionId !== sessionId ||
              existing.state === 'released' ||
              existing.name !== draft.name ||
              existing.reference.hash !== draft.hash ||
              existing.reference.size !== String(draft.size) ||
              existing.reference.mediaType !== draft.mediaType
            )
              throw new ClientError('input_file_import_conflict');
            return { name: existing.name, uri: existing.uri, reference: existing.reference };
          } catch (error) {
            if (!(error instanceof ClientError) || error.code !== 'input_file_not_found')
              throw error;
          }
          let offset = 0;
          return client.uploadInputFile(
            sessionId,
            {
              expectedStoreId: storeId,
              id: importId,
              name: draft.name,
              mediaType: draft.mediaType,
              size: String(draft.size),
              hash: draft.hash!,
            },
            new ReadableStream<Uint8Array>({
              pull(controller) {
                const chunk = chunks[offset++];
                if (chunk) controller.enqueue(chunk);
                else controller.close();
              },
            }),
          );
        })();
        draft.publications.set(key, pending);
        this.pending.add(pending);
        void pending.then(
          () => {
            this.pending.delete(pending!);
            this.settled(draft);
          },
          () => {
            this.pending.delete(pending!);
            draft.publications.delete(key);
            this.settled(draft);
          },
        );
      }
      result.push(await pending);
    }
    return result;
  }
  release(id: string) {
    this.outputs.delete(id);
    const draft = this.drafts.get(id);
    if (!draft) return;
    this.drafts.delete(id);
    draft.released = true;
    this.collect(draft);
  }
  private settled(draft: Draft) {
    draft.inFlight--;
    this.collect(draft);
  }
  private collect(draft: Draft) {
    if (!draft.released || draft.inFlight || !this.owned.delete(draft)) return;
    this.reserved -= draft.size;
    draft.chunks = [];
    draft.publications.clear();
  }
  reset() {
    this.outputs.clear();
    for (const id of this.drafts.keys()) this.release(id);
  }
  async close() {
    this.closed = true;
    this.reset();
    await Promise.allSettled([...this.pending]);
  }
}
