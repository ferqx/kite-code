import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deliveryPath, documentOrigin } from '../../src/configuration/document-origin';
import {
  prepareSessionDocument,
  sessionDocumentRequest,
} from '../../src/configuration/session-documents';

const prefix = '"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" ';
const id = 'a'.repeat(64);
const checkout = `${prefix}checkout --input ${id}`;
test('history and checkout require a standalone command with an exact selector', () => {
  expect(sessionDocumentRequest(checkout)).toEqual({ kind: 'checkout', id });
  expect(
    sessionDocumentRequest(
      '& $env:KITE_DOCUMENTS_BUN --no-install $env:KITE_DOCUMENTS_HELPER history --input latest',
    ),
  ).toEqual({ kind: 'history', id: 'latest' });
  for (const command of [
    `${checkout}; echo altered`,
    `echo ${checkout}`,
    `${checkout} --out name`,
    `${prefix}checkout --input latest`,
    `${prefix}history --input ../file`,
  ])
    expect(sessionDocumentRequest(command)).toBeUndefined();
});

test('delivery versions are bound to the session and original hash before exposure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-documents-'));
  const scope = {
    subjectId: 'user',
    expectedStoreId: 'store',
    workspace: root,
    protectedPaths: [],
    bases: new Map(),
  };
  const context = { sessionId: 'current', executionId: 'job', signal: AbortSignal.timeout(5000) };
  const content = Buffer.from('original');
  const hash = createHash('sha256').update(content).digest('hex');
  const entry = {
    sessionId: 'current',
    storeId: 'store',
    locator: { kind: 'delivery', key: 'k' },
    fileId: id,
    name: 'report.xlsx',
    contentHash: hash,
    size: '8',
  };
  let sessionId = 'other',
    reads = 0;
  const runtime = {
    async queryOutputFiles() {
      return { items: [{ ...entry, sessionId }] };
    },
    async resolveOutputFile() {
      reads++;
      return {
        fileId: id,
        reference: {
          sessionId,
          storeId: 'store',
          subjectId: 'user',
          hash,
          size: '8',
          scope: { kind: 'session', id: sessionId },
        },
      };
    },
    async readArtifactStream() {
      return { content: [Buffer.from('tampered')] };
    },
  } as unknown as Parameters<typeof prepareSessionDocument>[0];
  try {
    await expect(
      prepareSessionDocument(
        runtime,
        context,
        scope,
        root,
        sessionDocumentRequest(checkout + ' --mode archived')!,
      ),
    ).rejects.toThrow('session_document_not_found');
    expect(reads).toBe(0);
    sessionId = 'current';
    await expect(
      prepareSessionDocument(
        runtime,
        context,
        scope,
        root,
        sessionDocumentRequest(checkout + ' --mode archived')!,
      ),
    ).rejects.toThrow('session_document_mismatch');
    expect(await readdir(root)).not.toContain('session-document.json');
    await prepareSessionDocument(
      runtime,
      context,
      scope,
      root,
      sessionDocumentRequest(`${prefix}history --input latest`)!,
    );
    expect(
      JSON.parse(await readFile(join(root, 'session-document.json'), 'utf8')).items[0].fileId,
    ).toBe(id);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('latest binds the original job and parent run, reads saved edits and only falls back on absence', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'document-origin-')));
  const scope = {
    subjectId: 'user',
    expectedStoreId: 'store',
    workspace: root,
    protectedPaths: [],
    bases: new Map(),
  };
  const context = { sessionId: 'current', executionId: 'job', signal: AbortSignal.timeout(10000) };
  const name = 'report.xlsx',
    source = join(root, name);
  const hash = createHash('sha256').update('original').digest('hex');
  const entry = {
    sessionId: 'current',
    storeId: 'store',
    locator: { kind: 'delivery' },
    fileId: id,
    name,
    relativePath: name,
    contentHash: hash,
    size: '8',
    sourceRunId: 'run',
    sourceExecutionId: 'child',
  };
  const command = `${prefix}publish --input 'draft.xlsx' --out 'report.xlsx'`;
  const proof = await documentOrigin(command, root);
  let origin = proof,
    reads = 0;
  const runtime = {
    async getExecution(key: string) {
      const shared = { sessionId: 'current', originStoreId: 'store', status: 'succeeded' };
      return key === 'child'
        ? {
            ...shared,
            definitionId: 'shell.command',
            parentExecutionId: 'parent',
            reference: { documentOrigin: origin },
          }
        : { ...shared, definitionId: 'shell.execute', runId: 'run', input: { command } };
    },
    async getRun() {
      return { sessionId: 'current', configuration: { snapshot: { shell: { cwd: root } } } };
    },
    async queryOutputFiles() {
      return { items: [entry] };
    },
    async resolveOutputFile() {
      return {
        ...entry,
        reference: { ...entry, hash, subjectId: 'user', scope: { kind: 'session', id: 'current' } },
      };
    },
    async readArtifactStream() {
      reads++;
      return { content: [Buffer.from('original')] };
    },
  } as unknown as Parameters<typeof prepareSessionDocument>[0];
  async function take(mode = '') {
    const temp = await mkdtemp(join(root, 'job-'));
    await prepareSessionDocument(
      runtime,
      context,
      scope,
      temp,
      sessionDocumentRequest(checkout + mode)!,
    );
    return {
      info: JSON.parse(await readFile(join(temp, 'session-document.json'), 'utf8')),
      bytes: await readFile(join(temp, 'session-document.bin'), 'utf8'),
    };
  }
  try {
    expect(deliveryPath(command + '; echo unsafe', root)).toBeUndefined();
    expect(deliveryPath(prefix + 'stage --input ../outside.xlsx', root)).toBeUndefined();
    expect(
      deliveryPath(
        '& $env:KITE_DOCUMENTS_BUN --no-install $env:KITE_DOCUMENTS_HELPER stage --input report.xlsx',
        root,
      ),
    ).toBe(name);
    await writeFile(source, 'local');
    expect(await take()).toMatchObject({
      bytes: 'local',
      info: {
        source: 'workspace',
        modifiedSinceDelivery: true,
        archivedHash: hash,
        baseHash: createHash('sha256').update('local').digest('hex'),
      },
    });
    origin = undefined;
    expect((await take(' --mode latest')).bytes).toBe('local');
    origin = { root: 'another', path: name };
    await expect(take()).rejects.toThrow('document_workspace_changed');
    origin = proof;
    await writeFile(source, 'newer');
    await expect(take()).rejects.toThrow('document_version_conflict');
    scope.bases.clear();
    await writeFile(source, '');
    await expect(take()).rejects.toThrow('document_source_unavailable');
    await rm(source);
    if (process.platform !== 'win32') {
      await symlink('absent', source);
      await expect(take()).rejects.toThrow('document_source_unavailable');
      await rm(source);
    }
    expect(reads).toBe(0);
    expect(await take()).toMatchObject({
      bytes: 'original',
      info: { source: 'archive', localMissing: true },
    });
    await writeFile(source, 'local');
    await expect(take()).rejects.toThrow('document_version_conflict');
    expect((await take(' --mode archived')).bytes).toBe('original');
    expect((await take(' --mode specific')).bytes).toBe('original');
    expect(reads).toBe(3);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
